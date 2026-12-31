import { assertTournamentWritable, isTournamentReadOnlyError, tournamentReadOnlyResponse } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { categoryCountsTowardPoints, frozenSetRulesPatch } from "@bsc/shared";
import { loadScoringContext, tournamentErrorResponse, writeTeamTotalsChange, type ScoringContext } from "@bsc/shared/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";

export const dynamic = "force-dynamic";

type PlayEntry = { playerId: string | null; statKey: string };

type StatInfo = { aggregateField: string; scoring: boolean };

function aggregateDeltas(
  entries: PlayEntry[],
  direction: 1 | -1,
  statInfo: Map<string, StatInfo>
) {
  const byPlayer = new Map<string, Record<string, number>>();
  for (const entry of entries) {
    if (!entry?.playerId || !entry?.statKey) continue;
    const def = statInfo.get(entry.statKey);
    if (!def) continue;
    const deltas = byPlayer.get(entry.playerId) ?? {};
    deltas[def.aggregateField] = (deltas[def.aggregateField] ?? 0) + direction;
    if (def.scoring) {
      deltas.pointsScored = (deltas.pointsScored ?? 0) + direction;
    }
    byPlayer.set(entry.playerId, deltas);
  }
  return byPlayer;
}

/**
 * Admin correction for a recorded play: action "delete" or "undelete".
 * Reverses or re-applies player aggregates and team points transactionally.
 * Set scores are only adjusted when the play belongs to the match's current
 * in-progress set; finished sets / completed matches need manual review.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string; playId: string }> }
) {
  const { error, user } = await requireAdmin(req);
  if (error) return error;

  const adminDb = getAdminDb();
  const { tournamentId, matchId, playId } = await params;
  const body = (await req.json().catch(() => ({}))) as any;
  const action = String(body?.action ?? "");
  if (action !== "delete" && action !== "undelete") {
    return NextResponse.json({ error: "action must be delete or undelete" }, { status: 400 });
  }

  const tournamentRef = adminDb.collection("tournaments").doc(tournamentId);
  const matchRef = tournamentRef.collection("matches").doc(matchId);
  const playRef = matchRef.collection("plays").doc(playId);
  const now = Timestamp.now();

  const tournamentSnap = await tournamentRef.get();
  if (!tournamentSnap.exists) {
    return NextResponse.json({ error: "Tournament not found" }, { status: 404 });
  }
  let ctx: ScoringContext;
  try {
    ctx = await loadScoringContext(adminDb, tournamentId, "admin");
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    throw err;
  }
  const { engine } = ctx;
  const statInfo = new Map<string, StatInfo>(
    ctx.config.stats.map((s) => [s.key, { aggregateField: s.aggregateField, scoring: categoryCountsTowardPoints(s.category) }])
  );

  try {
    const result = await adminDb.runTransaction(async (t) => {
      const [playSnap, matchSnap] = await Promise.all([
        t.get(playRef), t.get(matchRef),
        assertTournamentWritable(adminDb, tournamentId, "admin", t),
      ]);
      if (!playSnap.exists) return { status: 404 as const, error: "Play not found" };
      if (!matchSnap.exists) return { status: 404 as const, error: "Match not found" };

      const play = playSnap.data() as any;
      const match = matchSnap.data() as any;

      if (action === "delete" && play.deleted) {
        return { status: 409 as const, error: "Play is already deleted" };
      }
      if (action === "undelete" && !play.deleted) {
        return { status: 409 as const, error: "Play is not deleted" };
      }

      const direction: 1 | -1 = action === "delete" ? -1 : 1;

      // Only the period still being played changes score.
      const delta = engine.playDelta(play);
      const live = engine.isLivePeriod(match, play.setNumber ?? 0);
      const change = delta !== 0 && live
        ? engine.adjustScore(match, { period: play.setNumber, side: play.pointTo, delta: delta * direction, clamp: true })
        : null;
      if (change && !change.ok) return { status: change.status, error: change.error };
      const scoreAdjusted = !!change;
      if (change) {
        t.update(matchRef, { ...change.updates, ...frozenSetRulesPatch(match, ctx.config) });
        writeTeamTotalsChange(t, tournamentRef, engine, match, change.next);
      } else if (!match.setRules && (match.status === "IN_PROGRESS" || match.status === "COMPLETED")) {
        t.update(matchRef, frozenSetRulesPatch(match, ctx.config));
      }

      t.update(playRef, {
        deleted: action === "delete",
        deletedBy: action === "delete" ? user.uid : null,
        deletedAt: action === "delete" ? now : null,
      });

      for (const [playerId, deltas] of aggregateDeltas(play.entries ?? [], direction, statInfo)) {
        const increments = Object.fromEntries(
          Object.entries(deltas).map(([field, delta]) => [field, FieldValue.increment(delta)])
        );
        t.set(tournamentRef.collection("playerStats").doc(playerId), increments, { merge: true });
      }

      return { status: 200 as const, scoreAdjusted, live };
    });

    if (result.status !== 200) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({
      ok: true,
      scoreAdjusted: result.scoreAdjusted,
      note: result.live
        ? undefined
        : `Player stats updated. This ${engine.labels.period.toLowerCase()} is finished, so its score and team points stay the same.`,
    });
  } catch (err) {
    if (isTournamentReadOnlyError(err)) return tournamentReadOnlyResponse(err);
    console.error("Play correction failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
