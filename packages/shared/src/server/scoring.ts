import { FieldValue, Timestamp, type DocumentReference, type DocumentSnapshot, type Firestore, type Transaction, type WriteBatch } from "firebase-admin/firestore";
import type { EngineMatch, ScoringEngine, Side } from "../engines/types";
import { LOCK_TTL_MS } from "../lock-lease";
import { getActiveUnlock, unlockCoversSet } from "../match-edit";
import { addTeamTotals } from "../standings-rank";
import { assertSnapshotWritable } from "../tournament-guard";
import { aggregatePlayerStatsFromPlays } from "../tracker-config";
import { playerCountsAsPlayed } from "../match-lineup";
import { scoringContextFor } from "./trackers";

export const lockRef = (tournamentRef: DocumentReference, matchId: string, side: Side) =>
  tournamentRef.collection("locks").doc(`${matchId}_${side}`);

export function isActiveLock(data: Record<string, any> | undefined, nowMs = Date.now()): boolean {
  if (!data || data.releasedAt) return false;
  return (data.expiresAt?.toMillis?.() ?? 0) > nowMs;
}

export function holdsLock(snap: DocumentSnapshot, uid: string, nowMs: number): boolean {
  const lock = snap.data();
  return snap.exists && lock?.ownerUid === uid && isActiveLock(lock, nowMs);
}

/** Extend the lease when this tablet still holds the lock. Unlock-only edits skip this. */
export function renewHeldLock(t: Transaction, snap: DocumentSnapshot, uid: string, now: Timestamp) {
  if (!holdsLock(snap, uid, now.toMillis())) return;
  t.update(snap.ref, {
    expiresAt: Timestamp.fromMillis(now.toMillis() + LOCK_TTL_MS),
    heartbeatAt: now,
  });
}

/** Why a tablet may not edit this period, or null. */
export function checkPeriodAccess(
  engine: ScoringEngine,
  match: EngineMatch & { editUnlock?: any },
  period: number,
  lock: DocumentSnapshot,
  uid: string,
  nowMs: number,
  opts: { requirePlayed?: boolean } = {}
): { status: 400 | 423; error: string } | null {
  const label = engine.labels.period;
  if (engine.isPeriodClosed(match, period)) {
    if (!unlockCoversSet(getActiveUnlock(match), period)) {
      return { status: 423, error: `This ${label.toLowerCase()} is locked. Enter the passcode to unlock editing.` };
    }
    if (opts.requirePlayed !== false && period > engine.periods(match).length) {
      return { status: 400, error: `${label} has not been played` };
    }
    return null;
  }
  return holdsLock(lock, uid, nowMs) ? null : { status: 423, error: "You no longer hold the lock for this team" };
}

/** Applies the change in one match's contribution to stored team totals. */
export function writeTeamTotalsChange(t: Transaction, tournamentRef: DocumentReference, engine: ScoringEngine, before: EngineMatch, after: EngineMatch) {
  const was = engine.matchTotals(before);
  const now = engine.matchTotals(after);
  for (const teamId of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const inc: Record<string, unknown> = {};
    for (const key of Object.keys(engine.emptyTotals())) {
      const delta = (now[teamId]?.[key] ?? 0) - (was[teamId]?.[key] ?? 0);
      if (delta) inc[key] = FieldValue.increment(delta);
    }
    if (Object.keys(inc).length) t.set(tournamentRef.collection("teamStats").doc(teamId), { teamId, ...inc }, { merge: true });
  }
}

export async function inBatches<T>(db: Firestore, items: T[], write: (batch: WriteBatch, item: T) => void, size = 400) {
  for (let i = 0; i < items.length; i += size) {
    const batch = db.batch();
    for (const item of items.slice(i, i + size)) write(batch, item);
    await batch.commit();
  }
}

export async function mapChunks<T, R>(items: T[], fn: (item: T) => Promise<R>, size = 10): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

const IDENTITY_FIELDS = new Set(["playerId", "teamId", "displayName", "matchesPlayed", "pointsScored"]);

export type RebuildResult = {
  playersUpdated: number;
  teamsUpdated: number;
  playsScanned: number;
  /** Finished matches with no winner that the score can't decide. */
  undecidedMatches: { matchId: string; label: string }[];
};

/** Rebuild playerStats and teamStats from every match, playoffs included. */
export async function rebuildTournamentAggregates(db: Firestore, tournamentId: string): Promise<RebuildResult> {
  const ref = db.collection("tournaments").doc(tournamentId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Tournament not found");
  assertSnapshotWritable(snap, "rebuild");
  const { engine, config, statsByKey } = await scoringContextFor(db, tournamentId, snap.data());
  const fields = new Set(config.stats.map((s) => s.aggregateField));

  const [players, teams, matches, existing] = await Promise.all(
    ["players", "teams", "matches", "playerStats"].map((c) => ref.collection(c).get())
  );
  const playersById = new Map(players.docs.map((d) => [d.id, { teamId: d.data().teamId ?? null, displayName: d.data().displayName ?? null }]));
  const teamName = new Map(teams.docs.map((d) => [d.id, String(d.data().name ?? d.id)]));
  const totals = new Map(teams.docs.map((d) => [d.id, engine.emptyTotals()]));
  const played = new Map<string, number>();
  const undecidedMatches: RebuildResult["undecidedMatches"] = [];

  for (const doc of matches.docs) {
    const m = doc.data() as EngineMatch & {
      startedAt?: unknown;
      absentAIds?: unknown;
      absentBIds?: unknown;
    };
    for (const [teamId, add] of Object.entries(engine.matchTotals(m))) {
      const into = totals.get(teamId);
      if (into) addTeamTotals(into, add);
    }
    if (m.status !== "COMPLETED" || !m.teamAId || !m.teamBId) continue;
    if (!engine.resolveWinner(m)) {
      undecidedMatches.push({ matchId: doc.id, label: `${teamName.get(m.teamAId) ?? m.teamAId} vs ${teamName.get(m.teamBId) ?? m.teamBId}` });
    }
    for (const [pid, p] of playersById) {
      if (playerCountsAsPlayed(m, { id: pid, teamId: p.teamId })) {
        played.set(pid, (played.get(pid) ?? 0) + 1);
      }
    }
  }

  const plays = (await mapChunks(matches.docs, async (d) => (await d.ref.collection("plays").get()).docs.map((p) => p.data())))
    .flat()
    .map((p) => ({ entries: p.entries ?? [], deleted: p.deleted === true }));
  const counts = aggregatePlayerStatsFromPlays(plays, statsByKey, playersById);
  const before = new Map(existing.docs.map((d) => [d.id, d.data()]));

  await inBatches(db, [...playersById], (batch, [playerId, p]) => {
    const next: Record<string, unknown> = { playerId, teamId: p.teamId, displayName: p.displayName, matchesPlayed: played.get(playerId) ?? 0 };
    for (const [k, v] of Object.entries(before.get(playerId) ?? {})) {
      if (!IDENTITY_FIELDS.has(k) && !fields.has(k)) next[k] = v;
    }
    for (const f of fields) next[f] = 0;
    next.pointsScored = 0;
    Object.assign(next, counts.get(playerId) ?? {});
    batch.set(ref.collection("playerStats").doc(playerId), next, { merge: true });
  });
  await inBatches(db, [...totals], (batch, [teamId, t]) => batch.set(ref.collection("teamStats").doc(teamId), { teamId, ...t }, { merge: true }));

  return { playersUpdated: playersById.size, teamsUpdated: totals.size, playsScanned: plays.filter((p) => !p.deleted).length, undecidedMatches };
}
