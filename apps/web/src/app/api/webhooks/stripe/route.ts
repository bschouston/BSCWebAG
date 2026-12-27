import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase/admin";
import { constructStripeWebhookEvent, getStripe, paymentIntentIdFromSession } from "@/lib/stripe-wallet";
import { syncRegistrationToTournament } from "@/lib/registration-tournament-sync";
import { sendPaymentReceipt, sendInstallmentUpdate, sendRegistrationConfirmation } from "@/lib/email";
import { confirmationEmailFieldsForEvent } from "@/lib/registration-forms/confirmation-email-fields";
import {
    attachCardFromSetupCheckout,
    creditTokenPurchaseFromCheckout,
} from "@/lib/token-purchase";
import { registrationDisplayAmount } from "@/lib/registration-fee";

export const dynamic = "force-dynamic";
// App Router reads the raw body via request.text() / request.arrayBuffer() —
// no bodyParser config needed (that was Pages Router only).

const TOTAL_INSTALLMENTS = 3;

async function syncRegistrationAfterPayment(
    eventId: string,
    registrationId: string
) {
    const adminDb = getAdminDb();
    const ref = adminDb
        .collection("events")
        .doc(eventId)
        .collection("event_registrations")
        .doc(registrationId);
    const snap = await ref.get();
    if (!snap.exists) return;
    await syncRegistrationToTournament(adminDb, eventId, registrationId, snap.data() as Record<string, unknown>);
}

/** Parse and validate the registrations JSON from Stripe metadata. */
function parseRegistrations(
    meta: string | undefined | null
): { eventId: string; registrationId: string }[] | null {
    if (!meta) return null;
    try {
        return JSON.parse(meta);
    } catch {
        return null;
    }
}

export async function POST(request: NextRequest) {
    const adminDb = getAdminDb();

    const signature = request.headers.get("stripe-signature");

    if (!signature) {
        return NextResponse.json({ error: "Missing stripe-signature header" }, { status: 400 });
    }

    let event: Stripe.Event;

    try {
        const rawBody = await request.text();
        event = constructStripeWebhookEvent(rawBody, signature);
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Webhook signature verification failed";
        console.error("Stripe webhook error:", message);
        return NextResponse.json({ error: message }, { status: 400 });
    }

    const stripe = getStripe(event.livemode === false ? "test" : "live");

    // ── checkout.session.completed ───────────────────────────────────────────
    if (event.type === "checkout.session.completed") {
        const session = event.data.object as Stripe.Checkout.Session;

        // Wallet: save card (setup mode)
        if (session.mode === "setup" || session.metadata?.purpose === "wallet_setup") {
            try {
                await attachCardFromSetupCheckout(session);
            } catch (err) {
                console.error("wallet_setup webhook failed:", err);
            }
            return NextResponse.json({ received: true });
        }

        // Wallet: token purchase
        if (session.metadata?.purpose === "token_purchase") {
            try {
                await creditTokenPurchaseFromCheckout(session);
            } catch (err) {
                console.error("token_purchase webhook failed:", err);
                return NextResponse.json({ error: "token credit failed" }, { status: 500 });
            }
            return NextResponse.json({ received: true });
        }

        // Merch shop pre-order (manual capture)
        if (session.metadata?.purpose === "shop_order") {
            try {
                const { fulfillShopOrderAuthorized } = await import("@/lib/shop/fulfill-authorized");
                await fulfillShopOrderAuthorized(session);
            } catch (err) {
                console.error("shop_order webhook failed:", err);
                try {
                    const piId =
                        typeof session.payment_intent === "string"
                            ? session.payment_intent
                            : session.payment_intent?.id;
                    if (piId) {
                        await stripe.paymentIntents.cancel(piId);
                    }
                } catch (cancelErr) {
                    console.error("shop_order cancel after fulfill failure:", cancelErr);
                }
                return NextResponse.json({ error: "shop order fulfill failed" }, { status: 500 });
            }
            return NextResponse.json({ received: true });
        }

        // Merch shop re-pay after capture failure (automatic capture)
        if (session.metadata?.purpose === "shop_order_repay") {
            try {
                const { fulfillShopOrderRepaid } = await import("@/lib/shop/fulfill-authorized");
                await fulfillShopOrderRepaid(session);
            } catch (err) {
                console.error("shop_order_repay webhook failed:", err);
                return NextResponse.json({ error: "shop order repay failed" }, { status: 500 });
            }
            return NextResponse.json({ received: true });
        }

        const registrations = parseRegistrations(session.metadata?.registrations);
        if (!registrations) {
            return NextResponse.json({ received: true });
        }
        if (event.livemode === false) {
            console.warn("Ignoring test-mode featured registration checkout", session.id);
            return NextResponse.json({ received: true });
        }

        const sessionId = session.id;
        const isSubscription = session.mode === "subscription";
        const amountPaid = (session.amount_total ?? 0) / 100;

        await Promise.all(
            registrations.map(async ({ eventId, registrationId }) => {
                const ref = adminDb
                    .collection("events")
                    .doc(eventId)
                    .collection("event_registrations")
                    .doc(registrationId);

                const [regSnap, eventSnap] = await Promise.all([
                    ref.get(),
                    adminDb.collection("events").doc(eventId).get(),
                ]);

                const reg = regSnap.data();
                const eventDoc = eventSnap.data();

                if (!reg) return;

                const eventTitle = eventDoc?.title ?? "the event";

                const paymentIntentId = paymentIntentIdFromSession(session);

                // Idempotency: skip main processing if already processed for this session
                if (reg.receiptStripeSession === sessionId) {
                    if (paymentIntentId && reg.stripePaymentIntentId !== paymentIntentId) {
                        await ref.update({ stripePaymentIntentId: paymentIntentId });
                    }
                    return;
                }

                const wasDraft = reg.isDraft === true;
                const name = [reg.firstName, reg.lastName].filter(Boolean).join(" ") || "Participant";
                const emailFields =
                    wasDraft && reg.email ? await confirmationEmailFieldsForEvent(eventDoc) : [];

                if (isSubscription) {
                    // First installment — mark as partial and promote from draft
                    const subscriptionId =
                        typeof session.subscription === "string"
                            ? session.subscription
                            : (session.subscription as { id?: string })?.id ?? null;

                    const paymentUpdate = {
                        isDraft: false,
                        status: "CONFIRMED",
                        paymentStatus: "partial",
                        paymentType: "installment",
                        installmentsPaid: 1,
                        totalInstallments: TOTAL_INSTALLMENTS,
                        stripeSubscriptionId: subscriptionId,
                        receiptStripeSession: sessionId,
                        stripeLivemode: session.livemode,
                        stripeAmountPaid: amountPaid,
                        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
                    };

                    await ref.update(paymentUpdate);
                    await syncRegistrationAfterPayment(eventId, registrationId);

                    if (!reg.email) return;

                    // For drafts: send registration confirmation first, then installment receipt
                    if (wasDraft) {
                        sendRegistrationConfirmation({
                            to: reg.email,
                            name,
                            eventTitle,
                            eventId,
                            registrationId,
                            amount: registrationDisplayAmount({
                                amountPaid,
                                registrationAmount: reg.amount,
                                fees: eventDoc?.registrationFees,
                            }),
                            registrationDetails: reg,
                            fields: emailFields,
                        }).catch((err) =>
                            console.error("Failed to send registration confirmation email:", err)
                        );
                    }

                    sendInstallmentUpdate({
                        to: reg.email,
                        name,
                        eventTitle,
                        installmentNumber: 1,
                        totalInstallments: TOTAL_INSTALLMENTS,
                        amountPaid,
                        registrationId,
                    }).catch((err) => console.error("Failed to send installment email:", err));
                } else {
                    // One-time full payment
                    if (session.payment_status !== "paid") return;

                    const paymentUpdate = {
                        isDraft: false,
                        status: "CONFIRMED",
                        paymentStatus: "paid",
                        paymentType: "full",
                        receiptStripeSession: sessionId,
                        stripeLivemode: session.livemode,
                        stripeAmountPaid: amountPaid,
                        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
                    };

                    await ref.update(paymentUpdate);
                    await syncRegistrationAfterPayment(eventId, registrationId);

                    if (!reg.email) return;

                    // For drafts: send registration confirmation first, then payment receipt
                    if (wasDraft) {
                        sendRegistrationConfirmation({
                            to: reg.email,
                            name,
                            eventTitle,
                            eventId,
                            registrationId,
                            amount: registrationDisplayAmount({
                                amountPaid,
                                registrationAmount: reg.amount,
                                fees: eventDoc?.registrationFees,
                            }),
                            registrationDetails: reg,
                            fields: emailFields,
                        }).catch((err) =>
                            console.error("Failed to send registration confirmation email:", err)
                        );
                    }

                    sendPaymentReceipt({
                        to: reg.email,
                        name,
                        eventTitle,
                        amountPaid,
                        registrationId,
                    }).catch((err) => console.error("Failed to send payment receipt email:", err));
                }
            })
        );
    }

    // ── invoice.payment_succeeded — subsequent installments ──────────────────
    if (event.type === "invoice.payment_succeeded") {
        if (event.livemode === false) {
            return NextResponse.json({ received: true });
        }
        const invoice = event.data.object as Stripe.Invoice & { subscription?: string | null };

        // Only handle subscription invoices (not one-off payment invoices)
        const subscriptionId =
            typeof invoice.subscription === "string" ? invoice.subscription : null;

        if (!subscriptionId) {
            return NextResponse.json({ received: true });
        }

        // Retrieve the subscription to get registration metadata
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        const paymentType = subscription.metadata?.paymentType;

        if (paymentType !== "installment") {
            return NextResponse.json({ received: true });
        }

        const registrations = parseRegistrations(subscription.metadata?.registrations);
        if (!registrations) {
            return NextResponse.json({ received: true });
        }

        const invoiceAmountPaid = (invoice.amount_paid ?? 0) / 100;
        const invoiceId = invoice.id;

        await Promise.all(
            registrations.map(async ({ eventId, registrationId }) => {
                const ref = adminDb
                    .collection("events")
                    .doc(eventId)
                    .collection("event_registrations")
                    .doc(registrationId);

                const [regSnap, eventSnap] = await Promise.all([
                    ref.get(),
                    adminDb.collection("events").doc(eventId).get(),
                ]);

                const reg = regSnap.data();
                const eventDoc = eventSnap.data();

                if (!reg) return;

                // Idempotency: skip if this invoice was already processed
                if (reg.lastProcessedInvoice === invoiceId) return;

                // Skip if this is the very first invoice (handled by checkout.session.completed above)
                const currentInstallments = reg.installmentsPaid ?? 0;
                if (currentInstallments === 0) return;

                const newInstallmentCount = currentInstallments + 1;
                const isFullyPaid = newInstallmentCount >= TOTAL_INSTALLMENTS;

                await ref.update({
                    installmentsPaid: newInstallmentCount,
                    paymentStatus: isFullyPaid ? "paid" : "partial",
                    ...(isFullyPaid ? { status: "CONFIRMED" } : {}),
                    lastProcessedInvoice: invoiceId,
                    stripeAmountPaid: (reg.stripeAmountPaid ?? 0) + invoiceAmountPaid,
                });

                if (isFullyPaid) {
                    await syncRegistrationAfterPayment(eventId, registrationId);
                }

                // Cancel the subscription once all installments are paid
                if (isFullyPaid) {
                    try {
                        await stripe.subscriptions.cancel(subscriptionId);
                    } catch (err) {
                        console.error("Failed to cancel subscription after final installment:", err);
                    }
                }

                if (!reg.email) return;
                const name = [reg.firstName, reg.lastName].filter(Boolean).join(" ") || "Participant";
                const eventTitle = eventDoc?.title ?? "the event";

                sendInstallmentUpdate({
                    to: reg.email,
                    name,
                    eventTitle,
                    installmentNumber: newInstallmentCount,
                    totalInstallments: TOTAL_INSTALLMENTS,
                    amountPaid: invoiceAmountPaid,
                    registrationId,
                }).catch((err) => console.error("Failed to send installment update email:", err));
            })
        );
    }

    // Wallet auto replenish (off-session) — credit if API credit was interrupted
    if (event.type === "payment_intent.succeeded") {
        const pi = event.data.object as Stripe.PaymentIntent;
        const purpose = pi.metadata?.purpose;
        const uid = pi.metadata?.firebaseUid;
        if (
            uid &&
            (purpose === "auto_replenish" ||
                purpose === "unit_purchase" ||
                purpose === "package_purchase")
        ) {
            try {
                const tokenAmount = Number(pi.metadata?.tokenAmount);
                if (Number.isInteger(tokenAmount) && tokenAmount > 0) {
                    const reason =
                        purpose === "auto_replenish"
                            ? "auto_replenish"
                            : purpose === "unit_purchase"
                              ? "unit_purchase"
                              : "package_purchase";
                    const { applyTokenLedgerChange } = await import("@/lib/token-ledger");
                    const { paidMintMeta } = await import("@/lib/token-economics");
                    await applyTokenLedgerChange(adminDb, {
                        userId: uid,
                        type: "CREDIT",
                        amount: tokenAmount,
                        reason,
                        description:
                            reason === "auto_replenish"
                                ? `Auto replenish: ${tokenAmount} tokens`
                                : reason === "unit_purchase"
                                  ? `RSVP unit purchase: ${tokenAmount} tokens`
                                  : `RSVP package purchase: ${tokenAmount} tokens`,
                        idempotencyKey: `${purpose}_${pi.id}`,
                        stripePaymentIntentId: pi.id,
                        stripeLivemode: pi.livemode === true,
                        stripeAmountPaid: (pi.amount_received || pi.amount || 0) / 100,
                        meta: {
                            via: "webhook",
                            ...paidMintMeta(pi.amount_received || pi.amount || 0, tokenAmount, pi.currency ?? "usd"),
                        },
                    });
                }
            } catch (err) {
                console.error(`${purpose} webhook credit failed:`, err);
                return NextResponse.json({ error: `${purpose} credit failed` }, { status: 500 });
            }
            return NextResponse.json({ received: true });
        }
    }

    // Chargebacks / disputes — freeze wallet; never auto-claw tokens
    if (
        event.type === "charge.dispute.created" ||
        event.type === "charge.dispute.updated" ||
        event.type === "charge.dispute.closed" ||
        event.type === "charge.dispute.funds_withdrawn"
    ) {
        try {
            const { handleStripeDisputeEvent } = await import("@/lib/billing-freeze");
            const dispute = event.data.object as Stripe.Dispute;
            const result = await handleStripeDisputeEvent(event.type, dispute);
            console.info("dispute webhook:", event.type, result);
        } catch (err) {
            console.error("dispute webhook failed:", err);
            return NextResponse.json({ error: "dispute handler failed" }, { status: 500 });
        }
        return NextResponse.json({ received: true });
    }

    // Return 200 quickly so Stripe doesn't retry
    return NextResponse.json({ received: true });
}
