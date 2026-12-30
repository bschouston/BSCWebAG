import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { syncRegistrationToTournament } from "@/lib/registration-tournament-sync";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { sendRegistrationConfirmation } from "@/lib/email";
import { confirmationEmailFieldsForEvent } from "@/lib/registration-forms/confirmation-email-fields";
import { registrationFeeAmount } from "@/lib/registration-fee";
import { registrationInviteIsValid } from "@/lib/registration-invite";
import { planPublicRegistration } from "@/lib/public-registration";

function coerceToMillis(value: unknown): number {
    if (!value) return Number.NaN;
    if (value instanceof Timestamp) return value.toMillis();
    if (value instanceof Date) return value.getTime();
    if (typeof value === "number") return value;
    if (typeof value === "string") {
        const ms = Date.parse(value);
        return Number.isNaN(ms) ? Number.NaN : ms;
    }
    if (typeof value === "object") {
        // Firestore Timestamp sometimes serialized as { seconds, nanoseconds }
        const v = value as { seconds?: unknown; nanoseconds?: unknown; _seconds?: unknown; _nanoseconds?: unknown };
        const seconds = typeof v.seconds === "number" ? v.seconds : typeof v._seconds === "number" ? v._seconds : undefined;
        const nanos =
            typeof v.nanoseconds === "number" ? v.nanoseconds : typeof v._nanoseconds === "number" ? v._nanoseconds : undefined;
        if (typeof seconds === "number") {
            const ms = seconds * 1000 + (typeof nanos === "number" ? Math.floor(nanos / 1e6) : 0);
            return ms;
        }
        // Last resort: duck-type Timestamp-ish objects
        const maybe = value as { toMillis?: unknown };
        if (typeof maybe.toMillis === "function") {
            try {
                const ms = (maybe.toMillis as () => unknown)();
                return typeof ms === "number" ? ms : Number.NaN;
            } catch {
                return Number.NaN;
            }
        }
    }
    return Number.NaN;
}

export async function POST(
    req: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const adminDb = getAdminDb();
        const { id: eventId } = await params;
        const body = await req.json();

        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return NextResponse.json({ error: "Invalid registration" }, { status: 400 });
        }
        if (body.registrationId) {
            return NextResponse.json(
                { error: "Registrations can't be edited here. Please contact the organizer." },
                { status: 400 }
            );
        }

        if (!eventId) {
            return NextResponse.json({ error: "Missing Event ID" }, { status: 400 });
        }

        const eventSnap = await adminDb.collection("events").doc(eventId).get();
        const eventData = eventSnap.data() as any;
        if (!eventSnap.exists) {
            return NextResponse.json({ error: "Event not found" }, { status: 404 });
        }

        const inviteOk = registrationInviteIsValid(eventData, body.invite);
        // Admin hard-close: no new registrations unless a valid enabled invite is presented
        if (eventData?.registrationsClosedAt && !inviteOk) {
            return NextResponse.json(
                { error: "Registrations are closed for this event." },
                { status: 403 }
            );
        }

        const now = Timestamp.now();
        const regStartMs = coerceToMillis(eventData?.registrationStart);
        if (
            !inviteOk &&
            Number.isFinite(regStartMs) &&
            now.toMillis() < regStartMs
        ) {
            return NextResponse.json(
                { error: "Registration has not opened yet for this event." },
                { status: 403 }
            );
        }

        const regEndMs = coerceToMillis(eventData?.registrationEnd);
        const isAfterEnd =
            !inviteOk && Number.isFinite(regEndMs) && regEndMs <= now.toMillis();

        const plan = planPublicRegistration(body, {
            hasFee: registrationFeeAmount(eventData?.registrationFees) != null,
            isAfterEnd,
        });
        if (!plan.ok) {
            return NextResponse.json(
                { error: "Registration details could not be confirmed. Please refresh the page and try again." },
                { status: 400 }
            );
        }

        const baseRegistrationData: Record<string, any> = {
            ...plan.fields,
            registeredAt: FieldValue.serverTimestamp(),
            status: plan.status,
        };
        if (inviteOk) {
            baseRegistrationData.registrationInviteUsed = true;
        }
        if (plan.status === "WAITLISTED") {
            baseRegistrationData.waitlistedAt = FieldValue.serverTimestamp();
        }

        const docRef = await adminDb
            .collection("events")
            .doc(eventId)
            .collection("event_registrations")
            .add(baseRegistrationData);

        const registrationId = docRef.id;

        // Send confirmation email only for non-draft registrations.
        // Drafts are payment-pending — the webhook sends the email after payment succeeds.
        if (body.email && !baseRegistrationData.isDraft) {
            const eventTitle = eventData?.title ?? "the event";
            const amount = registrationFeeAmount(eventData?.registrationFees) ?? undefined;
            const name = [body.firstName, body.lastName].filter(Boolean).join(" ") || "Participant";

            const fields = await confirmationEmailFieldsForEvent(eventData);
            sendRegistrationConfirmation({
                to: body.email,
                name,
                eventTitle,
                eventId,
                registrationId,
                amount,
                registrationDetails: plan.fields,
                fields,
            }).catch(err => console.error("Failed to send registration confirmation email:", err));
        }

        const finalSnap = await docRef.get();
        const finalReg = finalSnap.data() as Record<string, unknown> | undefined;
        const isPaymentDraft =
            Boolean(finalReg?.isDraft) || finalReg?.paymentStatus === "pending_payment";
        // Roster sync runs after payment (webhook) — skip for unpaid drafts so submit isn't blocked.
        if (finalReg && !isPaymentDraft) {
            await syncRegistrationToTournament(adminDb, eventId, registrationId, finalReg);
        }

        return NextResponse.json({
            success: true,
            id: registrationId,
            status: plan.status,
        });

    } catch (error: any) {
        console.error("Error creating registration:", error);
        return NextResponse.json(
            { error: error.message || "Failed to save registration" },
            { status: 500 }
        );
    }
}
