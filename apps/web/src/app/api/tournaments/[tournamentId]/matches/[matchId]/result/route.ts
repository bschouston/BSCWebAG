import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";
import { applyAdminResult } from "@/lib/admin-match-outcome";
import { tournamentErrorResponse } from "@bsc/shared/server";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string }> }
) {
  const { error, user } = await requireAdmin(req);
  if (error) return error;
  const { tournamentId, matchId } = await params;
  const readOnly = await guardTournamentWrite(getAdminDb(), tournamentId, "admin");
  if (readOnly) return readOnly;

  const body = (await req.json().catch(() => ({}))) as {
    setScores?: { a?: number; b?: number }[];
    confirmPlayoffWarning?: boolean;
  };
  if (!Array.isArray(body.setScores)) {
    return NextResponse.json({ error: "setScores is required" }, { status: 400 });
  }

  try {
    const result = await applyAdminResult({
      db: getAdminDb(),
      tournamentId,
      matchId,
      uid: user.uid,
      setScores: body.setScores,
      confirmPlayoffWarning: body.confirmPlayoffWarning === true,
    });
    if ("error" in result) {
      return NextResponse.json(result, { status: result.status ?? 400 });
    }
    return NextResponse.json(result);
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Admin match result edit failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
