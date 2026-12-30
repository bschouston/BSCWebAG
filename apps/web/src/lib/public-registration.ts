/**
 * Rules for what the public registration endpoint accepts. Only fields owned
 * by the server are removed, so answers from any form version are kept.
 */

const RESERVED_KEYS = new Set([
  "id",
  "invite",
  "registrationId",
  "registrationInviteUsed",
  "isDraft",
  "status",
  "paymentStatus",
  "paymentType",
  "registeredAt",
  "waitlistedAt",
  "archivedAt",
  "amount",
  "amountPaid",
  "registrationAmount",
  "installmentsPaid",
  "totalInstallments",
  "lastProcessedInvoice",
  "receiptStripeSession",
  "refundedAt",
  "adminCreatedBy",
  "adminCreatedAt",
  "lastReminderSentAt",
  "promotedFromWaitlistAt",
  "promotedFromWaitlistBy",
  "promotionCancelledAt",
  "googleSheetsSyncedAt",
]);

export function isReservedRegistrationKey(key: string): boolean {
  return RESERVED_KEYS.has(key) || /^stripe[A-Z]/.test(key);
}

export type PublicRegistrationPlan =
  | { ok: false }
  | {
      ok: true;
      fields: Record<string, unknown>;
      status: "PENDING_PAYMENT" | "WAITLISTED" | "CONFIRMED";
    };

/**
 * Decide the stored fields and status for a new public registration.
 * Requests produced by the registration form keep the same outcome as before.
 */
export function planPublicRegistration(
  body: Record<string, unknown>,
  opts: { hasFee: boolean; isAfterEnd: boolean }
): PublicRegistrationPlan {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (!isReservedRegistrationKey(key)) fields[key] = value;
  }

  const wantsPayment = Boolean(body.isDraft) || body.paymentStatus === "pending_payment";
  const wantsWaitlist = body.paymentStatus === "waitlisted_no_payment";

  if (wantsPayment) {
    // The webhook only sends the confirmation email when isDraft is true.
    fields.isDraft = opts.hasFee ? true : body.isDraft;
    fields.paymentStatus = opts.hasFee ? "pending_payment" : body.paymentStatus;
    for (const key of ["isDraft", "paymentStatus"]) {
      if (fields[key] === undefined) delete fields[key];
    }
    return { ok: true, fields, status: "PENDING_PAYMENT" };
  }

  if (opts.hasFee) {
    if (!wantsWaitlist) return { ok: false };
    fields.isDraft = false;
    fields.paymentStatus = "waitlisted_no_payment";
    return { ok: true, fields, status: "WAITLISTED" };
  }

  if (wantsWaitlist) {
    if (body.isDraft !== undefined) fields.isDraft = false;
    fields.paymentStatus = "waitlisted_no_payment";
  }
  return { ok: true, fields, status: opts.isAfterEnd ? "WAITLISTED" : "CONFIRMED" };
}
