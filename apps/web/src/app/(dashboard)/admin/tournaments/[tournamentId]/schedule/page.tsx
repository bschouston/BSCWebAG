"use client";

import { useEffect, useMemo, useState, use } from "react";
import { collection, onSnapshot, orderBy, query } from "firebase/firestore";
import { db } from "@/lib/firebase/client";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getMatchDeleteBlockers, getMatchResetBlockers, getMatchEditBlockers, formatSetScores, isPlayerAbsent, isSavedPlayoffBracket, matchOutcomeLabel } from "@bsc/shared";
import { RecentlyRemovedMatches } from "@/components/admin/recently-removed-matches";
import { ColorBadge } from "@/components/ui/color-badge";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import {
  ConfirmTypeDeleteDialog,
  matchDeleteAllConsequences,
  matchDeleteConsequences,
  matchResetAllConsequences,
  matchResetConsequences,
} from "@/components/tournament/confirm-type-delete-dialog";

type TeamRow = {
  id: string;
  name: string;
  color?: string | null;
  divisionId?: string | null;
};
type DivisionRow = { id: string; name: string; color?: string | null };
type MatchRow = {
  id: string;
  teamAId: string;
  teamBId: string;
  status: string;
  scoreA?: number;
  scoreB?: number;
  playSeq?: number;
  currentSet?: number;
  setScores?: { a: number; b: number }[];
  scheduledAt?: { _seconds?: number; seconds?: number } | null;
  courtNumber?: number;
  pairingType?: "DIVISION" | "CROSS";
  divisionId?: string | null;
  slotIndex?: number;
  phase?: string;
  trackingTeamId?: string | null;
  winnerTeamId?: string | null;
  outcome?: string | null;
  outcomeReason?: string | null;
  absentAIds?: string[];
  absentBIds?: string[];
};

type PlayerRow = {
  id: string;
  displayName?: string;
  teamId?: string | null;
  number?: number | null;
};

const NO_TRACKING_TEAM = "__none__";

function matchSlotKey(m: MatchRow): string {
  const s = m.scheduledAt?.seconds ?? m.scheduledAt?._seconds;
  if (typeof s !== "number") return "unscheduled";
  return String(Math.floor(s / 60) * 60);
}

function idleTeamsForMatchSlot(
  match: MatchRow,
  allMatches: MatchRow[],
  teams: TeamRow[]
): TeamRow[] {
  const key = matchSlotKey(match);
  const playing = new Set<string>();
  for (const m of allMatches) {
    if (matchSlotKey(m) !== key) continue;
    if (m.teamAId) playing.add(m.teamAId);
    if (m.teamBId) playing.add(m.teamBId);
  }
  return [...teams]
    .filter((t) => !playing.has(t.id))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

type ActiveLock = {
  matchId: string;
  teamKey: "A" | "B";
  ownerName: string;
};

type ScheduleConfigForm = {
  numberOfCourts: string;
  timePerMatchMinutes: string;
  scheduleDate: string;
  startTime: string;
  lunchStart: string;
  lunchEnd: string;
  gamesPerTeam: string;
};

type PreviewMatch = {
  key: string;
  teamAId: string;
  teamBId: string;
  teamAName: string;
  teamBName: string;
  divisionId: string | null;
  divisionName: string;
  pairingType: "DIVISION" | "CROSS";
  courtNumber: number;
  slotIndex: number;
  scheduledAt: string;
};

type PreviewPayload = {
  matches: PreviewMatch[];
  diagnostics: {
    totalMatches: number;
    totalSlots: number;
    endTimeIso: string;
    avoidablePartialRounds: number;
    avoidableWaste: number;
    gamesPerTeam: Record<string, number>;
  };
  replaceableMatchCount?: number;
};

const DEFAULT_CONFIG: ScheduleConfigForm = {
  numberOfCourts: "3",
  timePerMatchMinutes: "25",
  scheduleDate: "",
  startTime: "09:00",
  lunchStart: "12:30",
  lunchEnd: "13:30",
  gamesPerTeam: "4",
};

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function matchSeconds(m: MatchRow): number | null {
  const s = m.scheduledAt?.seconds ?? m.scheduledAt?._seconds;
  return typeof s === "number" ? s : null;
}

function toDatetimeLocalValue(secs: number | null): string {
  if (secs == null) return "";
  const d = new Date(secs * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day}T${h}:${min}`;
}

export default function SchedulePage({ params }: { params: Promise<{ tournamentId: string }> }) {
  const { tournamentId } = use(params);
  const { user } = useAuth();
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [divisions, setDivisions] = useState<DivisionRow[]>([]);
  const [matches, setMatches] = useState<MatchRow[]>([]);
  const [locks, setLocks] = useState<ActiveLock[]>([]);
  const [teamAId, setTeamAId] = useState<string>("");
  const [teamBId, setTeamBId] = useState<string>("");
  const [scheduledAt, setScheduledAt] = useState<string>("");
  const [courtNumber, setCourtNumber] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [pendingDeleteMatch, setPendingDeleteMatch] = useState<MatchRow | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [pendingResetMatch, setPendingResetMatch] = useState<MatchRow | null>(null);
  const [pendingResetAll, setPendingResetAll] = useState(false);
  const [resettingAll, setResettingAll] = useState(false);
  const [pendingDeleteAll, setPendingDeleteAll] = useState(false);
  const [deletingAll, setDeletingAll] = useState(false);
  const [editingMatch, setEditingMatch] = useState<MatchRow | null>(null);
  const [editTeamAId, setEditTeamAId] = useState("");
  const [editTeamBId, setEditTeamBId] = useState("");
  const [editScheduledAt, setEditScheduledAt] = useState("");
  const [editCourtNumber, setEditCourtNumber] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [outcomeMatch, setOutcomeMatch] = useState<MatchRow | null>(null);
  const [outcomeAction, setOutcomeAction] = useState<"forfeit" | "retirement" | "cancel" | "result" | null>(null);
  const [outcomeTeamId, setOutcomeTeamId] = useState("");
  const [outcomeReason, setOutcomeReason] = useState("");
  const [resultScores, setResultScores] = useState("");
  const [outcomeWarning, setOutcomeWarning] = useState<string | null>(null);
  const [outcomeError, setOutcomeError] = useState<string | null>(null);
  const [savingOutcome, setSavingOutcome] = useState(false);
  const [lineupMatch, setLineupMatch] = useState<MatchRow | null>(null);
  const [lineupError, setLineupError] = useState<string | null>(null);
  const [savingLineupId, setSavingLineupId] = useState<string | null>(null);

  const [config, setConfig] = useState<ScheduleConfigForm>({
    ...DEFAULT_CONFIG,
    scheduleDate: todayYmd(),
  });
  const [preview, setPreview] = useState<PreviewPayload | null>(null);
  const [previewShuffleNonce, setPreviewShuffleNonce] = useState<string | null>(null);
  const [swapSlotIndex, setSwapSlotIndex] = useState<number | null>(null);
  const [swapMatchKey, setSwapMatchKey] = useState<string | null>(null);
  const [generatorError, setGeneratorError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [playoffsLockRR, setPlayoffsLockRR] = useState(false);
  const [enableStatTrackingTeams, setEnableStatTrackingTeams] = useState(false);
  const [savingStatTrackingToggle, setSavingStatTrackingToggle] = useState(false);
  const [savingTrackingMatchId, setSavingTrackingMatchId] = useState<string | null>(null);

  const authHeaders = async (): Promise<Record<string, string>> => {
    const token = await user?.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const loadLocks = async () => {
    if (!user) return;
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/tournaments/${tournamentId}/locks`, { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      setLocks((data.locks ?? []) as ActiveLock[]);
    } catch {
      // ignore
    }
  };

  const [recoveryKey, setRecoveryKey] = useState(0);

  const load = async () => {
    setLoading(true);
    setRecoveryKey((k) => k + 1);
    const headers = await authHeaders();
    const [teamsRes, divisionsRes, tRes] = await Promise.all([
      fetch(`/api/tournaments/${tournamentId}/teams`, { headers }),
      fetch(`/api/tournaments/${tournamentId}/divisions`, { headers }),
      fetch(`/api/tournaments/${tournamentId}`, { headers }),
    ]);
    const teamsData = await teamsRes.json();
    const divisionsData = await divisionsRes.json();
    setTeams(teamsData.teams ?? []);
    setDivisions(divisionsData.divisions ?? []);
    await loadLocks();

    try {
      if (tRes.ok) {
        const tData = await tRes.json();
        const bracket = tData?.tournament?.playoffBracket;
        setPlayoffsLockRR(isSavedPlayoffBracket(bracket));
        setEnableStatTrackingTeams(tData?.tournament?.enableStatTrackingTeams === true);
        const saved = tData?.tournament?.roundRobinScheduleConfig;
        if (saved && typeof saved === "object") {
          setConfig((prev) => ({
            numberOfCourts: String(saved.numberOfCourts ?? prev.numberOfCourts),
            timePerMatchMinutes: String(
              saved.timePerMatchMinutes ?? prev.timePerMatchMinutes
            ),
            scheduleDate: String(saved.scheduleDate ?? prev.scheduleDate ?? todayYmd()),
            startTime: String(saved.startTime ?? prev.startTime),
            lunchStart: String(saved.lunchStart ?? prev.lunchStart),
            lunchEnd: String(saved.lunchEnd ?? prev.lunchEnd),
            gamesPerTeam: String(saved.gamesPerTeam ?? prev.gamesPerTeam),
          }));
        } else if (tData?.tournament?.startDate) {
          const start = String(tData.tournament.startDate).slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(start)) {
            setConfig((prev) => ({ ...prev, scheduleDate: start }));
          }
        }
      }
    } catch {
      // ignore
    }
    setLoading(false);
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  useEffect(() => {
    if (!user || !db) return;
    const q = query(
      collection(db, "tournaments", tournamentId, "matches"),
      orderBy("scheduledAt", "asc")
    );
    return onSnapshot(q, (snap) => {
      setMatches(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })) as MatchRow[]);
    });
  }, [user, tournamentId]);

  useEffect(() => {
    if (!user || !db) return;
    return onSnapshot(collection(db, "tournaments", tournamentId, "players"), (snap) => {
      setPlayers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PlayerRow, "id">) })));
    });
  }, [user, tournamentId]);

  const locksByMatch = useMemo(() => {
    const map = new Map<string, ActiveLock[]>();
    for (const lock of locks) {
      const list = map.get(lock.matchId) ?? [];
      list.push(lock);
      map.set(lock.matchId, list);
    }
    return map;
  }, [locks]);

  const hasPublishedPlayoffMatches = useMemo(
    () => matches.some((m) => m.phase === "PLAYOFF"),
    [matches]
  );
  const rrGeneratorLocked = playoffsLockRR || hasPublishedPlayoffMatches;

  /** Pool / RR matches only — playoffs live on the Playoffs tab. */
  const scheduleMatches = useMemo(
    () => matches.filter((m) => m.phase !== "PLAYOFF"),
    [matches]
  );

  const resettableCompletedCount = useMemo(() => {
    return scheduleMatches.filter((m) => {
      const matchLocks = locksByMatch.get(m.id) ?? [];
      return (
        getMatchResetBlockers(
          { status: m.status, phase: m.phase, playSeq: m.playSeq },
          { activeLockCount: matchLocks.length, playoffsActive: rrGeneratorLocked }
        ).length === 0
      );
    }).length;
  }, [scheduleMatches, locksByMatch, rrGeneratorLocked]);

  const deleteAllBlockers = useMemo(() => {
    if (rrGeneratorLocked) {
      return [
        "Pool matches cannot be deleted while playoffs are active — delete playoffs first",
      ];
    }
    const nameOf = (teamId: string) =>
      teams.find((t) => t.id === teamId)?.name ?? teamId;
    const blockers: string[] = [];
    for (const m of scheduleMatches) {
      const matchLocks = locksByMatch.get(m.id) ?? [];
      const reasons = getMatchDeleteBlockers(
        {
          status: m.status,
          phase: m.phase,
          playSeq: m.playSeq,
          winnerTeamId: null,
        },
        { activeLockCount: matchLocks.length, playoffsActive: false }
      );
      for (const reason of reasons) {
        blockers.push(`${nameOf(m.teamAId)} vs ${nameOf(m.teamBId)}: ${reason}`);
      }
    }
    return blockers;
  }, [scheduleMatches, locksByMatch, rrGeneratorLocked, teams]);

  const deleteAllHasRecordedResults = useMemo(
    () =>
      scheduleMatches.some(
        (m) => m.status === "COMPLETED" || m.status === "IN_PROGRESS" || (m.playSeq ?? 0) > 0
      ),
    [scheduleMatches]
  );

  const divisionName = useMemo(
    () => Object.fromEntries(divisions.map((d) => [d.id, d.name])),
    [divisions]
  );

  const teamById = useMemo(
    () => new Map(teams.map((t) => [t.id, t])),
    [teams]
  );
  const divisionById = useMemo(
    () => new Map(divisions.map((d) => [d.id, d])),
    [divisions]
  );

  const configPayload = () => ({
    numberOfCourts: Number(config.numberOfCourts),
    timePerMatchMinutes: Number(config.timePerMatchMinutes),
    scheduleDate: config.scheduleDate,
    startTime: config.startTime,
    lunchStart: config.lunchStart,
    lunchEnd: config.lunchEnd,
    gamesPerTeam: Number(config.gamesPerTeam),
  });

  const runGenerator = async (
    action: "preview" | "apply",
    options?: { reshuffle?: boolean }
  ) => {
    if (rrGeneratorLocked) {
      setGeneratorError(
        "Round-robin schedule generation is disabled after playoffs are saved or published. Delete Playoffs on the Playoffs tab first."
      );
      return;
    }
    setGeneratorError(null);
    if (action === "preview") setPreviewing(true);
    else setApplying(true);
    try {
      const headers = await authHeaders();
      let shuffleNonce: string | undefined;
      if (action === "preview" && options?.reshuffle) {
        shuffleNonce =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `shuffle-${Date.now()}`;
      } else if (previewShuffleNonce) {
        // Keep Apply (and non-reshuffle preview) on the same shuffle the admin saw.
        shuffleNonce = previewShuffleNonce;
      }
      const res = await fetch(`/api/tournaments/${tournamentId}/schedule/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({
          action,
          config: configPayload(),
          ...(shuffleNonce ? { shuffleNonce } : {}),
          ...(action === "apply" && preview?.matches?.length
            ? {
                matches: preview.matches.map(
                  ({
                    teamAId,
                    teamBId,
                    divisionId,
                    pairingType,
                    courtNumber: court,
                    slotIndex,
                    scheduledAt: at,
                  }) => ({
                    teamAId,
                    teamBId,
                    divisionId,
                    pairingType,
                    courtNumber: court,
                    slotIndex,
                    scheduledAt: at,
                  })
                ),
              }
            : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Schedule generation failed");
      const keyedMatches: PreviewMatch[] = (data.matches ?? []).map(
        (m: Omit<PreviewMatch, "key">, i: number) => ({
          ...m,
          key: `${m.teamAId}-${m.teamBId}-${m.slotIndex}-${m.courtNumber}-${i}`,
        })
      );
      setPreview({
        matches: keyedMatches,
        diagnostics: data.diagnostics,
        replaceableMatchCount: data.replaceableMatchCount ?? data.matchesReplaced,
      });
      setSwapSlotIndex(null);
      setSwapMatchKey(null);
      if (typeof data.shuffleNonce === "string" && data.shuffleNonce) {
        setPreviewShuffleNonce(data.shuffleNonce);
      } else if (shuffleNonce) {
        setPreviewShuffleNonce(shuffleNonce);
      }
      if (action === "apply") {
        window.alert(
          `Schedule applied: ${data.matchesCreated} matches created` +
            (data.matchesReplaced
              ? ` (replaced ${data.matchesReplaced} previous upcoming matches).`
              : ".")
        );
      }
    } catch (err) {
      setGeneratorError(err instanceof Error ? err.message : "Schedule generation failed");
      if (action === "preview") {
        setPreview(null);
        if (options?.reshuffle) setPreviewShuffleNonce(null);
      }
    } finally {
      setPreviewing(false);
      setApplying(false);
    }
  };

  const applyConfirmed = async () => {
    const replaceCount = preview?.replaceableMatchCount ?? scheduleMatches.length;
    const message =
      replaceCount > 0
        ? `Replace ${replaceCount} existing upcoming match(es) with the generated round-robin schedule?`
        : "Create the generated round-robin schedule?";
    if (!window.confirm(message)) return;
    await runGenerator("apply");
  };

  const add = async () => {
    setSubmitting(true);
    const headers = await authHeaders();
    const court = Number(courtNumber);
    await fetch(`/api/tournaments/${tournamentId}/matches`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({
        teamAId,
        teamBId,
        scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null,
        status: "UPCOMING",
        ...(Number.isFinite(court) && court >= 1 ? { courtNumber: Math.floor(court) } : {}),
      }),
    });
    setTeamAId("");
    setTeamBId("");
    setScheduledAt("");
    setCourtNumber("");
    await load();
    setSubmitting(false);
  };

  const removeMatch = async (match: MatchRow, blockers: string[]) => {
    if (blockers.length) return;
    setPendingDeleteMatch(match);
  };

  const confirmRemoveMatch = async () => {
    const match = pendingDeleteMatch;
    if (!match) return;

    setDeletingId(match.id);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/tournaments/${tournamentId}/matches/${match.id}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const detail =
          Array.isArray(data?.blockers) && data.blockers.length
            ? `${data.error ?? "Cannot delete match"}: ${data.blockers.join("; ")}`
            : (data?.error ?? "Failed to delete match");
        window.alert(detail);
      } else {
        setPendingDeleteMatch(null);
      }
    } finally {
      setDeletingId(null);
    }
  };

  const openResetMatch = (match: MatchRow, blockers: string[]) => {
    if (blockers.length) return;
    setPendingResetMatch(match);
  };

  const confirmResetMatch = async () => {
    const match = pendingResetMatch;
    if (!match) return;

    setResettingId(match.id);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/tournaments/${tournamentId}/matches/${match.id}/reset`, {
        method: "POST",
        headers,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const detail =
          Array.isArray(data?.blockers) && data.blockers.length
            ? `${data.error ?? "Cannot reset match"}: ${data.blockers.join("; ")}`
            : (data?.error ?? "Failed to reset match");
        window.alert(detail);
      } else {
        setPendingResetMatch(null);
        await load();
      }
    } finally {
      setResettingId(null);
    }
  };

  const confirmResetAll = async () => {
    setResettingAll(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/tournaments/${tournamentId}/matches/reset-all`, {
        method: "POST",
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.alert(data?.error ?? "Failed to reset matches");
        return;
      }
      setPendingResetAll(false);
      const skipped = Array.isArray(data.skipped) ? data.skipped.length : 0;
      window.alert(
        `Reset ${data.matchesReset ?? 0} match(es)` +
          (skipped ? `; skipped ${skipped} (locks or ineligible)` : "")
      );
      await load();
      await loadLocks();
    } finally {
      setResettingAll(false);
    }
  };

  const confirmDeleteAll = async () => {
    setDeletingAll(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/tournaments/${tournamentId}/matches/delete-all`, {
        method: "POST",
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail =
          Array.isArray(data?.blockers) && data.blockers.length
            ? `${data.error ?? "Cannot delete all matches"}: ${data.blockers.join("; ")}`
            : (data?.error ?? "Failed to delete all matches");
        window.alert(detail);
        return;
      }
      setPendingDeleteAll(false);
      window.alert(`Deleted ${data.deletedCount ?? 0} match(es)`);
      await load();
      await loadLocks();
    } finally {
      setDeletingAll(false);
    }
  };

  const openEditMatch = (match: MatchRow, blockers: string[]) => {
    if (blockers.length) return;
    setEditingMatch(match);
    setEditTeamAId(match.teamAId);
    setEditTeamBId(match.teamBId);
    setEditScheduledAt(toDatetimeLocalValue(matchSeconds(match)));
    setEditCourtNumber(match.courtNumber != null ? String(match.courtNumber) : "");
    setEditError(null);
  };

  const closeEditMatch = () => {
    setEditingMatch(null);
    setEditError(null);
  };

  const saveEnableStatTrackingTeams = async (enabled: boolean) => {
    const prev = enableStatTrackingTeams;
    setEnableStatTrackingTeams(enabled);
    setSavingStatTrackingToggle(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/tournaments/${tournamentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ enableStatTrackingTeams: enabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to update setting");
    } catch (err) {
      setEnableStatTrackingTeams(prev);
      window.alert(err instanceof Error ? err.message : "Failed to update setting");
    } finally {
      setSavingStatTrackingToggle(false);
    }
  };

  const saveTrackingTeam = async (matchId: string, trackingTeamId: string | null) => {
    setSavingTrackingMatchId(matchId);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/tournaments/${tournamentId}/matches/${matchId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ trackingTeamId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to update stat tracking team");
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Failed to update stat tracking team");
      await load();
    } finally {
      setSavingTrackingMatchId(null);
    }
  };

  const saveEditMatch = async () => {
    if (!editingMatch) return;
    if (!editTeamAId || !editTeamBId || editTeamAId === editTeamBId) {
      setEditError("Choose two different teams.");
      return;
    }
    const court = editCourtNumber.trim() ? Number(editCourtNumber) : null;
    if (court != null && (!Number.isFinite(court) || court < 1)) {
      setEditError("Court must be a positive number.");
      return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      const headers = await authHeaders();
      const res = await fetch(
        `/api/tournaments/${tournamentId}/matches/${editingMatch.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({
            teamAId: editTeamAId,
            teamBId: editTeamBId,
            scheduledAt: editScheduledAt ? new Date(editScheduledAt).toISOString() : null,
            courtNumber: court != null ? Math.floor(court) : null,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to update match");
      closeEditMatch();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Failed to update match");
    } finally {
      setSavingEdit(false);
    }
  };

  const openOutcome = (match: MatchRow, action: "forfeit" | "retirement" | "cancel" | "result") => {
    setOutcomeMatch(match);
    setOutcomeAction(action);
    setOutcomeTeamId(match.teamAId);
    setOutcomeReason("");
    setResultScores(formatSetScores(match.setScores).replace(/–/g, "-"));
    setOutcomeWarning(null);
    setOutcomeError(null);
  };

  const parseResultScores = (value: string) =>
    value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [a, b] = part.split(/[-:]/).map((n) => Number(n.trim()));
        return { a, b };
      });

  const liveLineupMatch = lineupMatch
    ? matches.find((m) => m.id === lineupMatch.id) ?? lineupMatch
    : null;

  const saveLineup = async (match: MatchRow, teamKey: "A" | "B", playerId: string, absent: boolean) => {
    setSavingLineupId(playerId);
    setLineupError(null);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/tournaments/${tournamentId}/matches/${match.id}/lineup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ teamKey, playerId, absent }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to update lineup");
    } catch (err) {
      setLineupError(err instanceof Error ? err.message : "Failed to update lineup");
    } finally {
      setSavingLineupId(null);
    }
  };

  const saveOutcome = async (confirmPlayoffWarning = false) => {
    if (!outcomeMatch || !outcomeAction) return;
    setSavingOutcome(true);
    setOutcomeError(null);
    try {
      const headers = await authHeaders();
      const path =
        outcomeAction === "result"
          ? `/api/tournaments/${tournamentId}/matches/${outcomeMatch.id}/result`
          : `/api/tournaments/${tournamentId}/matches/${outcomeMatch.id}/outcome`;
      const body =
        outcomeAction === "result"
          ? { setScores: parseResultScores(resultScores), confirmPlayoffWarning }
          : {
              action: outcomeAction,
              teamId: outcomeAction === "cancel" ? undefined : outcomeTeamId,
              reason: outcomeReason,
              confirmPlayoffWarning,
            };
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data?.needsConfirm) {
        setOutcomeWarning(String(data.warning ?? data.error ?? "This change may affect later playoff matches."));
        return;
      }
      if (!res.ok) throw new Error(data?.error ?? "Failed to save match outcome");
      setOutcomeMatch(null);
      setOutcomeAction(null);
    } catch (err) {
      setOutcomeError(err instanceof Error ? err.message : "Failed to save match outcome");
    } finally {
      setSavingOutcome(false);
    }
  };

  const forceReleaseLocks = async (matchId: string) => {
    if (!window.confirm("Force release tracker locks for this match?")) return;
    const headers = await authHeaders();
    const res = await fetch(
      `/api/tournaments/${tournamentId}/matches/${matchId}/release-locks`,
      { method: "POST", headers }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      window.alert(data?.error ?? "Failed to release locks");
    } else {
      await loadLocks();
      window.alert("Locks released.");
    }
  };

  const teamName = (teamId: string) => teams.find((t) => t.id === teamId)?.name ?? teamId;

  const previewBySlot = useMemo(() => {
    if (!preview) return [];
    const map = new Map<number, PreviewMatch[]>();
    for (const m of preview.matches) {
      const list = map.get(m.slotIndex) ?? [];
      list.push(m);
      map.set(m.slotIndex, list);
    }
    return [...map.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([slotIndex, slotMatches]) => ({
        slotIndex,
        time: slotMatches[0]?.scheduledAt,
        matches: slotMatches.sort((a, b) => a.courtNumber - b.courtNumber),
      }));
  }, [preview]);

  const recomputePreviewEnd = (matches: PreviewMatch[]) => {
    if (!matches.length) return new Date().toISOString();
    const max = Math.max(...matches.map((m) => new Date(m.scheduledAt).getTime()));
    const duration = Number(config.timePerMatchMinutes) || 25;
    return new Date(max + duration * 60_000).toISOString();
  };

  const onSelectPreviewSlot = (slotIndex: number) => {
    setSwapMatchKey(null);
    if (swapSlotIndex == null) {
      setSwapSlotIndex(slotIndex);
      return;
    }
    if (swapSlotIndex === slotIndex) {
      setSwapSlotIndex(null);
      return;
    }
    const from = swapSlotIndex;
    const to = slotIndex;
    setPreview((prev) => {
      if (!prev) return prev;
      const fromMatches = prev.matches.filter((m) => m.slotIndex === from);
      const toMatches = prev.matches.filter((m) => m.slotIndex === to);
      if (!fromMatches.length || !toMatches.length) return prev;
      const fromTime = fromMatches[0].scheduledAt;
      const toTime = toMatches[0].scheduledAt;
      const matches = prev.matches.map((m) => {
        if (m.slotIndex === from) {
          return { ...m, slotIndex: to, scheduledAt: toTime };
        }
        if (m.slotIndex === to) {
          return { ...m, slotIndex: from, scheduledAt: fromTime };
        }
        return m;
      });
      return {
        ...prev,
        matches,
        diagnostics: {
          ...prev.diagnostics,
          endTimeIso: recomputePreviewEnd(matches),
        },
      };
    });
    setSwapSlotIndex(null);
  };

  const onSelectPreviewMatch = (key: string) => {
    setSwapSlotIndex(null);
    if (swapMatchKey == null) {
      setSwapMatchKey(key);
      return;
    }
    if (swapMatchKey === key) {
      setSwapMatchKey(null);
      return;
    }
    const keyA = swapMatchKey;
    const keyB = key;
    setPreview((prev) => {
      if (!prev) return prev;
      const a = prev.matches.find((m) => m.key === keyA);
      const b = prev.matches.find((m) => m.key === keyB);
      if (!a || !b) return prev;
      const matches = prev.matches.map((m) => {
        if (m.key === keyA) {
          return {
            ...m,
            slotIndex: b.slotIndex,
            scheduledAt: b.scheduledAt,
            courtNumber: b.courtNumber,
          };
        }
        if (m.key === keyB) {
          return {
            ...m,
            slotIndex: a.slotIndex,
            scheduledAt: a.scheduledAt,
            courtNumber: a.courtNumber,
          };
        }
        return m;
      });
      return {
        ...prev,
        matches,
        diagnostics: {
          ...prev.diagnostics,
          endTimeIso: recomputePreviewEnd(matches),
        },
      };
    });
    setSwapMatchKey(null);
  };

  const setConfigField = (key: keyof ScheduleConfigForm, value: string) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
    setPreview(null);
    setPreviewShuffleNonce(null);
    setSwapSlotIndex(null);
    setSwapMatchKey(null);
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Generate round-robin schedule</CardTitle>
          <CardDescription>
            Uses the Original schedule mode: every division opponent once, then
            cross-division games to reach Games per Team, packed across courts with
            lunch and rest constraints.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1">
              <Label>Schedule date</Label>
              <Input
                type="date"
                value={config.scheduleDate}
                onChange={(e) => setConfigField("scheduleDate", e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Number of courts</Label>
              <Input
                type="number"
                min={1}
                value={config.numberOfCourts}
                onChange={(e) => setConfigField("numberOfCourts", e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Time per match (mins)</Label>
              <Input
                type="number"
                min={1}
                value={config.timePerMatchMinutes}
                onChange={(e) => setConfigField("timePerMatchMinutes", e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Start time</Label>
              <Input
                type="time"
                value={config.startTime}
                onChange={(e) => setConfigField("startTime", e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Lunch start</Label>
              <Input
                type="time"
                value={config.lunchStart}
                onChange={(e) => setConfigField("lunchStart", e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Lunch end</Label>
              <Input
                type="time"
                value={config.lunchEnd}
                onChange={(e) => setConfigField("lunchEnd", e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>Games per team</Label>
              <Input
                type="number"
                min={1}
                value={config.gamesPerTeam}
                onChange={(e) => setConfigField("gamesPerTeam", e.target.value)}
              />
            </div>
          </div>

          {rrGeneratorLocked && (
            <p className="text-sm text-amber-800 dark:text-amber-300">
              Playoffs have been saved or published. Preview/Apply for the round-robin schedule
              are disabled so pool seeding is not disrupted. Use Delete Playoffs on the Playoffs
              tab if you need to regenerate the pool schedule.
            </p>
          )}

          {generatorError && (
            <p className="text-sm text-destructive">{generatorError}</p>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={previewing || applying || rrGeneratorLocked}
              onClick={() => void runGenerator("preview")}
              title={
                rrGeneratorLocked
                  ? "Disabled while playoffs are saved or published"
                  : undefined
              }
            >
              {previewing ? "Previewing…" : "Preview schedule"}
            </Button>
            <Button
              variant="outline"
              disabled={!preview || previewing || applying || rrGeneratorLocked}
              onClick={() => void runGenerator("preview", { reshuffle: true })}
              title={
                rrGeneratorLocked
                  ? "Disabled while playoffs are saved or published"
                  : "Generate a different pairing / court shuffle with the same settings"
              }
            >
              {previewing ? "Regenerating…" : "Regenerate preview"}
            </Button>
            <Button
              disabled={!preview || previewing || applying || rrGeneratorLocked}
              onClick={() => void applyConfirmed()}
              title={
                rrGeneratorLocked
                  ? "Disabled while playoffs are saved or published"
                  : undefined
              }
            >
              {applying ? "Applying…" : "Apply schedule"}
            </Button>
          </div>

          {preview && (
            <div className="space-y-3 rounded-lg border p-4">
              <div className="text-sm">
                <div className="font-medium mb-1">Preview diagnostics</div>
                <ul className="text-muted-foreground space-y-0.5">
                  <li>
                    {preview.diagnostics.totalMatches} matches across{" "}
                    {preview.diagnostics.totalSlots} time slots
                  </li>
                  <li>
                    Ends{" "}
                    {new Date(preview.diagnostics.endTimeIso).toLocaleString(undefined, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </li>
                  <li>
                    Avoidable court waste: {preview.diagnostics.avoidableWaste}; avoidable
                    partial slots: {preview.diagnostics.avoidablePartialRounds}
                  </li>
                  {(preview.replaceableMatchCount ?? 0) > 0 && (
                    <li>
                      Applying will replace {preview.replaceableMatchCount} upcoming
                      match(es).
                    </li>
                  )}
                </ul>
                <p className="mt-2 text-muted-foreground">
                  Swap timeslots: click a slot header, then another slot. Or click Swap on
                  two matches to exchange their time and court.
                  {(swapSlotIndex != null || swapMatchKey != null) && (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="underline underline-offset-2"
                        onClick={() => {
                          setSwapSlotIndex(null);
                          setSwapMatchKey(null);
                        }}
                      >
                        Cancel selection
                      </button>
                    </>
                  )}
                </p>
              </div>

              <div className="space-y-3 max-h-[420px] overflow-y-auto">
                {previewBySlot.map((slot) => (
                  <div
                    key={slot.slotIndex}
                    className={cn(
                      "rounded-md border",
                      swapSlotIndex === slot.slotIndex && "ring-2 ring-primary"
                    )}
                  >
                    <button
                      type="button"
                      className={cn(
                        "w-full bg-muted/40 px-3 py-1.5 text-left text-sm font-medium hover:bg-muted/70",
                        swapSlotIndex != null &&
                          swapSlotIndex !== slot.slotIndex &&
                          "bg-primary/10"
                      )}
                      onClick={() => onSelectPreviewSlot(slot.slotIndex)}
                      title={
                        swapSlotIndex == null
                          ? "Select this timeslot to swap"
                          : swapSlotIndex === slot.slotIndex
                            ? "Click again to cancel"
                            : "Swap with selected timeslot"
                      }
                    >
                      Slot {slot.slotIndex + 1}
                      {slot.time && (
                        <span className="text-muted-foreground font-normal ml-2">
                          {new Date(slot.time).toLocaleTimeString(undefined, {
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </span>
                      )}
                      {swapSlotIndex === slot.slotIndex ? (
                        <span className="ml-2 text-xs font-normal text-primary">
                          Selected — pick another slot
                        </span>
                      ) : null}
                    </button>
                    <ul className="divide-y">
                      {slot.matches.map((m) => (
                        <li
                          key={m.key}
                          className={cn(
                            "px-3 py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1",
                            swapMatchKey === m.key && "bg-primary/10"
                          )}
                        >
                          <span className="text-muted-foreground w-16">
                            Court {m.courtNumber}
                          </span>
                          <span className="flex items-center gap-1.5 font-medium">
                            <ColorBadge
                              name={m.teamAName}
                              color={teamById.get(m.teamAId)?.color}
                            />
                            <span className="text-muted-foreground font-normal">vs</span>
                            <ColorBadge
                              name={m.teamBName}
                              color={teamById.get(m.teamBId)?.color}
                            />
                          </span>
                          <ColorBadge
                            name={m.divisionName}
                            color={
                              m.divisionId
                                ? divisionById.get(m.divisionId)?.color
                                : undefined
                            }
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="ml-auto h-7 px-2"
                            onClick={() => onSelectPreviewMatch(m.key)}
                            title={
                              swapMatchKey == null
                                ? "Select this match to swap timeslots"
                                : swapMatchKey === m.key
                                  ? "Click again to cancel"
                                  : "Swap timeslots with selected match"
                            }
                          >
                            {swapMatchKey === m.key ? "Selected" : "Swap"}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Create match</CardTitle>
          <CardDescription>Define the schedule your trackers will see.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <Label>Team A</Label>
              <Select value={teamAId} onValueChange={setTeamAId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select team" />
                </SelectTrigger>
                <SelectContent>
                  {teams.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Team B</Label>
              <Select value={teamBId} onValueChange={setTeamBId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select team" />
                </SelectTrigger>
                <SelectContent>
                  {teams.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="create-match-time">Scheduled time</Label>
              <Input
                id="create-match-time"
                type="datetime-local"
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="create-match-court">Court</Label>
              <Input
                id="create-match-court"
                type="number"
                min={1}
                placeholder="e.g. 1"
                value={courtNumber}
                onChange={(e) => setCourtNumber(e.target.value)}
              />
            </div>
          </div>

          <Button
            disabled={submitting || !teamAId || !teamBId || teamAId === teamBId}
            onClick={add}
          >
            {submitting ? "Creating…" : "Create match"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>Matches</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={resettingAll || resettableCompletedCount === 0 || rrGeneratorLocked}
              title={
                rrGeneratorLocked
                  ? "Disabled while playoffs are saved or published — delete playoffs first"
                  : resettableCompletedCount === 0
                    ? "No completed round-robin matches available to reset"
                    : `Reset ${resettableCompletedCount} completed match(es)`
              }
              onClick={() => setPendingResetAll(true)}
            >
              {resettingAll ? "Resetting…" : "Reset all completed"}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={
                deletingAll ||
                scheduleMatches.length === 0 ||
                deleteAllBlockers.length > 0
              }
              title={
                scheduleMatches.length === 0
                  ? "No schedule matches to delete"
                  : deleteAllBlockers.length
                    ? deleteAllBlockers.join("; ")
                    : `Delete all ${scheduleMatches.length} schedule match(es)`
              }
              onClick={() => setPendingDeleteAll(true)}
            >
              {deletingAll ? "Deleting…" : "Delete all"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {scheduleMatches.length > 0 ? (
            <div className="flex items-start gap-3 rounded-lg border bg-muted/20 px-3 py-3">
              <Checkbox
                id="enable-stat-tracking-teams"
                checked={enableStatTrackingTeams}
                disabled={savingStatTrackingToggle}
                onCheckedChange={(v) => void saveEnableStatTrackingTeams(v === true)}
              />
              <div className="min-w-0 space-y-1">
                <Label htmlFor="enable-stat-tracking-teams" className="cursor-pointer font-medium">
                  Stat Tracking Team
                </Label>
                <p className="text-sm text-muted-foreground">
                  Assign a team that is not playing in each timeslot to record stats. Shown on the
                  public schedule.
                </p>
              </div>
            </div>
          ) : null}
          {loading ? (
            <div className="text-muted-foreground">Loading…</div>
          ) : scheduleMatches.length === 0 ? (
            <div className="text-muted-foreground">No matches yet.</div>
          ) : (
            <ul className="space-y-2">
              {scheduleMatches.map((m) => {
                const secs = matchSeconds(m);
                const divLabel =
                  m.pairingType === "CROSS"
                    ? "Cross"
                    : m.divisionId
                      ? divisionName[m.divisionId] ?? null
                      : null;
                const matchLocks = locksByMatch.get(m.id) ?? [];
                const deleteBlockers = getMatchDeleteBlockers(
                  {
                    status: m.status,
                    phase: m.phase,
                    playSeq: m.playSeq,
                    winnerTeamId: null,
                  },
                  { activeLockCount: matchLocks.length, playoffsActive: rrGeneratorLocked }
                );
                const resetBlockers = getMatchResetBlockers(
                  {
                    status: m.status,
                    phase: m.phase,
                    playSeq: m.playSeq,
                  },
                  { activeLockCount: matchLocks.length, playoffsActive: rrGeneratorLocked }
                );
                const editBlockers = getMatchEditBlockers(
                  { status: m.status, phase: m.phase },
                  { playoffsActive: rrGeneratorLocked }
                );
                const idleTeams = enableStatTrackingTeams
                  ? idleTeamsForMatchSlot(m, scheduleMatches, teams)
                  : [];
                const trackingValue = m.trackingTeamId?.trim()
                  ? m.trackingTeamId
                  : NO_TRACKING_TEAM;
                return (
                  <li
                    key={m.id}
                    className="flex flex-wrap items-center justify-between gap-2 border rounded-md px-3 py-2"
                  >
                    <div className="min-w-0 flex-1 space-y-2">
                      <div>
                      <div className="flex flex-wrap items-center gap-1.5 font-medium">
                        <ColorBadge
                          name={teamName(m.teamAId)}
                          color={teamById.get(m.teamAId)?.color}
                        />
                        <span className="text-muted-foreground text-sm font-normal">vs</span>
                        <ColorBadge
                          name={teamName(m.teamBId)}
                          color={teamById.get(m.teamBId)?.color}
                        />
                      </div>
                      <div className="mt-1 text-sm text-muted-foreground">
                        {secs != null && (
                          <span className="mr-2">
                            {new Date(secs * 1000).toLocaleString(undefined, {
                              month: "short",
                              day: "numeric",
                              hour: "numeric",
                              minute: "2-digit",
                            })}
                          </span>
                        )}
                        {m.courtNumber != null && (
                          <span className="mr-2">Court {m.courtNumber}</span>
                        )}
                        {divLabel && (
                          <span className="mr-2">
                            <ColorBadge
                              name={divLabel}
                              color={
                                m.pairingType === "CROSS"
                                  ? undefined
                                  : m.divisionId
                                    ? divisionById.get(m.divisionId)?.color
                                    : undefined
                              }
                            />
                          </span>
                        )}
                        <span className="mr-2">
                          MatchID: <span className="font-mono">{m.id}</span>
                        </span>
                        <span>Status: {m.status}</span>
                        {matchOutcomeLabel(m) ? (
                          <span className="ml-2 font-medium text-amber-700 dark:text-amber-400">
                            {matchOutcomeLabel(m)}
                            {m.outcomeReason ? ` — ${m.outcomeReason}` : ""}
                          </span>
                        ) : null}
                        {m.status !== "UPCOMING" && m.status !== "CANCELLED" && (
                          <span className="ml-2 tabular-nums">
                            Sets {m.scoreA ?? 0}–{m.scoreB ?? 0}
                            {formatSetScores(m.setScores) ? (
                              <span className="ml-1.5 text-muted-foreground font-normal">
                                ({formatSetScores(m.setScores)})
                              </span>
                            ) : null}
                          </span>
                        )}
                        {m.status === "IN_PROGRESS" && (
                          <span className="ml-2 inline-flex items-center">
                            <span className="inline-block h-2 w-2 rounded-full bg-green-500 animate-pulse" />
                          </span>
                        )}
                      </div>
                      {matchLocks.length > 0 ? (
                        <div className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                          Tracking:{" "}
                          {matchLocks
                            .map((l) => {
                              const name =
                                l.teamKey === "A"
                                  ? teamName(m.teamAId)
                                  : teamName(m.teamBId);
                              return `${name} — ${l.ownerName}`;
                            })
                            .join(" · ")}
                        </div>
                      ) : null}
                      </div>
                      {enableStatTrackingTeams ? (
                        <div className="flex flex-wrap items-center gap-2 max-w-sm">
                          <Label
                            htmlFor={`tracking-team-${m.id}`}
                            className="text-xs text-muted-foreground shrink-0"
                          >
                            Stats team
                          </Label>
                          <Select
                            value={trackingValue}
                            disabled={savingTrackingMatchId === m.id}
                            onValueChange={(v) =>
                              void saveTrackingTeam(
                                m.id,
                                v === NO_TRACKING_TEAM ? null : v
                              )
                            }
                          >
                            <SelectTrigger
                              id={`tracking-team-${m.id}`}
                              className="h-8 text-sm"
                            >
                              <SelectValue placeholder="Select team…" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NO_TRACKING_TEAM}>None</SelectItem>
                              {m.trackingTeamId &&
                              !idleTeams.some((t) => t.id === m.trackingTeamId) ? (
                                <SelectItem value={m.trackingTeamId}>
                                  {teamName(m.trackingTeamId)} (playing this slot)
                                </SelectItem>
                              ) : null}
                              {idleTeams.map((t) => (
                                <SelectItem key={t.id} value={t.id}>
                                  {t.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      {m.status !== "COMPLETED" && m.status !== "CANCELLED" ? (
                        <>
                          <Button variant="outline" size="sm" onClick={() => openOutcome(m, "forfeit")}>
                            Forfeit
                          </Button>
                          <Button variant="outline" size="sm" onClick={() => openOutcome(m, "retirement")}>
                            Retire
                          </Button>
                          <Button variant="outline" size="sm" onClick={() => openOutcome(m, "cancel")}>
                            Cancel
                          </Button>
                        </>
                      ) : null}
                      {m.status === "COMPLETED" ? (
                        <Button variant="outline" size="sm" onClick={() => openOutcome(m, "result")}>
                          Result
                        </Button>
                      ) : null}
                      {m.status !== "CANCELLED" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setLineupMatch(m);
                            setLineupError(null);
                          }}
                        >
                          Lineup
                        </Button>
                      ) : null}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openEditMatch(m, editBlockers)}
                        disabled={editBlockers.length > 0}
                        title={
                          editBlockers.length
                            ? editBlockers.join("; ")
                            : "Edit teams, time, or court"
                        }
                      >
                        Edit
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void forceReleaseLocks(m.id)}
                      >
                        Release locks
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openResetMatch(m, resetBlockers)}
                        disabled={resettingId === m.id || resetBlockers.length > 0}
                        title={
                          resetBlockers.length
                            ? resetBlockers.join("; ")
                            : "Wipe plays and stats; keep match on schedule"
                        }
                      >
                        {resettingId === m.id ? "Resetting…" : "Reset"}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void removeMatch(m, deleteBlockers)}
                        disabled={deletingId === m.id || deleteBlockers.length > 0}
                        title={deleteBlockers.length ? deleteBlockers.join("; ") : undefined}
                      >
                        {deletingId === m.id ? "Deleting…" : "Delete"}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <RecentlyRemovedMatches tournamentId={tournamentId} refreshKey={recoveryKey} onRestored={load} />

      <Dialog
        open={lineupMatch != null}
        onOpenChange={(open) => {
          if (!open && !savingLineupId) setLineupMatch(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Match lineup</DialogTitle>
            <DialogDescription>
              Everyone starts present. Mark a player absent if they did not play this match.
            </DialogDescription>
          </DialogHeader>
          {liveLineupMatch ? (
            <div className="grid gap-4 sm:grid-cols-2">
              {(["A", "B"] as const).map((side) => {
                const teamId = side === "A" ? liveLineupMatch.teamAId : liveLineupMatch.teamBId;
                const roster = players
                  .filter((p) => p.teamId === teamId)
                  .sort((a, b) => (a.number ?? 999) - (b.number ?? 999) || String(a.displayName ?? "").localeCompare(String(b.displayName ?? "")));
                return (
                  <div key={side} className="space-y-2">
                    <p className="text-sm font-semibold text-foreground">{teamName(teamId)}</p>
                    {roster.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No players on this team.</p>
                    ) : (
                      roster.map((p) => {
                        const absent = isPlayerAbsent(liveLineupMatch, side, p.id);
                        return (
                          <div key={p.id} className="flex items-center justify-between gap-2">
                            <span className="text-sm text-foreground">
                              {p.number != null ? `#${p.number} ` : ""}
                              {p.displayName ?? p.id}
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant={absent ? "outline" : "secondary"}
                              disabled={savingLineupId === p.id}
                              onClick={() => void saveLineup(liveLineupMatch, side, p.id, !absent)}
                            >
                              {absent ? "Absent" : "Present"}
                            </Button>
                          </div>
                        );
                      })
                    )}
                  </div>
                );
              })}
            </div>
          ) : null}
          {lineupError ? <p className="text-sm text-destructive">{lineupError}</p> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setLineupMatch(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={outcomeMatch != null && outcomeAction != null}
        onOpenChange={(open) => {
          if (!open && !savingOutcome) {
            setOutcomeMatch(null);
            setOutcomeAction(null);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {outcomeAction === "result"
                ? "Edit result"
                : outcomeAction === "cancel"
                  ? "Cancel match"
                  : outcomeAction === "retirement"
                    ? "Record retirement"
                    : "Record forfeit"}
            </DialogTitle>
            <DialogDescription>
              {outcomeAction === "result"
                ? "Enter set scores as 25-20, 23-25, 15-12. A winner change that affects later playoff matches will warn first."
                : outcomeAction === "cancel"
                  ? "Cancelled matches stay out of standings and have no winner."
                  : "Website admins record this outcome. Played sets are kept, then the remaining sets are awarded to the other team."}
            </DialogDescription>
          </DialogHeader>
          {outcomeAction === "result" ? (
            <Input
              value={resultScores}
              onChange={(e) => setResultScores(e.target.value)}
              placeholder="25-20, 25-18"
            />
          ) : (
            <div className="space-y-3">
              {outcomeAction !== "cancel" && outcomeMatch ? (
                <Select value={outcomeTeamId} onValueChange={setOutcomeTeamId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Team" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={outcomeMatch.teamAId}>{teamName(outcomeMatch.teamAId)}</SelectItem>
                    <SelectItem value={outcomeMatch.teamBId}>{teamName(outcomeMatch.teamBId)}</SelectItem>
                  </SelectContent>
                </Select>
              ) : null}
              <Input
                value={outcomeReason}
                onChange={(e) => setOutcomeReason(e.target.value)}
                placeholder="Reason"
              />
            </div>
          )}
          {outcomeWarning ? (
            <p className="text-sm text-amber-800 dark:text-amber-200">{outcomeWarning}</p>
          ) : null}
          {outcomeError ? <p className="text-sm text-destructive">{outcomeError}</p> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setOutcomeMatch(null); setOutcomeAction(null); }}>
              Close
            </Button>
            <Button
              onClick={() => void saveOutcome(!!outcomeWarning)}
              disabled={savingOutcome}
            >
              {savingOutcome ? "Saving…" : outcomeWarning ? "Save anyway" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmTypeDeleteDialog
        open={pendingDeleteMatch != null}
        onOpenChange={(open) => {
          if (!open && deletingId == null) setPendingDeleteMatch(null);
        }}
        title="Delete this match?"
        description={
          pendingDeleteMatch
            ? `Status: ${pendingDeleteMatch.status}. MatchID: ${pendingDeleteMatch.id}. You can restore it later.`
            : "You can restore it later."
        }
        consequences={matchDeleteConsequences()}
        destructiveHint={
          pendingDeleteMatch &&
          (pendingDeleteMatch.status === "COMPLETED" || (pendingDeleteMatch.playSeq ?? 0) > 0)
            ? "This match has recorded results or plays. Deleting it removes those results and recalculates standings and player/team stats without this match."
            : null
        }
        confirming={deletingId != null}
        confirmLabel="Delete match"
        confirmingLabel="Deleting…"
        onConfirm={confirmRemoveMatch}
      />

      <ConfirmTypeDeleteDialog
        open={pendingResetMatch != null}
        onOpenChange={(open) => {
          if (!open && resettingId == null) setPendingResetMatch(null);
        }}
        title="Reset this match?"
        description={
          pendingResetMatch
            ? `Status: ${pendingResetMatch.status}. MatchID: ${pendingResetMatch.id}. The match stays on the schedule as UPCOMING.`
            : "The match stays on the schedule as UPCOMING."
        }
        consequences={matchResetConsequences()}
        destructiveHint="Recorded results for this match will be wiped. Standings and player/team stats will be rebuilt without this match's contribution."
        confirmWord="reset"
        confirmLabel="Reset match"
        confirmingLabel="Resetting…"
        confirming={resettingId != null}
        onConfirm={confirmResetMatch}
      />

      <ConfirmTypeDeleteDialog
        open={pendingResetAll}
        onOpenChange={(open) => {
          if (!open && !resettingAll) setPendingResetAll(false);
        }}
        title="Reset all completed RR matches?"
        description={`${resettableCompletedCount} completed round-robin match(es) will be wiped back to UPCOMING. Playoffs are not affected.`}
        consequences={matchResetAllConsequences()}
        destructiveHint="All recorded results for those matches will be wiped and standings will be rebuilt."
        confirmWord="reset"
        confirmLabel="Reset all completed"
        confirmingLabel="Resetting…"
        confirming={resettingAll}
        onConfirm={confirmResetAll}
      />

      <ConfirmTypeDeleteDialog
        open={pendingDeleteAll}
        onOpenChange={(open) => {
          if (!open && !deletingAll) setPendingDeleteAll(false);
        }}
        title="Delete all schedule matches?"
        description={`${scheduleMatches.length} pool / round-robin match(es) will be removed. Playoff matches are not affected.`}
        consequences={matchDeleteAllConsequences()}
        destructiveHint={
          deleteAllHasRecordedResults
            ? "Some matches have recorded results or plays. Deleting them removes those results and recalculates standings and player/team stats."
            : null
        }
        confirmWord="delete"
        confirmLabel="Delete all matches"
        confirmingLabel="Deleting…"
        confirming={deletingAll}
        onConfirm={confirmDeleteAll}
      />

      <Dialog open={editingMatch != null} onOpenChange={(open) => !open && closeEditMatch()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit match</DialogTitle>
            <DialogDescription>
              {editingMatch ? (
                <>
                  MatchID: <span className="font-mono">{editingMatch.id}</span>
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>Team A</Label>
                <Select value={editTeamAId} onValueChange={setEditTeamAId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select team" />
                  </SelectTrigger>
                  <SelectContent>
                    {teams.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Team B</Label>
                <Select value={editTeamBId} onValueChange={setEditTeamBId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select team" />
                  </SelectTrigger>
                  <SelectContent>
                    {teams.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        {t.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="edit-match-time">Scheduled time</Label>
                <Input
                  id="edit-match-time"
                  type="datetime-local"
                  value={editScheduledAt}
                  onChange={(e) => setEditScheduledAt(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="edit-match-court">Court</Label>
                <Input
                  id="edit-match-court"
                  type="number"
                  min={1}
                  placeholder="e.g. 1"
                  value={editCourtNumber}
                  onChange={(e) => setEditCourtNumber(e.target.value)}
                />
              </div>
            </div>
            {editError ? <p className="text-sm text-destructive">{editError}</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeEditMatch} disabled={savingEdit}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={
                savingEdit || !editTeamAId || !editTeamBId || editTeamAId === editTeamBId
              }
              onClick={() => void saveEditMatch()}
            >
              {savingEdit ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
