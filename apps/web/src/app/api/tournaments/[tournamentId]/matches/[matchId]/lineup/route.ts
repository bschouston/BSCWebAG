import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { TeamKeySchema } from "@bsc/shared";
import { applyMatchLineupChange, tournamentErrorResponse } from "@bsc/shared/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string }> }
) {
  const { error } = await requireAdmin(req);
  if (error) return error;
  const { tournamentId, matchId } = await params;
  const readOnly = await guardTournamentWrite(getAdminDb(), tournamentId, "admin");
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

  try {
    const result = await applyMatchLineupChange({
      db: getAdminDb(),
      tournamentId,
      matchId,
      teamKey: teamKey.data,
      playerId: body.playerId,
      absent: body.absent,
    });
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result);
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Admin lineup update failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
