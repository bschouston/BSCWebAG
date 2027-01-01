import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { TeamKeySchema } from "@bsc/shared";
import { applyMatchLineupChange, holdsLock, lockRef as teamLockRef, tournamentErrorResponse } from "@bsc/shared/server";
import { getAdminDb } from "../../../../../../../lib/firebase/admin";
import { requireTracker } from "../../../../../../../lib/server-auth";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string }> }
) {
  const { user, error } = await requireTracker(req);
  if (error) return error;

  const { tournamentId, matchId } = await params;
  const readOnly = await guardTournamentWrite(getAdminDb(), tournamentId, "capture");
  if (readOnly) return readOnly;

  const body = (await req.json().catch(() => ({}))) as {
    teamKey?: string;
    playerId?: string;
    absent?: boolean;
  };
  const teamKey = TeamKeySchema.safeParse(body.teamKey);
  if (!teamKey.success || typeof body.playerId !== "string" || typeof body.absent !== "boolean") {
    return NextResponse.json({ error: "teamKey, playerId, and absent are required" }, { status: 400 });
  }

  const adminDb = getAdminDb();
  const tournamentRef = adminDb.collection("tournaments").doc(tournamentId);
  const matchSnap = await tournamentRef.collection("matches").doc(matchId).get();
  if (!matchSnap.exists) return NextResponse.json({ error: "Match not found" }, { status: 404 });
  const match = matchSnap.data() as { status?: string };

  const isAdmin = user.role === "ADMIN" || user.role === "SUPER_ADMIN";
  if (!isAdmin) {
    const lockSnap = await teamLockRef(tournamentRef, matchId, teamKey.data).get();
    if (!holdsLock(lockSnap, user.uid, Date.now()) && match.status !== "COMPLETED") {
      return NextResponse.json({ error: "You must hold a tracker lock on this team" }, { status: 403 });
    }
  }

  try {
    const result = await applyMatchLineupChange({
      db: adminDb,
      tournamentId,
      matchId,
      teamKey: teamKey.data,
      playerId: body.playerId,
      absent: body.absent,
      requireUnlock: !isAdmin,
    });
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result);
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Lineup update failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
