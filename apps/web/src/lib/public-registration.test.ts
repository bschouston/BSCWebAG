import assert from "node:assert/strict";
import { planPublicRegistration } from "./public-registration";

const answers = { firstName: "A", email: "a@example.com", eventId: "e1", title: "Mr" };
const paid = { ...answers, isDraft: true, paymentStatus: "pending_payment" };
const waitlist = { ...answers, isDraft: false, paymentStatus: "waitlisted_no_payment" };

// Shapes sent by the registration form are stored unchanged.
for (const isAfterEnd of [false, true]) {
  assert.deepEqual(planPublicRegistration(paid, { hasFee: true, isAfterEnd }), {
    ok: true,
    fields: paid,
    status: "PENDING_PAYMENT",
  });
  assert.deepEqual(planPublicRegistration(waitlist, { hasFee: true, isAfterEnd }), {
    ok: true,
    fields: waitlist,
    status: "WAITLISTED",
  });
}
assert.deepEqual(planPublicRegistration(waitlist, { hasFee: false, isAfterEnd: true }), {
  ok: true,
  fields: waitlist,
  status: "WAITLISTED",
});
assert.deepEqual(planPublicRegistration(answers, { hasFee: false, isAfterEnd: false }), {
  ok: true,
  fields: answers,
  status: "CONFIRMED",
});

// A paid event cannot be confirmed without payment.
assert.deepEqual(planPublicRegistration(answers, { hasFee: true, isAfterEnd: false }), { ok: false });
assert.deepEqual(
  planPublicRegistration({ ...answers, paymentStatus: "paid" }, { hasFee: true, isAfterEnd: false }),
  { ok: false }
);
assert.deepEqual(
  planPublicRegistration(
    { ...answers, isDraft: true, paymentStatus: "paid", receiptStripeSession: "x", stripeFee: 1, amount: 1 },
    { hasFee: true, isAfterEnd: false }
  ),
  { ok: true, fields: paid, status: "PENDING_PAYMENT" }
);

console.log("public-registration tests passed");
