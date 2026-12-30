import { assertTournamentWritable, isTournamentReadOnlyError, tournamentReadOnlyResponse } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import {
  categoryCountsTowardPoints,
  MISSING_STAT_TRACKER_MESSAGE,
  readStatTrackerId,
  sportFromStatTrackerId,
  tryGetSportContainerBySport,
  type TrackerStat,
} from "@bsc/shared";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";

export const dynamic = "force-dynamic";

type PlayEntry = { playerId: string | null; statKey: string };

type StatInfo = { aggregateField: string; scoring: boolean };

/** statKey -> aggregate info from the global tracker config (container seed fallback). */
async function loadStatInfo(
  adminDb: FirebaseFirestore.Firestore,
  statTrackerId: string
): Promise<Map<string, StatInfo>> {
  const sport = sportFromStatTrackerId(statTrackerId);
  const map = new Map<string, StatInfo>();
  const seed = sport ? tryGetSportContainerBySport(sport)?.defaultConfig() : undefined;
  for (const s of seed?.stats ?? []) {
    map.set(s.key, {
      aggregateField: s.aggregateField,
      scoring: categoryCountsTowardPoints(s.category),
    });
  }
  try {
    const snap = await adminDb.collection("trackerConfigs").doc(sport).get();
    const stats = (snap.data() as any)?.stats as TrackerStat[] | undefined;
    if (Array.isArray(stats)) {
      for (const s of stats) {
        map.set(s.key, {
          aggregateField: s.aggregateField,
          scoring: categoryCountsTowardPoints(s.category),
        });
      }
    }
  } catch {
    // static fallback already populated
  }
  return map;
}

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
  const statTrackerId = readStatTrackerId(
    (tournamentSnap.data() as { statTrackerId?: unknown } | undefined)?.statTrackerId
  );
  if (!statTrackerId) {
    return NextResponse.json({ error: MISSING_STAT_TRACKER_MESSAGE }, { status: 409 });
  }
  const statInfo = await loadStatInfo(adminDb, statTrackerId);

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

      // Score adjustment only for the live set of an in-progress match.
      let scoreAdjusted = false;
      if (
        play.pointTo &&
        match.status === "IN_PROGRESS" &&
        play.setNumber === (match.currentSet ?? 1)
      ) {
        const setScores: { a: number; b: number }[] = (match.setScores ?? []).map((s: any) => ({
          a: s?.a ?? 0,
          b: s?.b ?? 0,
        }));
        const idx = Math.min((match.currentSet ?? 1) - 1, setScores.length - 1);
        if (idx >= 0) {
          const side = play.pointTo === "A" ? "a" : "b";
          setScores[idx][side] = Math.max(0, setScores[idx][side] + direction);
          t.update(matchRef, { setScores });
          scoreAdjusted = true;
        }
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

      if (play.pointTo) {
        const scoringTeamId = play.pointTo === "A" ? match.teamAId : match.teamBId;
        const concedingTeamId = play.pointTo === "A" ? match.teamBId : match.teamAId;
        t.set(
          tournamentRef.collection("teamStats").doc(scoringTeamId),
          { pointsFor: FieldValue.increment(direction) },
          { merge: true }
        );
        t.set(
          tournamentRef.collection("teamStats").doc(concedingTeamId),
          { pointsAgainst: FieldValue.increment(direction) },
          { merge: true }
        );
      }

      return { status: 200 as const, scoreAdjusted };
    });

    if (result.status !== 200) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({
      ok: true,
      scoreAdjusted: result.scoreAdjusted,
      note: result.scoreAdjusted
        ? undefined
        : "Aggregates updated. Set scores were not changed because the play is not in the live set.",
    });
  } catch (err) {
    if (isTournamentReadOnlyError(err)) return tournamentReadOnlyResponse(err);
    console.error("Play correction failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
