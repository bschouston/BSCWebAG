import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";
import { rebuildTournamentAggregates, tournamentErrorResponse } from "@bsc/shared/server";

export const dynamic = "force-dynamic";

/** Rebuild playerStats and teamStats from all non-deleted plays in the tournament. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string }> }
) {
  const { error } = await requireAdmin(req);
  if (error) return error;

  try {
    const adminDb = getAdminDb();
    const { tournamentId } = await params;
    const readOnly = await guardTournamentWrite(getAdminDb(), tournamentId, "admin");
    if (readOnly) return readOnly;
    const result = await rebuildTournamentAggregates(adminDb, tournamentId);
    return NextResponse.json({ ok: true, ...result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to rebuild stats";
    const status = message === "Tournament not found" ? 404 : 500;
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Rebuild stats error:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
