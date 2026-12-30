import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { MISSING_STAT_TRACKER_MESSAGE, readStatTrackerId } from "@bsc/shared";
import { getAdminDb } from "../../../../../../../lib/firebase/admin";
import {
  requireTracker,
  userCanManageTrackerSports,
} from "../../../../../../../lib/server-auth";
import { checkPasscode } from "../../../../../../../lib/tracker-config-server";
import { isValidPasscodeFormat } from "../../../../../../../lib/passcode";
import { sportFromStatTrackerId } from "../../../../../../../lib/match-edit";
import { logTrackerMatchAction } from "../../../../../../../lib/tracker-audit";

export const dynamic = "force-dynamic";

const UNLOCK_WINDOW_MS = 10 * 60 * 1000;

/**
 * Passcode gate for editing locked sets / completed matches.
 *
 * POST { passcode, scope: "set" | "match", setNumber? } — verifies the sport
 * passcode server-side and writes a time-boxed `editUnlock` on the match doc.
 * POST { adminBypass: true, scope, setNumber? } — platform ADMIN/SUPER_ADMIN
 * or tablet tracker admin; skips passcode and writes the same unlock.
 * POST { action: "relock" } — clears the unlock immediately (no passcode).
 *
 * All play/status writes go through Admin SDK APIs that check `editUnlock`,
 * and Firestore rules deny client writes to matches, so this is the only way
 * to edit locked data.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string }> }
) {
  const { user, error } = await requireTracker(req);
  if (error) return error;

  const { tournamentId, matchId } = await params;

  const readOnly = await guardTournamentWrite(getAdminDb(), tournamentId, "capture");

  if (readOnly) return readOnly;
  const adminDb = getAdminDb();
  const body = (await req.json().catch(() => ({}))) as any;

  const tournamentRef = adminDb.collection("tournaments").doc(tournamentId);
  const matchRef = tournamentRef.collection("matches").doc(matchId);

  const matchSnap = await matchRef.get();
  if (!matchSnap.exists) {
    return NextResponse.json({ error: "Match not found" }, { status: 404 });
  }

  if (body?.action === "relock") {
    await matchRef.update({ editUnlock: null });
    void logTrackerMatchAction(adminDb, user, tournamentId, matchId, null, "relock");
    return NextResponse.json({ ok: true });
  }

  const scope = body?.scope;
  if (scope !== "set" && scope !== "match") {
    return NextResponse.json({ error: "scope must be 'set' or 'match'" }, { status: 400 });
  }
  const setNumber =
    scope === "set" ? (Number.isInteger(body?.setNumber) ? Number(body.setNumber) : null) : null;
  if (scope === "set" && (!setNumber || setNumber < 1)) {
    return NextResponse.json({ error: "setNumber required for set unlock" }, { status: 400 });
  }

  const isPlatformAdmin = user.role === "ADMIN" || user.role === "SUPER_ADMIN";
  const canAdminBypass = isPlatformAdmin || userCanManageTrackerSports(user);
  const adminBypass = body?.adminBypass === true && canAdminBypass;

  if (!adminBypass) {
    if (!isValidPasscodeFormat(body?.passcode)) {
      return NextResponse.json({ error: "Passcode must be 4 digits" }, { status: 400 });
    }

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
    const sport = sportFromStatTrackerId(statTrackerId);

    const check = await checkPasscode(sport, body.passcode);
    if (!check.ok) {
      return NextResponse.json({ error: check.error }, { status: check.status });
    }
  } else if (!canAdminBypass) {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const expiresAt = Date.now() + UNLOCK_WINDOW_MS;
  await matchRef.update({
    editUnlock: { scope, setNumber, expiresAt, unlockedBy: user.uid },
  });

  void logTrackerMatchAction(adminDb, user, tournamentId, matchId, null, "unlock", {
    setNumber,
    details: { scope, expiresAt, adminBypass },
  });

  return NextResponse.json({ ok: true, editUnlock: { scope, setNumber, expiresAt } });
}
