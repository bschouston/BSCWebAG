import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import { engineSummary } from "@bsc/shared";
import { TrackerSettingsUpdateSchema, tournamentErrorResponse, trackerSettingsUpdates } from "@bsc/shared/server";
import { requireTrackerAdmin } from "../../../../lib/server-auth";
import {
  configRef,
  loadSettings,
  isKnownSport,
  securityRef,
} from "../../../../lib/tracker-config-server";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ sport: string }> }
) {
  const { error } = await requireTrackerAdmin(req);
  if (error) return error;

  const { sport } = await params;
  if (!(await isKnownSport(sport))) {
    return NextResponse.json({ error: "Unknown sport" }, { status: 404 });
  }

  try {
    const [{ config, engine, tracker }, securitySnap] = await Promise.all([
      loadSettings(sport),
      securityRef(sport).get(),
    ]);
    const hasPasscode = !!(securitySnap.data() as any)?.hash;
    return NextResponse.json({ config, hasPasscode, name: tracker.name, engine: engineSummary(engine) });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Tracker config read failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ sport: string }> }
) {
  const { user, error } = await requireTrackerAdmin(req);
  if (error) return error;

  const { sport } = await params;
  if (!(await isKnownSport(sport))) {
    return NextResponse.json({ error: "Unknown sport" }, { status: 404 });
  }

  const parsed = TrackerSettingsUpdateSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  try {
    const { config: current, engine } = await loadSettings(sport);
    const result = trackerSettingsUpdates(current, engine, parsed.data);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

    const updates = {
      ...result.updates,
      updatedAt: Timestamp.now().toDate().toISOString(),
      updatedBy: user.uid,
    };
    await configRef(sport).set(updates, { merge: true });
    if (result.updates.phaseSetRules !== undefined) {
      await configRef(sport).update({ phaseSetRules: result.updates.phaseSetRules });
    }

    const { config } = await loadSettings(sport);
    return NextResponse.json({ config });
  } catch (err) {
    const refused = tournamentErrorResponse(err);
    if (refused) return refused;
    console.error("Tracker config update failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
