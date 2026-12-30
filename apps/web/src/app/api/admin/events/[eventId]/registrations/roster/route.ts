import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireAdmin } from "@/lib/auth/server-auth";
import { getRegistrationForm } from "@/lib/registration-forms/server";
import { registrationIsVisibleOnRoster } from "@/lib/registration-status";

export const dynamic = "force-dynamic";

/** Keeps the "Signed" result in CSV export without sending megabytes of signature images. */
const SIGNATURE_PLACEHOLDER = "data:image/png;base64,";

/** Admin roster for one event: confirmed, waitlisted, and unpaid pending registrations. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ eventId: string }> }
) {
  const { error } = await requireAdmin(req);
  if (error) return error;

  try {
    const { eventId } = await params;
    const eventRef = getAdminDb().collection("events").doc(eventId);
    const eventDoc = await eventRef.get();
    if (!eventDoc.exists) {
      return NextResponse.json({ error: "Event not found" }, { status: 404 });
    }
    const eventData = eventDoc.data() ?? {};

    const formId =
      typeof eventData.registrationFormId === "string" ? eventData.registrationFormId.trim() : "";
    const [snap, form] = await Promise.all([
      eventRef.collection("event_registrations").orderBy("registeredAt", "desc").get(),
      formId ? getRegistrationForm(formId) : null,
    ]);

    const registrations = snap.docs
      .filter((doc) => !doc.data().isDraft)
      .filter((doc) => {
        const r = doc.data();
        if (registrationIsVisibleOnRoster(r)) return true;
        const status = String(r.status ?? "").toUpperCase();
        const payment = String(r.paymentStatus ?? "").toLowerCase();
        return (
          status === "PENDING_PAYMENT" || payment === "pending_payment" || payment === "pending"
        );
      })
      .map((doc) => {
        const data = { ...doc.data() };
        for (const [key, value] of Object.entries(data)) {
          if (typeof value === "string" && value.startsWith("data:image/")) {
            data[key] = SIGNATURE_PLACEHOLDER;
          }
        }
        return {
          id: doc.id,
          ...data,
          registeredAt: data.registeredAt?.toDate?.()?.toISOString() || null,
        };
      });

    return NextResponse.json({
      eventTitle: typeof eventData.title === "string" ? eventData.title : null,
      registrations,
      formFields: form?.fields ?? null,
      formSections: form?.sections ?? null,
    });
  } catch (err) {
    console.error("Admin registrations roster error:", err);
    return NextResponse.json({ error: "Failed to load registrations" }, { status: 500 });
  }
}
