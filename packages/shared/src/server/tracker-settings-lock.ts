import type { Firestore } from "firebase-admin/firestore";
import { computeLeaderboardValue, type SetRules, type TrackerConfig, type TrackerStat } from "../tracker-config";

export const SETTINGS_LOCKED_MESSAGE =
  "Stats, weights, and set rules are locked because this tournament has started. Colors and layout can still be saved. An admin can override the lock after reviewing the preview.";

export type SettingsLockState = {
  locked: boolean;
  reason: string | null;
};

export type SettingsOverridePreview = {
  locked: boolean;
  reason: string | null;
  statChanges: string[];
  setRuleChanges: string[];
  fantasyChanges: { playerId: string; displayName: string; before: number; after: number }[];
};

function statSignature(stat: TrackerStat) {
  return JSON.stringify({
    key: stat.key,
    label: stat.label,
    shortLabel: stat.shortLabel,
    category: stat.category,
    points: stat.points,
    showInTracker: stat.showInTracker !== false,
    showInLeaderboard: stat.showInLeaderboard ?? stat.showInTracker !== false,
    countInFantasy: stat.countInFantasy ?? stat.showInTracker !== false,
    enabled: stat.enabled,
    order: stat.order,
  });
}

export function lockedSettingsChanged(current: TrackerConfig, next: TrackerConfig): boolean {
  if (JSON.stringify(current.setRules ?? null) !== JSON.stringify(next.setRules ?? null)) return true;
  const before = [...current.stats].sort((a, b) => a.key.localeCompare(b.key)).map(statSignature);
  const after = [...next.stats].sort((a, b) => a.key.localeCompare(b.key)).map(statSignature);
  return JSON.stringify(before) !== JSON.stringify(after);
}

export async function tournamentSettingsLock(
  db: Firestore,
  tournamentId: string
): Promise<SettingsLockState> {
  const matches = await db.collection("tournaments").doc(tournamentId).collection("matches").get();
  for (const match of matches.docs) {
    const data = match.data() as { status?: string; playSeq?: number; startedAt?: unknown };
    if (data.status === "IN_PROGRESS" || data.status === "COMPLETED") {
      return { locked: true, reason: "A match has started." };
    }
    if (typeof data.playSeq === "number" && data.playSeq > 0) {
      return { locked: true, reason: "A play has been recorded." };
    }
    if (data.startedAt) {
      return { locked: true, reason: "A match has started." };
    }
  }
  return { locked: false, reason: null };
}

function describeStatChanges(current: TrackerStat[], next: TrackerStat[]): string[] {
  const before = new Map(current.map((s) => [s.key, s]));
  const after = new Map(next.map((s) => [s.key, s]));
  const lines: string[] = [];
  for (const stat of next) {
    const prev = before.get(stat.key);
    if (!prev) {
      lines.push(`Add ${stat.label}`);
      continue;
    }
    if (prev.enabled && !stat.enabled) lines.push(`Retire ${stat.label}; recorded counts stay`);
    if (!prev.enabled && stat.enabled) lines.push(`Restore ${stat.label}`);
    if (prev.points !== stat.points) lines.push(`${stat.label} Fantasy Pts ${prev.points} → ${stat.points}`);
    if (prev.label !== stat.label) lines.push(`${prev.label} renamed to ${stat.label}`);
    if (prev.category !== stat.category) lines.push(`${stat.label} category ${prev.category} → ${stat.category}`);
    const prevBoard = prev.showInLeaderboard ?? prev.showInTracker !== false;
    const nextBoard = stat.showInLeaderboard ?? stat.showInTracker !== false;
    const prevFantasy = prev.countInFantasy ?? prev.showInTracker !== false;
    const nextFantasy = stat.countInFantasy ?? stat.showInTracker !== false;
    if ((prev.showInTracker !== false) !== (stat.showInTracker !== false)) {
      lines.push(`${stat.label} tracker visibility ${stat.showInTracker !== false ? "on" : "off"}`);
    }
    if (prevBoard !== nextBoard) lines.push(`${stat.label} leaderboard visibility ${nextBoard ? "on" : "off"}`);
    if (prevFantasy !== nextFantasy) lines.push(`${stat.label} Fantasy scoring ${nextFantasy ? "on" : "off"}`);
  }
  for (const stat of current) {
    if (!after.has(stat.key)) lines.push(`Remove ${stat.label}`);
  }
  return lines;
}

function describeSetRuleChanges(current?: SetRules, next?: SetRules): string[] {
  if (!current && !next) return [];
  if (!current || !next) return ["Set rules changed"];
  const labels: Record<keyof SetRules, string> = {
    totalSets: "Total sets",
    setsToWin: "Sets to win",
    pointsToWinSet: "Points per set",
    pointsToWinDecidingSet: "Deciding set points",
    winBy: "Win by",
  };
  return (Object.keys(labels) as (keyof SetRules)[])
    .filter((key) => current[key] !== next[key])
    .map((key) => `${labels[key]} ${current[key]} → ${next[key]}`);
}

export async function previewSettingsOverride(
  db: Firestore,
  tournamentId: string,
  current: TrackerConfig,
  next: TrackerConfig,
  lock: SettingsLockState
): Promise<SettingsOverridePreview> {
  const [players, stats] = await Promise.all([
    db.collection("tournaments").doc(tournamentId).collection("players").get(),
    db.collection("tournaments").doc(tournamentId).collection("playerStats").get(),
  ]);
  const names = new Map(players.docs.map((d) => [d.id, String(d.data().displayName ?? d.id)]));
  const fantasyChanges = stats.docs
    .map((d) => {
      const row = d.data() as Record<string, unknown>;
      const before = computeLeaderboardValue(row, current);
      const after = computeLeaderboardValue(row, next);
      return {
        playerId: d.id,
        displayName: names.get(d.id) ?? String(row.displayName ?? d.id),
        before,
        after,
      };
    })
    .filter((row) => row.before !== row.after)
    .sort((a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before))
    .slice(0, 12);

  return {
    locked: lock.locked,
    reason: lock.reason,
    statChanges: describeStatChanges(current.stats, next.stats),
    setRuleChanges: describeSetRuleChanges(current.setRules, next.setRules),
    fantasyChanges,
  };
}
