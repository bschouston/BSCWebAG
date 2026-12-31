import { NextRequest, NextResponse } from "next/server";
import { loadTrackerConfig, tournamentErrorResponse } from "@bsc/shared/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ sport: string }> }
) {
  const { error } = await requireAdmin(req);
  if (error) return error;

  const { sport } = await params;
  try {
    const { config } = await loadTrackerConfig(getAdminDb(), sport, { persist: true });
    return NextResponse.json({ config });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Tracker config read failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
