import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";
import { resolveSiteUrl } from "@/lib/site-url";
import {
  buildRegistrationInviteUrl,
  newRegistrationInviteToken,
} from "@/lib/registration-invite";

export const dynamic = "force-dynamic";

function invitePayload(
  req: NextRequest,
  eventId: string,
  formId: string,
  enabled: boolean,
  token: string
) {
  const origin = resolveSiteUrl(req);
  const inviteUrl =
    enabled && token
      ? buildRegistrationInviteUrl({ formId, eventId, token, origin })
      : null;
  return {
    ok: true,
    enabled,
    inviteUrl,
    registrationInviteEnabled: enabled,
  };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ eventId: string }> }
) {
  const { error } = await requireAdmin(req);
  if (error) return error;

  const { eventId } = await params;
  const snap = await getAdminDb().collection("events").doc(eventId).get();
  if (!snap.exists) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }
  const data = snap.data() ?? {};
  const formId =
    typeof data.registrationFormId === "string" ? data.registrationFormId.trim() : "";
  const token =
    typeof data.registrationInviteToken === "string" ? data.registrationInviteToken : "";
  const enabled = data.registrationInviteEnabled === true;
  return NextResponse.json(invitePayload(req, eventId, formId, enabled, token));
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ eventId: string }> }
) {
  const { error } = await requireAdmin(req);
  if (error) return error;

  const { eventId } = await params;
  const body = (await req.json().catch(() => ({}))) as {
    enabled?: unknown;
    rotate?: unknown;
  };

  const adminDb = getAdminDb();
  const ref = adminDb.collection("events").doc(eventId);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: "Event not found" }, { status: 404 });
  }

  const data = snap.data() ?? {};
  const formId =
    typeof data.registrationFormId === "string" ? data.registrationFormId.trim() : "";
  if (!formId) {
    return NextResponse.json(
      { error: "Link a registration form before creating an invite link." },
      { status: 400 }
    );
  }

  let token =
    typeof data.registrationInviteToken === "string" && data.registrationInviteToken
      ? data.registrationInviteToken
      : "";
  let enabled = data.registrationInviteEnabled === true;

  const update: Record<string, unknown> = { updatedAt: Timestamp.now() };

  if (body.rotate === true) {
    token = newRegistrationInviteToken();
    update.registrationInviteToken = token;
  }

  if (typeof body.enabled === "boolean") {
    enabled = body.enabled;
    update.registrationInviteEnabled = enabled;
    if (enabled && !token) {
      token = newRegistrationInviteToken();
      update.registrationInviteToken = token;
    }
  }

  if (Object.keys(update).length > 1) {
    await ref.update(update);
  }

  if (!token) {
    const fresh = await ref.get();
    const t = fresh.data()?.registrationInviteToken;
    token = typeof t === "string" ? t : "";
  }

  return NextResponse.json(invitePayload(req, eventId, formId, enabled, token));
}
