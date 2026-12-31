import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { listRemovedMatches, restoreRemovedMatches, tournamentErrorResponse } from "@bsc/shared/server";
import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ tournamentId: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const { error } = await requireAdmin(req);
  if (error) return error;
  const { tournamentId } = await params;
  return NextResponse.json({ entries: await listRemovedMatches(getAdminDb(), tournamentId) });
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { error, user } = await requireAdmin(req);
  if (error) return error;
  const { tournamentId } = await params;
  const db = getAdminDb();
  const readOnly = await guardTournamentWrite(db, tournamentId, "admin");
  if (readOnly) return readOnly;
  const body = await req.json().catch(() => ({}));
  const entryId = typeof body?.entryId === "string" ? body.entryId : "";
  if (!entryId || entryId.includes("/")) return NextResponse.json({ error: "entryId is required" }, { status: 400 });
  try {
    const { count } = await restoreRemovedMatches(db, tournamentId, entryId, user);
    return NextResponse.json({ ok: true, restored: count });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Restore failed", err);
    return NextResponse.json({ error: "Failed to restore" }, { status: 500 });
  }
}
