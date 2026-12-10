import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";
import { parseYmdParam } from "@/lib/ymd-range";
import { memberFullName } from "@/lib/member-name";
import { sendSuperAdminDailyDigestEmail } from "@/lib/email";
import {
  chicagoHour,
  gatherSuperAdminDailyDigest,
  priorChicagoDateKey,
} from "@/lib/super-admin-daily-digest";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const DIGEST_DOC = "system/superAdminDailyDigest";
const SEND_HOUR_CHICAGO = 5;

function isCronAuthorized(request: NextRequest) {
  const cronSecretHeader = request.headers.get("x-cron-secret");
  const authHeader = request.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const cronSecret = process.env.CRON_SECRET;
  return Boolean(cronSecret && (cronSecretHeader === cronSecret || bearerToken === cronSecret));
}

export async function GET(request: NextRequest) {
  const cronOk = isCronAuthorized(request);
  if (!cronOk) {
    const { error } = await requireAdmin(request);
    if (error) return error;
  }

  const force = request.nextUrl.searchParams.get("force") === "1";
  const dateParam = parseYmdParam(request.nextUrl.searchParams.get("date"));
  const now = new Date();
  const hour = chicagoHour(now);
  const dateKey = dateParam ?? priorChicagoDateKey(now);

  if (!force && !dateParam && hour !== SEND_HOUR_CHICAGO) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: `Outside send window (Chicago hour ${hour}; send at ${SEND_HOUR_CHICAGO})`,
    });
  }

  const adminDb = getAdminDb();
  const digestRef = adminDb.doc(DIGEST_DOC);

  let claimed = true;
  if (!force) {
    claimed = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(digestRef);
      const data = snap.data() ?? {};
      const prior =
        typeof data.lastSentChicagoDateKey === "string" ? data.lastSentChicagoDateKey : null;
      if (prior === dateKey) return false;
      tx.set(
        digestRef,
        {
          lastSentChicagoDateKey: dateKey,
          lastSentAt: now,
          claiming: true,
        },
        { merge: true }
      );
      return true;
    });
  }

  if (!claimed) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: `Already sent for ${dateKey}`,
      dateKey,
    });
  }

  try {
    const summary = await gatherSuperAdminDailyDigest(adminDb, dateKey);
    const supers = await adminDb.collection("users").where("role", "==", "SUPER_ADMIN").get();
    const recipients: Array<{ email: string; name: string }> = [];
    for (const doc of supers.docs) {
      const d = doc.data();
      const email = typeof d.email === "string" ? d.email.trim() : "";
      if (!email) continue;
      recipients.push({
        email,
        name: memberFullName({
          firstName: typeof d.firstName === "string" ? d.firstName : null,
          lastName: typeof d.lastName === "string" ? d.lastName : null,
          displayName: typeof d.displayName === "string" ? d.displayName : null,
        }),
      });
    }

    let sent = 0;
    const errors: string[] = [];
    for (const r of recipients) {
      try {
        await sendSuperAdminDailyDigestEmail({
          to: r.email,
          name: r.name,
          summary,
        });
        sent += 1;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error("daily digest email", r.email, e);
        errors.push(`${r.email}: ${msg}`);
      }
    }

    await digestRef.set(
      {
        lastSentChicagoDateKey: dateKey,
        lastSentAt: now,
        lastRecipientCount: recipients.length,
        lastSentCount: sent,
        lastError: errors.length ? errors.slice(0, 5).join("; ") : null,
        lastNewMembers: summary.newMembers.length,
        claiming: false,
      },
      { merge: true }
    );

    return NextResponse.json({
      ok: true,
      dateKey,
      recipients: recipients.length,
      sent,
      errors: errors.length ? errors : undefined,
      summary: {
        newMembers: summary.newMembers.length,
        needsAttention: summary.needsAttention.length,
        adminActions: summary.adminActivity.items.length,
        weekly: summary.weekly.items.length,
      },
    });
  } catch (err) {
    console.error("daily digest cron", err);
    await digestRef.set(
      {
        lastError: err instanceof Error ? err.message : String(err),
        claiming: false,
      },
      { merge: true }
    );
    return NextResponse.json({ error: "Daily digest failed" }, { status: 500 });
  }
}
