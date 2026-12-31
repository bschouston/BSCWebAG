import { assertTournamentWritable, isTournamentReadOnlyError, tournamentReadOnlyResponse } from "@bsc/shared/tournament-guard";
import { checkPeriodAccess, holdsLock, loadScoringContext, lockRef as teamLockRef, scoringErrorResponse, writeTeamTotalsChange, type ScoringContext } from "@bsc/shared/server";
import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import { z } from "zod";
import { frozenSetRulesPatch, TeamKeySchema } from "@bsc/shared";
import { getAdminDb } from "../../../../../../../lib/firebase/admin";
import { requireTracker } from "../../../../../../../lib/server-auth";
import { logTrackerMatchAction } from "../../../../../../../lib/tracker-audit";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  teamKey: TeamKeySchema,
  /** +1 or -1 for the tracked team's points in the target set. */
  delta: z.union([z.literal(1), z.literal(-1)]),
  setNumber: z.number().int().min(1).optional(),
});

/**
 * Manually adjust the tracked team's set score (+/-). Stats are recorded
 * separately and do not auto-score; each side's tracker updates only their
 * team's points while holding the team lock (or an active passcode unlock).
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
  const { teamKey, delta } = parsed.data;

  const tournamentRef = adminDb.collection("tournaments").doc(tournamentId);
  const matchRef = tournamentRef.collection("matches").doc(matchId);
  const lockRef = teamLockRef(tournamentRef, matchId, teamKey);
  const now = Timestamp.now();

  try {
  let ctx: ScoringContext;
  try {
    ctx = await loadScoringContext(adminDb, tournamentId, "capture");
  } catch (err) {
    const res = scoringErrorResponse(err);
    if (res) return res;
    throw err;
  }
  const { engine, statsByKey } = ctx;

    const result = await adminDb.runTransaction(async (t) => {
      const [lockSnap, matchSnap] = await Promise.all([
        t.get(lockRef), t.get(matchRef),
        assertTournamentWritable(adminDb, tournamentId, "capture", t),
      ]);

      if (!matchSnap.exists) return { status: 404 as const, error: "Match not found" };
      const match = matchSnap.data() as any;
      if (match.status === "UPCOMING") {
        return { status: 409 as const, error: "Match has not started" };
      }

      const targetSet = parsed.data.setNumber ?? engine.currentPeriod(match);
      const denied = checkPeriodAccess(engine, match, targetSet, lockSnap, user.uid, now.toMillis());
      if (denied) return denied;

      const change = engine.adjustScore(match, { period: targetSet, side: teamKey, delta });
      if (!change.ok) return { status: change.status, error: change.error };

      const seq = (match.playSeq ?? 0) + 1;
      const playRef = matchRef.collection("plays").doc();
      t.set(playRef, {
        seq,
        teamKey,
        setNumber: targetSet,
        entries: [],
        pointTo: teamKey,
        kind: "score_adjust",
        delta,
        recordedBy: user.uid,
        createdAt: now,
        deleted: false,
      });

      t.update(matchRef, { ...change.updates, ...frozenSetRulesPatch(match, ctx.config), lastPlayAt: now, playSeq: seq });
      writeTeamTotalsChange(t, tournamentRef, engine, match, change.next);

      return {
        status: 200 as const,
        setScores: engine.periods(change.next),
        points: change.points,
        playId: playRef.id,
        seq,
      };
    });

    if (result.status !== 200) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    void logTrackerMatchAction(adminDb, user, tournamentId, matchId, parsed.data.teamKey, "score_adjust", {
      setNumber: parsed.data.setNumber ?? null,
      details: { delta: parsed.data.delta, points: result.points },
    });

    return NextResponse.json(result);
  } catch (err) {
    if (isTournamentReadOnlyError(err)) return tournamentReadOnlyResponse(err);
    console.error("Score adjust failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
