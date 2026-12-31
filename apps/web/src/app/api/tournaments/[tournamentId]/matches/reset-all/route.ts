import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { getMatchResetBlockers } from "@bsc/shared";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";
import { removeMatches, tournamentErrorResponse } from "@bsc/shared/server";
import {
  countActiveLocksForMatch,
  isTournamentPlayoffsActive,
} from "@/lib/tournament-delete-context";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string }> }
) {
  const { error, user } = await requireAdmin(req);
  if (error) return error;

  try {
    const { tournamentId } = await params;
    const readOnly = await guardTournamentWrite(getAdminDb(), tournamentId, "admin");
    if (readOnly) return readOnly;
    const adminDb = getAdminDb();
    const tournamentRef = adminDb.collection("tournaments").doc(tournamentId);
    const tournamentSnap = await tournamentRef.get();
    if (!tournamentSnap.exists) {
      return NextResponse.json({ error: "Tournament not found" }, { status: 404 });
    }

    const playoffsActive = await isTournamentPlayoffsActive(adminDb, tournamentId);
    if (playoffsActive) {
      return NextResponse.json(
        {
          error: "Cannot reset matches while playoffs are active — delete playoffs first",
          blockers: [
            "Matches cannot be reset while playoffs are active — delete playoffs first",
          ],
        },
        { status: 409 }
      );
    }

    const matchesSnap = await tournamentRef.collection("matches").get();
    const toReset: string[] = [];
    const skipped: { matchId: string; reasons: string[] }[] = [];

    for (const doc of matchesSnap.docs) {
      const match = doc.data() as Record<string, unknown>;
      const status = String(match.status ?? "UPCOMING");
      const phase = String(match.phase ?? "");
      // Only consider completed RR candidates; others are ignored (not reported as skipped).
      if (status !== "COMPLETED" || phase === "PLAYOFF") continue;

      const activeLockCount = await countActiveLocksForMatch(adminDb, tournamentId, doc.id);
      const blockers = getMatchResetBlockers(
        {
          status,
          phase,
          playSeq: match.playSeq as number | undefined,
          startedAt: match.startedAt,
          completedAt: match.completedAt,
          lastPlayAt: match.lastPlayAt,
          winnerTeamId: match.winnerTeamId as string | null | undefined,
        },
        { activeLockCount, playoffsActive: false }
      );
      if (blockers.length) {
        skipped.push({ matchId: doc.id, reasons: blockers });
      } else {
        toReset.push(doc.id);
      }
    }

    if (!toReset.length) {
      return NextResponse.json({
        ok: true,
        matchesReset: 0,
        playsDeleted: 0,
        skipped,
      });
    }

    const { playsDeleted } = await removeMatches(adminDb, tournamentId, "reset_all", toReset, user);

    return NextResponse.json({
      ok: true,
      matchesReset: toReset.length,
      playsDeleted,
      skipped,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to reset matches";
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Reset all matches error:", err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
