import { assertTournamentWritable, isTournamentReadOnlyError, tournamentReadOnlyResponse } from "@bsc/shared/tournament-guard";
import { captureActionRef, checkPeriodAccess, loadScoringContext, lockRef as teamLockRef, parseCaptureActionId, renewHeldLock, replayedCaptureResult, scoringErrorResponse, storeCaptureAction, writeTeamTotalsChange, type ScoringContext } from "@bsc/shared/server";
import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { PlayEntrySchema, TeamKeySchema, categoryCountsTowardPoints, frozenSetRulesPatch, isPlayerAbsent, isTrackerStatVisible } from "@bsc/shared";
import { getAdminDb } from "../../../../../../../lib/firebase/admin";
import { requireTracker } from "../../../../../../../lib/server-auth";
import { logTrackerMatchAction } from "../../../../../../../lib/tracker-audit";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  teamKey: TeamKeySchema,
  entries: z.array(PlayEntrySchema).min(1).max(12),
  /** Target set; defaults to the live set. Locked sets need a passcode unlock. */
  setNumber: z.number().int().min(1).optional(),
  actionId: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/).optional(),
});

/**
 * Record a play: one transaction that appends the play document, bumps the
 * target set score when the play has a point outcome, and increments player
 * and team aggregates. Stat definitions come from the global tracker config.
 *
 * Normal path: caller holds the team lock and writes to the current set of an
 * IN_PROGRESS match. Locked path (finished set or completed match): requires
 * an active passcode-issued editUnlock on the match; derived set/match
 * results are recomputed so standings stay consistent.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string }> }
) {
  const { user, error } = await requireTracker(req);
  if (error) return error;

  const { tournamentId, matchId } = await params;
  const adminDb = getAdminDb();

  const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }
  const { teamKey, entries } = parsed.data;
  const actionId = parseCaptureActionId(parsed.data.actionId);

  const tournamentRef = adminDb.collection("tournaments").doc(tournamentId);
  let ctx: ScoringContext;
  try {
    ctx = await loadScoringContext(adminDb, tournamentId, "capture");
  } catch (err) {
    const res = scoringErrorResponse(err);
    if (res) return res;
    throw err;
  }
  const { engine, statsByKey } = ctx;

  // Validate stat keys + player requirements against the live config.
  for (const entry of entries) {
    const stat = statsByKey.get(entry.statKey);
    if (!stat || !isTrackerStatVisible(stat)) {
      return NextResponse.json({ error: `Unknown statKey: ${entry.statKey}` }, { status: 400 });
    }
    if (stat.requiresPlayer && !entry.playerId) {
      return NextResponse.json({ error: `${stat.label} requires a player` }, { status: 400 });
    }
    if (!stat.requiresPlayer && entry.playerId) {
      return NextResponse.json(
        { error: `${stat.label} is a team stat and cannot have a player` },
        { status: 400 }
      );
    }
  }

  let pointTo: "A" | "B" | null;
  try {
    pointTo = engine.pointForPlay(entries.map((e) => e.statKey), teamKey, statsByKey);
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? "Invalid play" }, { status: 400 });
  }

  const matchRef = tournamentRef.collection("matches").doc(matchId);
  const lockRef = teamLockRef(tournamentRef, matchId, teamKey);
  const now = Timestamp.now();

  try {
    const actionRef = actionId ? captureActionRef(matchRef, actionId) : null;
    const result = await adminDb.runTransaction(async (t) => {
      const [lockSnap, matchSnap, actionSnap] = await Promise.all([
        t.get(lockRef), t.get(matchRef),
        actionRef ? t.get(actionRef) : Promise.resolve(null),
        assertTournamentWritable(adminDb, tournamentId, "capture", t),
      ]);

      const replayed = replayedCaptureResult(actionSnap);
      if (replayed) return { status: 200 as const, replayed: true as const, ...replayed };

      if (!matchSnap.exists) return { status: 404 as const, error: "Match not found" };
      const match = matchSnap.data() as any;
      if (match.status === "UPCOMING") {
        return { status: 409 as const, error: "Match has not started" };
      }

      const targetSet = parsed.data.setNumber ?? engine.currentPeriod(match);
      const denied = checkPeriodAccess(engine, match, targetSet, lockSnap, user.uid, now.toMillis());
      if (denied) return denied;

      // Validate players belong to the tracked team.
      const trackedTeamId = teamKey === "A" ? match.teamAId : match.teamBId;
      const playerIds = [...new Set(entries.map((e) => e.playerId).filter(Boolean))] as string[];
      const playerSnaps = await Promise.all(
        playerIds.map((pid) => t.get(tournamentRef.collection("players").doc(pid)))
      );
      const playersById = new Map<string, any>();
      for (const snap of playerSnaps) {
        if (!snap.exists) return { status: 400 as const, error: "Unknown player in play" };
        const p = snap.data() as any;
        if (p.teamId !== trackedTeamId) {
          return { status: 400 as const, error: "Player is not on the tracked team" };
        }
        if (isPlayerAbsent(match, teamKey, snap.id)) {
          return { status: 409 as const, error: "That player is marked absent" };
        }
        playersById.set(snap.id, p);
      }

      const seq = (match.playSeq ?? 0) + 1;
      const change = pointTo ? engine.adjustScore(match, { period: targetSet, side: pointTo, delta: 1 }) : null;
      if (change && !change.ok) return { status: change.status, error: change.error };
      const setScores = engine.periods(change ? change.next : match);
      renewHeldLock(t, lockSnap, user.uid, now);

      const playRef = matchRef.collection("plays").doc();
      t.set(playRef, {
        seq,
        teamKey,
        setNumber: targetSet,
        entries,
        pointTo,
        recordedBy: user.uid,
        createdAt: now,
        deleted: false,
      });

      const matchUpdates: Record<string, unknown> = {
        playSeq: seq,
        ...(change ? change.updates : {}),
        ...frozenSetRulesPatch(match, ctx.config),
        lastPlayAt: now,
      };
      if (change) writeTeamTotalsChange(t, tournamentRef, engine, match, change.next);

      t.update(matchRef, matchUpdates);

      // Player aggregates (set+merge with increments — no reads required).
      for (const entry of entries) {
        if (!entry.playerId) continue;
        const stat = statsByKey.get(entry.statKey)!;
        const player = playersById.get(entry.playerId);
        const increments: Record<string, unknown> = {
          [stat.aggregateField]: FieldValue.increment(1),
        };
        if (categoryCountsTowardPoints(stat.category)) {
          increments.pointsScored = FieldValue.increment(1);
        }
        t.set(
          tournamentRef.collection("playerStats").doc(entry.playerId),
          {
            playerId: entry.playerId,
            teamId: player?.teamId ?? null,
            displayName: player?.displayName ?? null,
            ...increments,
          },
          { merge: true }
        );
      }

      const payload = {
        playId: playRef.id,
        seq,
        pointTo,
        setScores,
      };
      storeCaptureAction(t, actionRef, payload, { kind: "play", teamKey, createdAt: now });
      return {
        status: 200 as const,
        ...payload,
      };
    });

    if (result.status !== 200) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    if ("replayed" in result) {
      return NextResponse.json(result);
    }

    const targetSet = parsed.data.setNumber ?? (await matchRef.get()).data()?.currentSet ?? 1;
    for (const entry of entries) {
      const stat = statsByKey.get(entry.statKey);
      let playerName: string | null = null;
      if (entry.playerId) {
        const playerSnap = await tournamentRef.collection("players").doc(entry.playerId).get();
        playerName = String((playerSnap.data() as { displayName?: string })?.displayName ?? "");
      }
      void logTrackerMatchAction(adminDb, user, tournamentId, matchId, teamKey, "play_record", {
        setNumber: targetSet,
        statKey: entry.statKey,
        statLabel: stat?.label ?? entry.statKey,
        playerId: entry.playerId,
        playerName,
        details: {
          playId: result.playId,
          seq: result.seq,
          pointTo: result.pointTo,
        },
      });
    }

    return NextResponse.json(result);
  } catch (err) {
    if (isTournamentReadOnlyError(err)) return tournamentReadOnlyResponse(err);
    console.error("Submit play failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
