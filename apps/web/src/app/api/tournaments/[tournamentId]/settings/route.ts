import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import { assertTournamentWritable } from "@bsc/shared/tournament-guard";
import {
  TrackerSettingsUpdateSchema,
  loadScoringContext,
  tournamentErrorResponse,
  tournamentTrackerSettingsRef,
  trackerSettingsUpdates,
} from "@bsc/shared/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string }> }
) {
  const { error } = await requireAdmin(req);
  if (error) return error;

  const { tournamentId } = await params;
  const adminDb = getAdminDb();
  try {
    const snap = await adminDb.collection("tournaments").doc(tournamentId).get();
    if (!snap.exists) return NextResponse.json({ error: "Tournament not found" }, { status: 404 });
    const { config, tracker, engine } = await loadScoringContext(adminDb, tournamentId);
    const status = String(snap.data()?.status ?? "");
    return NextResponse.json({
      config,
      name: tracker.name,
      engine: engine.id,
      status,
      editable: status !== "ARCHIVED" && !snap.data()?.archiveFreeze && !snap.data()?.archiveSealedAt,
    });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Tournament settings read failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ tournamentId: string }> }
) {
  const { user, error } = await requireAdmin(req);
  if (error) return error;

  const { tournamentId } = await params;
  const parsed = TrackerSettingsUpdateSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });

  const adminDb = getAdminDb();
  try {
    await assertTournamentWritable(adminDb, tournamentId, "admin");
    const { config: current, engine } = await loadScoringContext(adminDb, tournamentId);
    const result = trackerSettingsUpdates(current, engine, parsed.data);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

    await tournamentTrackerSettingsRef(adminDb, tournamentId).set(
      {
        ...result.updates,
        updatedAt: Timestamp.now().toDate().toISOString(),
        updatedBy: user.uid,
      },
      { merge: true }
    );
    const { config } = await loadScoringContext(adminDb, tournamentId);
    return NextResponse.json({ config });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Tournament settings update failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
