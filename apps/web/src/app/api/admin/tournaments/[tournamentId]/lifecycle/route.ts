import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import {
  LIFECYCLE_TRANSITIONS,
  assertTournamentWritable,
  isTournamentReadOnlyError,
  tournamentReadOnlyResponse,
  type LifecycleAction,
} from "@bsc/shared/tournament-guard";
import { isPracticeTournament } from "@bsc/shared";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ tournamentId: string }> }) {
  const { error, user } = await requireAdmin(req);
  if (error) return error;
  const { tournamentId } = await params;
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  const action = String(body.action ?? "") as LifecycleAction;
  if (!Object.hasOwn(LIFECYCLE_TRANSITIONS, action)) {
    return NextResponse.json({ error: "Unknown lifecycle action" }, { status: 400 });
  }
  const { from, to } = LIFECYCLE_TRANSITIONS[action];
  const db = getAdminDb();
  const ref = db.collection("tournaments").doc(tournamentId);

  try {
    const result = await db.runTransaction(async (t) => {
      await assertTournamentWritable(db, tournamentId, "admin", t);
      const snap = await t.get(ref);
      const data = snap.data();
      if (!data) return { status: 404, error: "Tournament not found" };
      if (data.status !== from) {
        return { status: 409, error: "This tournament's status has changed. Refresh the page." };
      }
      const now = Timestamp.now();
      const updates: Record<string, unknown> = { status: to, updatedAt: now, statusChangedBy: user.uid };
      if (action === "activate") updates.publicLiveEnabled = isPracticeTournament(data) ? false : true;
      if (action === "complete") {
        updates.liveBeforeCompleted = data.publicLiveEnabled !== false;
        updates.publicLiveEnabled = false;
        updates.completedAt = now;
      }
      if (action === "reopen") {
        updates.publicLiveEnabled = isPracticeTournament(data) ? false : data.liveBeforeCompleted !== false;
        updates.liveBeforeCompleted = FieldValue.delete();
        updates.completedAt = FieldValue.delete();
      }
      t.update(ref, updates);
      return { status: 200 };
    });
    if (result.error) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ ok: true, status: to });
  } catch (err) {
    if (isTournamentReadOnlyError(err)) return tournamentReadOnlyResponse(err);
    throw err;
  }
}
