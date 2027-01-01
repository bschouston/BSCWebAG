"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import { formatSetScores } from "@bsc/shared";
import { Button } from "@bsc/ui";
import { TrackerShell } from "@/components/tracker-shell";
import { profileCanManageTrackerSports, useAuth } from "@/lib/auth-context";

type MatchRow = {
  id: string;
  teamAName?: string;
  teamBName?: string;
  status: string;
  scoreA?: number;
  scoreB?: number;
  setScores?: { a: number; b: number }[];
};

type TeamLock = {
  teamKey: "A" | "B";
  ownerUid: string;
  ownerName: string;
};

export default function MatchPage({
  params,
}: {
  params: Promise<{ tournamentId: string; matchId: string }>;
}) {
  const { tournamentId, matchId } = use(params);
  const { user, profile, loading } = useAuth();
  const [match, setMatch] = useState<MatchRow | null>(null);
  const [teamKey, setTeamKey] = useState<"A" | "B" | null>(null);
  const [locks, setLocks] = useState<Partial<Record<"A" | "B", TeamLock>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isCancelled = match?.status === "CANCELLED";
  const isCompleted = match?.status === "COMPLETED" || isCancelled;
  const canEditCompleted =
    match?.status === "COMPLETED" &&
    (profile?.role === "ADMIN" ||
      profile?.role === "SUPER_ADMIN" ||
      profileCanManageTrackerSports(profile));
  const setScoresLabel = formatSetScores(match?.setScores);

  const teamName = useCallback(
    (key: "A" | "B") =>
      key === "A" ? match?.teamAName?.trim() || "Home" : match?.teamBName?.trim() || "Away",
    [match]
  );

  const applyLocks = (list: TeamLock[]) => {
    const next: Partial<Record<"A" | "B", TeamLock>> = {};
    for (const lock of list) {
      if (lock.teamKey === "A" || lock.teamKey === "B") next[lock.teamKey] = lock;
    }
    setLocks(next);
  };

  const loadLocks = useCallback(async () => {
    if (!user || isCompleted) return;
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/tournaments/${tournamentId}/matches/${matchId}/locks`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return;
      applyLocks((data.locks ?? []) as TeamLock[]);
    } catch {
      // Keep prior lock state
    }
  }, [user, tournamentId, matchId, isCompleted]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      window.location.assign("/login");
      return;
    }
    const run = async () => {
      const token = await user.getIdToken();
      const res = await fetch(`/api/tournaments/${tournamentId}/matches`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = res.ok ? await res.json() : { matches: [] };
      const found = (data.matches ?? []).find((m: MatchRow) => m.id === matchId) ?? null;
      setMatch(found);
    };
    void run();
  }, [loading, user, tournamentId, matchId]);

  useEffect(() => {
    if (match && !isCompleted) void loadLocks();
  }, [match, isCompleted, loadLocks]);

  const onSelectTeam = async (key: "A" | "B") => {
    setError(null);
    if (!user) return;

    if (isCompleted) {
      setTeamKey(key);
      return;
    }

    let nextLocks = locks;
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/tournaments/${tournamentId}/matches/${matchId}/locks`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const next: Partial<Record<"A" | "B", TeamLock>> = {};
        for (const lock of (data.locks ?? []) as TeamLock[]) {
          if (lock.teamKey === "A" || lock.teamKey === "B") next[lock.teamKey] = lock;
        }
        setLocks(next);
        nextLocks = next;
      }
    } catch {
      // Fall back to locks from page load
    }

    const existing = nextLocks[key];
    if (existing && existing.ownerUid !== user.uid) {
      setError(`${teamName(key)} is being tracked by ${existing.ownerName}`);
      return;
    }
    setTeamKey(key);
  };

  const openCompleted = (mode: "view" | "edit") => {
    if (!teamKey) return;
    const qs =
      mode === "edit"
        ? `team=${teamKey}&edit=1`
        : `team=${teamKey}&view=1`;
    window.location.assign(
      `/tournaments/${tournamentId}/matches/${matchId}/track?${qs}`
    );
  };

  const start = async (both = false) => {
    if (!user || (!both && !teamKey)) return;
    if (isCompleted) {
      openCompleted("view");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const token = await user.getIdToken();
      const keys = both ? (["A", "B"] as const) : ([teamKey!] as const);
      for (const key of keys) {
      const res = await fetch("/api/locks/acquire", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ tournamentId, matchId, teamKey: key }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const holder = String(data?.lock?.ownerName ?? "").trim();
        if (data?.lock) {
          applyLocks([
            ...(Object.values(locks).filter(Boolean) as TeamLock[]).filter(
              (l) => l.teamKey !== key
            ),
            {
              teamKey: key,
              ownerUid: String(data.lock.ownerUid ?? ""),
              ownerName: holder || "Unknown tracker",
            },
          ]);
        }
        throw new Error(
          holder
            ? `${teamName(key)} is being tracked by ${holder}`
            : data?.error ?? "Unable to acquire lock"
        );
      }
      }
      window.location.assign(
        `/tournaments/${tournamentId}/matches/${matchId}/track?team=${both ? "BOTH" : teamKey}`
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const myUid = user?.uid;

  return (
    <TrackerShell>
      <main className="max-w-2xl mx-auto p-6">
        <Link
          href={`/tournaments/${tournamentId}`}
          className="inline-flex min-h-11 items-center text-sm text-foreground hover:text-primary"
        >
          ← Back to matches
        </Link>

        <h1 className="text-3xl font-extrabold tracking-tight mt-3">
          {isCancelled ? "Cancelled match" : isCompleted ? "Completed match" : "Start tracking"}
        </h1>
        <p className="text-muted-foreground mt-1 mb-2">
          {isCancelled
            ? "This match was cancelled and has no winner."
            : isCompleted
            ? canEditCompleted
              ? "Choose a team to view stats, or Edit to correct plays and points."
              : "Choose a team to see its play log and set scores. No lock required."
            : "Choose which team you are tracking. The team stays locked until you finish and submit its stats."}
        </p>
        {match && match.status !== "UPCOMING" && match.status !== "CANCELLED" ? (
          <p className="text-sm tabular-nums text-muted-foreground mb-6">
            Sets {match.scoreA ?? 0}–{match.scoreB ?? 0}
            {setScoresLabel ? (
              <span className="ml-2">({setScoresLabel})</span>
            ) : null}
          </p>
        ) : (
          <div className="mb-6" />
        )}

        <div className="grid grid-cols-1 gap-3 mb-4 sm:grid-cols-2">
          {(["A", "B"] as const).map((key) => {
            const lock = locks[key];
            const heldByOther = !isCompleted && !!lock && lock.ownerUid !== myUid;
            const heldByMe = !isCompleted && !!lock && lock.ownerUid === myUid;
            const selected = teamKey === key;
            const name = teamName(key);
            const statusLabel = isCompleted
              ? selected
                ? "Selected"
                : "Tap to select"
              : heldByMe
                ? "Locked by you"
                : heldByOther
                  ? `Tracking: ${lock!.ownerName}`
                  : "Available";
            return (
              <button
                key={key}
                type="button"
                onClick={() => void onSelectTeam(key)}
                aria-pressed={selected}
                aria-label={`${name}. ${statusLabel}`}
                className={`min-h-11 rounded-xl border bg-card px-4 py-6 text-center text-foreground shadow-sm transition-colors ${
                  heldByOther
                    ? "border-amber-300/40 bg-amber-500/10"
                    : selected
                      ? "border-primary bg-primary/10"
                      : "hover:bg-muted/40"
                }`}
              >
                <div className="font-extrabold text-lg break-words">{name}</div>
                <div
                  className={`mt-2 text-sm ${
                    heldByMe
                      ? "font-semibold text-primary"
                      : heldByOther
                        ? "font-semibold text-amber-100"
                        : selected
                          ? "font-semibold text-foreground"
                          : "text-muted-foreground"
                  }`}
                >
                  {statusLabel}
                </div>
              </button>
            );
          })}
        </div>

        {error && (
          <p className="mb-3 text-sm font-semibold text-red-200" role="alert">
            {error}
          </p>
        )}

        {isCompleted ? (
          <div className="flex flex-col gap-2">
            <Button
              className="w-full h-12 text-base font-bold disabled:opacity-100"
              onClick={() => openCompleted("view")}
              disabled={!teamKey}
            >
              View
            </Button>
            {canEditCompleted ? (
              <Button
                variant="outline"
                className="w-full h-12 text-base font-bold disabled:opacity-100"
                onClick={() => openCompleted("edit")}
                disabled={!teamKey}
              >
                Edit
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Button
              className="w-full h-12 text-base font-bold disabled:opacity-100"
              onClick={() => void start(false)}
              disabled={
                !teamKey ||
                busy ||
                (!!teamKey && !!locks[teamKey] && locks[teamKey]!.ownerUid !== myUid)
              }
            >
              {busy ? "Starting…" : "Start tracking"}
            </Button>
            <Button
              variant="outline"
              className="w-full h-12 text-base font-bold disabled:opacity-100"
              onClick={() => void start(true)}
              disabled={
                busy ||
                (["A", "B"] as const).some(
                  (key) => !!locks[key] && locks[key]!.ownerUid !== myUid
                )
              }
            >
              Track both teams on this tablet
            </Button>
          </div>
        )}
      </main>
    </TrackerShell>
  );
}
