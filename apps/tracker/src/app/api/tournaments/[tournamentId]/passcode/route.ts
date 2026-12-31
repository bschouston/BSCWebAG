import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import {
  isValidPasscodeFormat,
  setTournamentPasscode,
  tournamentHasPasscode,
  tournamentErrorResponse,
} from "@bsc/shared/server";
import { getAdminDb } from "../../../../../lib/firebase/admin";
import { requireTrackerAdmin } from "../../../../../lib/server-auth";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string }> }
) {
  const { error } = await requireTrackerAdmin(req);
  if (error) return error;

  const { tournamentId } = await params;
  const adminDb = getAdminDb();
  try {
    const snap = await adminDb.collection("tournaments").doc(tournamentId).get();
    if (!snap.exists) return NextResponse.json({ error: "Tournament not found" }, { status: 404 });
    const status = String(snap.data()?.status ?? "");
    const editable = status !== "ARCHIVED" && !snap.data()?.archiveFreeze && !snap.data()?.archiveSealedAt;
    return NextResponse.json({
      hasPasscode: await tournamentHasPasscode(adminDb, tournamentId),
      editable,
    });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Tournament passcode read failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string }> }
) {
  const { user, error } = await requireTrackerAdmin(req);
  if (error) return error;

  const { tournamentId } = await params;
  const readOnly = await guardTournamentWrite(getAdminDb(), tournamentId, "admin");
  if (readOnly) return readOnly;

  const body = (await req.json().catch(() => ({}))) as { newPasscode?: unknown };
  if (!isValidPasscodeFormat(body.newPasscode)) {
    return NextResponse.json({ error: "Passcode must be exactly 4 digits" }, { status: 400 });
  }

  try {
    await setTournamentPasscode(getAdminDb(), tournamentId, body.newPasscode, user.uid);
    return NextResponse.json({ ok: true, hasPasscode: true });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Tournament passcode update failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
