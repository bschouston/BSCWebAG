import { isTournamentWritable } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import { LOCK_HIDE_GRACE_MS, TeamKeySchema } from "@bsc/shared";
import { getAdminDb } from "../../../../lib/firebase/admin";
import { requireTracker } from "../../../../lib/server-auth";
import { logTrackerMatchAction } from "../../../../lib/tracker-audit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const { user, error } = await requireTracker(req);
  if (error) return error;

  const adminDb = getAdminDb();
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const tournamentId = String(body?.tournamentId ?? "").trim();
  const matchId = String(body?.matchId ?? "").trim();
  const teamKeyParsed = TeamKeySchema.safeParse(body?.teamKey);
  if (!tournamentId || !matchId || !teamKeyParsed.success) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }
  const grace = body?.grace === true;

  const teamKey = teamKeyParsed.data as "A" | "B";
  const lockId = `${matchId}_${teamKey}`;
  const lockRef = adminDb.collection("tournaments").doc(tournamentId).collection("locks").doc(lockId);

  try {
    const outcome = await adminDb.runTransaction(async (t) => {
      const [snap, writable] = await Promise.all([
        t.get(lockRef),
        isTournamentWritable(adminDb, tournamentId, "capture", t),
      ]);
      if (!writable) return { readOnly: true as const };
      if (!snap.exists) return { readOnly: false as const };
      const data = snap.data() as Record<string, unknown>;
      if (data.ownerUid && data.ownerUid !== user.uid) {
        throw new Error("Forbidden");
      }
      const now = Timestamp.now();
      if (grace) {
        const expiresAt = data.expiresAt as Timestamp | undefined;
        const stillActive = !data.releasedAt && (expiresAt?.toMillis?.() ?? 0) > now.toMillis();
        if (!stillActive) return { readOnly: false as const };
        t.update(lockRef, {
          expiresAt: Timestamp.fromMillis(now.toMillis() + LOCK_HIDE_GRACE_MS),
          hiddenAt: now,
        });
        return { readOnly: false as const };
      }
      t.update(lockRef, { releasedAt: now, hiddenAt: null });
      return { readOnly: false as const };
    });
    if (outcome.readOnly) return NextResponse.json({ ok: true });

    if (!grace) {
      void logTrackerMatchAction(
        adminDb,
        { uid: user.uid, email: user.email, displayName: user.displayName },
        tournamentId,
        matchId,
        teamKey,
        "lock_release"
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    if (String((err as { message?: string })?.message).includes("Forbidden")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    console.error("Lock release failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
