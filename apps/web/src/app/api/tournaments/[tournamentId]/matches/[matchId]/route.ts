import { guardTournamentWrite } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { frozenSetRulesPatch, getMatchEditBlockers } from "@bsc/shared";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";
import { loadScoringContext, removeMatches, tournamentErrorResponse } from "@bsc/shared/server";
import {
  countActiveLocksForMatch,
  countPlaysForMatch,
  getMatchDeleteBlockers,
  isTournamentPlayoffsActive,
} from "@/lib/tournament-delete-context";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string }> }
) {
  const { error } = await requireAdmin(req);
  if (error) return error;

  const adminDb = getAdminDb();
  const { tournamentId, matchId } = await params;
  const snap = await adminDb
    .collection("tournaments")
    .doc(tournamentId)
    .collection("matches")
    .doc(matchId)
    .get();
  if (!snap.exists) return NextResponse.json({ error: "Match not found" }, { status: 404 });
  return NextResponse.json({ match: { id: snap.id, ...snap.data() } });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string }> }
) {
  const { error } = await requireAdmin(req);
  if (error) return error;

  const adminDb = getAdminDb();
  const { tournamentId, matchId } = await params;
  const readOnly = await guardTournamentWrite(getAdminDb(), tournamentId, "admin");
  if (readOnly) return readOnly;
  const body = (await req.json().catch(() => ({}))) as any;

  const updates: Record<string, unknown> = {};
  if (body.teamAId !== undefined) updates.teamAId = String(body.teamAId);
  if (body.teamBId !== undefined) updates.teamBId = String(body.teamBId);
  if (body.scheduledAt !== undefined) {
    updates.scheduledAt = body.scheduledAt
      ? Timestamp.fromDate(new Date(body.scheduledAt))
      : null;
  }
  if (body.courtNumber !== undefined) {
    if (body.courtNumber === null || body.courtNumber === "") {
      updates.courtNumber = null;
    } else {
      const court =
        typeof body.courtNumber === "number"
          ? body.courtNumber
          : Number(String(body.courtNumber).trim());
      if (!Number.isFinite(court) || court < 1) {
        return NextResponse.json({ error: "Invalid courtNumber" }, { status: 400 });
      }
      updates.courtNumber = Math.floor(court);
    }
  }
  if (body.status !== undefined) {
    if (!["UPCOMING", "IN_PROGRESS", "COMPLETED"].includes(body.status)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    updates.status = body.status;
  }
  if (body.trackingTeamId !== undefined) {
    if (body.trackingTeamId === null || body.trackingTeamId === "") {
      updates.trackingTeamId = null;
    } else {
      updates.trackingTeamId = String(body.trackingTeamId);
    }
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: "No updates provided" }, { status: 400 });
  }

  const ref = adminDb
    .collection("tournaments")
    .doc(tournamentId)
    .collection("matches")
    .doc(matchId);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ error: "Match not found" }, { status: 404 });

  const match = snap.data() as Record<string, unknown>;
  const trackingOnly =
    Object.keys(updates).length === 1 && updates.trackingTeamId !== undefined;

  if (!trackingOnly) {
    const playoffsActive = await isTournamentPlayoffsActive(adminDb, tournamentId);
    const editBlockers = getMatchEditBlockers(
      {
        status: match.status as string | undefined,
        phase: match.phase as string | undefined,
      },
      { playoffsActive }
    );
    if (editBlockers.length) {
      return NextResponse.json(
        { error: "Cannot edit match", blockers: editBlockers },
        { status: 409 }
      );
    }
  }

  if (updates.trackingTeamId != null) {
    const trackingId = String(updates.trackingTeamId);
    const nextA =
      updates.teamAId !== undefined ? String(updates.teamAId) : String(match.teamAId ?? "");
    const nextB =
      updates.teamBId !== undefined ? String(updates.teamBId) : String(match.teamBId ?? "");
    if (trackingId === nextA || trackingId === nextB) {
      return NextResponse.json(
        { error: "Stat tracking team cannot be a team playing in the match" },
        { status: 400 }
      );
    }
    const teamSnap = await adminDb
      .collection("tournaments")
      .doc(tournamentId)
      .collection("teams")
      .doc(trackingId)
      .get();
    if (!teamSnap.exists) {
      return NextResponse.json({ error: "Stat tracking team not found" }, { status: 400 });
    }
  }

  try {
    if (updates.status === "IN_PROGRESS") {
      const ctx = await loadScoringContext(adminDb, tournamentId, "admin");
      Object.assign(updates, frozenSetRulesPatch({ ...match, status: "IN_PROGRESS" }, ctx.config), {
        startedAt: match.startedAt ?? Timestamp.now(),
      });
    } else if (updates.status === "UPCOMING") {
      updates.setRules = FieldValue.delete();
    }
    await ref.update(updates);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    throw err;
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string; matchId: string }> }
) {
  const { error, user } = await requireAdmin(req);
  if (error) return error;

  try {
    const adminDb = getAdminDb();
    const { tournamentId, matchId } = await params;
    const readOnly = await guardTournamentWrite(getAdminDb(), tournamentId, "admin");
    if (readOnly) return readOnly;
    const matchRef = adminDb
      .collection("tournaments")
      .doc(tournamentId)
      .collection("matches")
      .doc(matchId);
    const matchSnap = await matchRef.get();
    if (!matchSnap.exists) {
      return NextResponse.json({ error: "Match not found" }, { status: 404 });
    }
    const match = matchSnap.data() as Record<string, unknown>;
    const [activeLockCount, playCount, playoffsActive] = await Promise.all([
      countActiveLocksForMatch(adminDb, tournamentId, matchId),
      countPlaysForMatch(adminDb, tournamentId, matchId),
      isTournamentPlayoffsActive(adminDb, tournamentId),
    ]);
    const blockers = getMatchDeleteBlockers(
      {
        status: match.status as string | undefined,
        phase: match.phase as string | undefined,
        playSeq: match.playSeq as number | undefined,
        startedAt: match.startedAt,
        completedAt: match.completedAt,
        lastPlayAt: match.lastPlayAt,
        winnerTeamId: match.winnerTeamId as string | null | undefined,
      },
      { activeLockCount, playCount, playoffsActive }
    );
    if (blockers.length) {
      return NextResponse.json(
        { error: "Cannot delete match", blockers },
        { status: 409 }
      );
    }
    const { playsDeleted } = await removeMatches(adminDb, tournamentId, "delete", [matchId], user);
    return NextResponse.json({ ok: true, playsDeleted });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to delete match";
    const status = message === "Match not found" ? 404 : 500;
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Delete match error:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
