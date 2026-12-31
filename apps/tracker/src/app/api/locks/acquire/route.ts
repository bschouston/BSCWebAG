import { assertTournamentWritable, isTournamentReadOnlyError, tournamentReadOnlyResponse } from "@bsc/shared/tournament-guard";
import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import { LOCK_TTL_MS, TeamKeySchema } from "@bsc/shared";
import { getAdminDb } from "../../../../lib/firebase/admin";
import { requireTracker } from "../../../../lib/server-auth";
import { logTrackerMatchAction } from "../../../../lib/tracker-audit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const { user, error } = await requireTracker(req);
  if (error) return error;

  const adminDb = getAdminDb();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const tournamentId = String((body as { tournamentId?: unknown })?.tournamentId ?? "").trim();
  const matchId = String((body as { matchId?: unknown })?.matchId ?? "").trim();
  const teamKeyParsed = TeamKeySchema.safeParse((body as { teamKey?: unknown })?.teamKey);
  if (!tournamentId || !matchId || !teamKeyParsed.success) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }
  const teamKey = teamKeyParsed.data as "A" | "B";

  const lockId = `${matchId}_${teamKey}`;
  const lockRef = adminDb.collection("tournaments").doc(tournamentId).collection("locks").doc(lockId);

  // Session lock: short lease renewed by heartbeat and capture writes, shortened
  // on hide, released on Back / submit / sign out or by admin force-release.
  const now = Timestamp.now();
  const expiresAt = Timestamp.fromMillis(now.toMillis() + LOCK_TTL_MS);

  try {
    const result = await adminDb.runTransaction(async (t) => {
      const [snap] = await Promise.all([
        t.get(lockRef),
        assertTournamentWritable(adminDb, tournamentId, "capture", t),
      ]);
      if (snap.exists) {
        const data = snap.data() as Record<string, unknown>;
        const releasedAt = data.releasedAt as Timestamp | undefined;
        const currentExpiresAt = data.expiresAt as Timestamp | undefined;
        const isExpired = currentExpiresAt ? currentExpiresAt.toMillis() <= now.toMillis() : true;
        const isReleased = !!releasedAt;

        if (!isExpired && !isReleased && data.ownerUid && data.ownerUid !== user.uid) {
          return { ok: false as const, conflict: true as const, lock: { id: snap.id, ...data } };
        }
      }

      t.set(
        lockRef,
        {
          matchId,
          teamKey,
          ownerUid: user.uid,
          ownerName: user.displayName,
          createdAt: now,
          expiresAt,
          heartbeatAt: now,
          releasedAt: null,
          hiddenAt: null,
        },
        { merge: true }
      );

      return {
        ok: true as const,
        conflict: false as const,
        lock: {
          id: lockId,
          matchId,
          teamKey,
          ownerUid: user.uid,
          expiresAt: expiresAt.toDate().toISOString(),
        },
      };
    });

    if (!result.ok) {
      const conflict = result.lock as Record<string, unknown>;
      const conflictExpires = conflict.expiresAt as Timestamp | undefined;
      return NextResponse.json(
        {
          error: "Lock already held",
          lock: {
            id: conflict.id,
            matchId: conflict.matchId,
            teamKey: conflict.teamKey,
            ownerUid: conflict.ownerUid,
            ownerName: String(conflict.ownerName ?? "").trim() || "Unknown tracker",
            expiresAt: conflictExpires?.toDate?.()?.toISOString?.() ?? null,
          },
        },
        { status: 409 }
      );
    }

    void logTrackerMatchAction(
      adminDb,
      { uid: user.uid, email: user.email, displayName: user.displayName },
      tournamentId,
      matchId,
      teamKey,
      "lock_acquire"
    );

    return NextResponse.json(result);
  } catch (err: unknown) {
    if (isTournamentReadOnlyError(err)) return tournamentReadOnlyResponse(err);
    console.error("Lock acquire failed", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
