import { assertTournamentWritable, isTournamentReadOnlyError, tournamentReadOnlyResponse } from "@bsc/shared/tournament-guard";
import { captureActionRef, checkPeriodAccess, loadScoringContext, lockRef as teamLockRef, parseCaptureActionId, renewHeldLock, replayedCaptureResult, scoringErrorResponse, storeCaptureAction, writeTeamTotalsChange, type ScoringContext } from "@bsc/shared/server";
import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { TeamKeySchema, categoryCountsTowardPoints, frozenSetRulesPatch } from "@bsc/shared";
import { getAdminDb } from "../../../../../../../../lib/firebase/admin";
import { requireTracker } from "../../../../../../../../lib/server-auth";
import { logTrackerMatchAction } from "../../../../../../../../lib/tracker-audit";

export const dynamic = "force-dynamic";

/**
 * Soft-delete a play in a set and reverse its score + aggregate effects.
 * Any undeleted play for the locked team may be removed from history.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string }> }
) {
  const { user, error } = await requireTracker(req);
  if (error) return error;

  const { tournamentId, matchId } = await params;
  const adminDb = getAdminDb();

  const body = (await req.json().catch(() => ({}))) as any;
  const teamKeyParsed = TeamKeySchema.safeParse(body?.teamKey);
  if (!teamKeyParsed.success) {
    return NextResponse.json({ error: "Invalid teamKey" }, { status: 400 });
  }
  const teamKey = teamKeyParsed.data as "A" | "B";
  const requestedSet =
    typeof body?.setNumber === "number" && Number.isInteger(body.setNumber) && body.setNumber >= 1
      ? (body.setNumber as number)
      : null;
  const requestedPlayId =
    typeof body?.playId === "string" && body.playId.trim() ? body.playId.trim() : null;
  if (!requestedPlayId) {
    return NextResponse.json({ error: "playId is required" }, { status: 400 });
  }
  const actionId = parseCaptureActionId(body?.actionId);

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

  const matchRef = tournamentRef.collection("matches").doc(matchId);
  const lockRef = teamLockRef(tournamentRef, matchId, teamKey);
  const now = Timestamp.now();

  try {
    const actionRef = actionId ? captureActionRef(matchRef, actionId) : null;
    const result = await adminDb.runTransaction(async (t) => {
      const [lockSnap, matchSnap, playSnap, actionSnap] = await Promise.all([
        t.get(lockRef),
        t.get(matchRef),
        t.get(matchRef.collection("plays").doc(requestedPlayId)),
        actionRef ? t.get(actionRef) : Promise.resolve(null),
        assertTournamentWritable(adminDb, tournamentId, "capture", t),
      ]);

      const replayed = replayedCaptureResult(actionSnap);
      if (replayed) return { status: 200 as const, replayed: true as const, ...replayed };

      if (!matchSnap.exists) return { status: 404 as const, error: "Match not found" };
      const match = matchSnap.data() as any;

      if (!playSnap.exists) return { status: 404 as const, error: "Play not found" };
      const play = playSnap.data() as any;
      if (play.deleted === true) {
        return { status: 400 as const, error: "Play already deleted" };
      }
      if (play.teamKey !== teamKey) {
        return { status: 400 as const, error: "Play does not belong to this team" };
      }

      const playSet =
        typeof play.setNumber === "number" && play.setNumber >= 1
          ? (play.setNumber as number)
          : null;
      const targetSet = playSet ?? requestedSet ?? engine.currentPeriod(match);
      if (requestedSet != null && playSet != null && requestedSet !== playSet) {
        return { status: 400 as const, error: "Play is not in the requested set" };
      }

      const denied = checkPeriodAccess(engine, match, targetSet, lockSnap, user.uid, now.toMillis(), { requirePlayed: false });
      if (denied) return denied;

      const playDoc = playSnap;
      const scoreDelta = engine.playDelta(play);
      const change = scoreDelta !== 0
        ? engine.adjustScore(match, { period: targetSet, side: play.pointTo, delta: -scoreDelta, clamp: true })
        : null;
      if (change && !change.ok) return { status: change.status, error: change.error };
      renewHeldLock(t, lockSnap, user.uid, now);
      const setScores = engine.periods(change ? change.next : match);

      t.update(playDoc.ref, { deleted: true, deletedBy: user.uid, deletedAt: now });
      t.update(matchRef, { ...(change ? change.updates : {}), ...frozenSetRulesPatch(match, ctx.config), lastPlayAt: now });
      if (change) writeTeamTotalsChange(t, tournamentRef, engine, match, change.next);

      for (const entry of play.entries ?? []) {
        if (!entry?.playerId || !entry?.statKey) continue;
        const stat = statsByKey.get(entry.statKey);
        if (!stat) continue;
        const decrements: Record<string, unknown> = {
          [stat.aggregateField]: FieldValue.increment(-1),
        };
        if (categoryCountsTowardPoints(stat.category)) {
          decrements.pointsScored = FieldValue.increment(-1);
        }
        t.set(
          tournamentRef.collection("playerStats").doc(entry.playerId),
          decrements,
          { merge: true }
        );
      }

      const payload = { deletedPlayId: playDoc.id, setScores };
      storeCaptureAction(t, actionRef, payload, { kind: "delete", teamKey, createdAt: now });
      return { status: 200 as const, ...payload };
    });

    if (result.status !== 200) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    if ("replayed" in result) {
      return NextResponse.json(result);
    }

    void logTrackerMatchAction(adminDb, user, tournamentId, matchId, teamKey, "play_delete", {
      setNumber: requestedSet,
      details: { deletedPlayId: result.deletedPlayId },
    });

    return NextResponse.json(result);
  } catch (err) {
    if (isTournamentReadOnlyError(err)) return tournamentReadOnlyResponse(err);
    console.error("Delete play failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
