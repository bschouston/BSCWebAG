import { assertTournamentWritable, isTournamentReadOnlyError, tournamentReadOnlyResponse } from "@bsc/shared/tournament-guard";
import { frozenSetRulesPatch } from "@bsc/shared";
import { holdsLock, loadScoringContext, lockRef as teamLockRef, renewHeldLock, scoringErrorResponse, writeTeamTotalsChange, type ScoringContext } from "@bsc/shared/server";
import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import type { MatchAction } from "@bsc/shared";
import { getAdminDb } from "../../../../../../../lib/firebase/admin";
import { requireTracker } from "../../../../../../../lib/server-auth";
import { logTrackerMatchAction } from "../../../../../../../lib/tracker-audit";

export const dynamic = "force-dynamic";

/**
 * Match lifecycle: start (UPCOMING -> IN_PROGRESS), end_set (finalize the
 * current set, open the next), complete (IN_PROGRESS -> COMPLETED + finalize
 * standings). Allowed for admins or a tracker holding an active lock on
 * either team of the match. The tournament's scoring engine decides what each
 * action does. COMPLETED matches are locked; stat
 * corrections happen through the passcode unlock + plays APIs.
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
  const action = String(body?.action ?? "") as MatchAction;
  if (!["start", "end_set", "complete"].includes(action)) {
    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  }

  const tournamentRef = adminDb.collection("tournaments").doc(tournamentId);
  const matchRef = tournamentRef.collection("matches").doc(matchId);
  const now = Timestamp.now();
  const isAdmin = user.role === "ADMIN" || user.role === "SUPER_ADMIN";

  let ctx: ScoringContext;
  try {
    ctx = await loadScoringContext(adminDb, tournamentId, "capture");
  } catch (err) {
    const res = scoringErrorResponse(err);
    if (res) return res;
    throw err;
  }
  const { engine, statsByKey } = ctx;

  try {
    const result = await adminDb.runTransaction(async (t) => {
      const [matchSnap, lockASnap, lockBSnap] = await Promise.all([
        t.get(matchRef),
        t.get(teamLockRef(tournamentRef, matchId, "A")),
        t.get(teamLockRef(tournamentRef, matchId, "B")),
        assertTournamentWritable(adminDb, tournamentId, "capture", t),
      ]);

      if (!matchSnap.exists) return { status: 404 as const, error: "Match not found" };
      const match = matchSnap.data() as any;

      if (!isAdmin && ![lockASnap, lockBSnap].some((snap) => holdsLock(snap, user.uid, now.toMillis()))) {
        return { status: 403 as const, error: "You must hold a tracker lock on this match" };
      }
      const outcome = engine.applyAction(match, action, ctx.config);
      if (!outcome.ok) return { status: outcome.status, error: outcome.error };
      renewHeldLock(t, lockASnap, user.uid, now);
      renewHeldLock(t, lockBSnap, user.uid, now);
      if (!outcome.updates) {
        if (action === "start" && !match.setRules) {
          t.update(matchRef, frozenSetRulesPatch({ ...match, status: "IN_PROGRESS" }, ctx.config));
        }
        return { status: 200 as const, match: outcome.result };
      }

      t.update(matchRef, {
        ...outcome.updates,
        ...frozenSetRulesPatch(
          { ...match, ...outcome.updates, startedAt: action === "start" ? now : match.startedAt },
          ctx.config
        ),
        ...(action === "start" ? { startedAt: now } : {}),
        // Completing a match locks it; drop any lingering passcode unlock.
        ...(outcome.completed ? { completedAt: now, editUnlock: null } : {}),
      });
      writeTeamTotalsChange(t, tournamentRef, engine, match, outcome.next);

      return outcome.completed
        ? { status: 200 as const, match: outcome.result, teams: { teamAId: match.teamAId, teamBId: match.teamBId } }
        : { status: 200 as const, match: outcome.result };
    });

    if (result.status !== 200) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    // After completion, bump matchesPlayed for rostered players on both teams.
    if (action === "complete" && "teams" in result && result.teams) {
      const { teamAId, teamBId } = result.teams;
      const playersSnap = await tournamentRef
        .collection("players")
        .where("teamId", "in", [teamAId, teamBId])
        .get();
      let batch = adminDb.batch();
      let ops = 0;
      for (const doc of playersSnap.docs) {
        batch.set(
          tournamentRef.collection("playerStats").doc(doc.id),
          {
            playerId: doc.id,
            teamId: (doc.data() as any)?.teamId ?? null,
            displayName: (doc.data() as any)?.displayName ?? null,
            matchesPlayed: FieldValue.increment(1),
          },
          { merge: true }
        );
        ops += 1;
        if (ops >= 450) {
          await batch.commit();
          batch = adminDb.batch();
          ops = 0;
        }
      }
      if (ops > 0) await batch.commit();
    }

    void logTrackerMatchAction(adminDb, user, tournamentId, matchId, null, "match_status", {
      details: { action, match: result.match },
    });

    return NextResponse.json(result);
  } catch (err) {
    if (isTournamentReadOnlyError(err)) return tournamentReadOnlyResponse(err);
    console.error("Match status change failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
