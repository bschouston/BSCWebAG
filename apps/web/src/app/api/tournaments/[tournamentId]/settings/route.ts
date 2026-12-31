import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { assertTournamentWritable } from "@bsc/shared/tournament-guard";
import {
  SETTINGS_LOCKED_MESSAGE,
  TrackerSettingsUpdateSchema,
  loadScoringContext,
  lockedSettingsChanged,
  previewSettingsOverride,
  tournamentErrorResponse,
  tournamentSettingsLock,
  tournamentTrackerSettingsRef,
  trackerSettingsUpdates,
} from "@bsc/shared/server";
import type { TrackerConfig } from "@bsc/shared";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";
import { writeAdminAudit } from "@/lib/admin-audit";

export const dynamic = "force-dynamic";

function nextConfig(current: TrackerConfig, updates: Record<string, unknown>): TrackerConfig {
  return {
    ...current,
    ...(updates.stats ? { stats: updates.stats as TrackerConfig["stats"] } : {}),
    ...(updates.colors ? { colors: updates.colors as TrackerConfig["colors"] } : {}),
    ...(updates.layout ? { layout: updates.layout as TrackerConfig["layout"] } : {}),
    ...(updates.setRules ? { setRules: updates.setRules as TrackerConfig["setRules"] } : {}),
    ...(updates.phaseSetRules ? { phaseSetRules: updates.phaseSetRules as TrackerConfig["phaseSetRules"] } : {}),
  };
}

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
    const editable = status !== "ARCHIVED" && !snap.data()?.archiveFreeze && !snap.data()?.archiveSealedAt;
    const lock = await tournamentSettingsLock(adminDb, tournamentId);
    return NextResponse.json({
      config,
      name: tracker.name,
      engine: engine.id,
      status,
      editable,
      locked: editable && lock.locked,
      lockReason: lock.reason,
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
  const body = await req.json().catch(() => ({}));
  const override = body?.override === true;
  const parsed = TrackerSettingsUpdateSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });

  const adminDb = getAdminDb();
  try {
    await assertTournamentWritable(adminDb, tournamentId, "admin");
    const { config: current, engine } = await loadScoringContext(adminDb, tournamentId);
    const result = trackerSettingsUpdates(current, engine, parsed.data);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

    const proposed = nextConfig(current, result.updates);
    const lock = await tournamentSettingsLock(adminDb, tournamentId);
    const lockedChange = lock.locked && lockedSettingsChanged(current, proposed);
    if (lockedChange && !override) {
      const preview = await previewSettingsOverride(adminDb, tournamentId, current, proposed, lock);
      return NextResponse.json(
        { error: SETTINGS_LOCKED_MESSAGE, locked: true, preview },
        { status: 409 }
      );
    }

    const settingsRef = tournamentTrackerSettingsRef(adminDb, tournamentId);
    await settingsRef.set(
      {
        ...result.updates,
        updatedAt: Timestamp.now().toDate().toISOString(),
        updatedBy: user.uid,
      },
      { merge: true }
    );
    // Merge keeps nested map keys, so replace phase overrides as a whole.
    if (result.updates.phaseSetRules !== undefined) {
      await settingsRef.update({ phaseSetRules: result.updates.phaseSetRules });
    }

    if (lockedChange && override) {
      const preview = await previewSettingsOverride(adminDb, tournamentId, current, proposed, lock);
      await writeAdminAudit({
        adminUid: user.uid,
        targetUid: tournamentId,
        action: "tournament.settings_override",
        meta: {
          reason: lock.reason,
          statChanges: preview.statChanges,
          setRuleChanges: preview.setRuleChanges,
          fantasyChanges: preview.fantasyChanges,
        },
      });
      await adminDb.collection("tournaments").doc(tournamentId).collection("settingsAudit").add({
        adminUid: user.uid,
        at: FieldValue.serverTimestamp(),
        reason: lock.reason,
        preview,
      });
    }

    const { config } = await loadScoringContext(adminDb, tournamentId);
    return NextResponse.json({ config, locked: lock.locked });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Tournament settings update failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
