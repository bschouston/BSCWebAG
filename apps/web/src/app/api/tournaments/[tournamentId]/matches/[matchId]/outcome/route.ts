import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";
import { applyAdminOutcome, parseReason } from "@/lib/admin-match-outcome";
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
    action?: string;
    teamId?: string;
    reason?: string;
    confirmPlayoffWarning?: boolean;
  };
  if (body.action !== "forfeit" && body.action !== "retirement" && body.action !== "cancel") {
    return NextResponse.json({ error: "action must be forfeit, retirement, or cancel" }, { status: 400 });
  }
  const reason = parseReason(body.reason);
  if ("error" in reason) return NextResponse.json({ error: reason.error }, { status: 400 });

  try {
    const result = await applyAdminOutcome({
      db: getAdminDb(),
      tournamentId,
      matchId,
      uid: user.uid,
      action: body.action,
      teamId: body.teamId,
      reason: reason.reason,
      confirmPlayoffWarning: body.confirmPlayoffWarning === true,
    });
    if ("error" in result) {
      return NextResponse.json(result, { status: result.status ?? 400 });
    }
    return NextResponse.json(result);
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Admin match outcome failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
