import { writeFileSync } from "node:fs";
import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { call, db, dump, resetData, seedTournament, settle, signIn } from "./harness";

const sent = vi.hoisted(() => [] as { to: string; subject: string }[]);
vi.mock("node-mailjet", () => ({
  default: {
    apiConnect: () => ({
      post: () => ({
        request: async (b: any) => {
          sent.push({ to: b.Messages[0].To[0].Email, subject: b.Messages[0].Subject });
          return { body: { Messages: [{ Status: "success" }] } };
        },
      }),
    }),
  },
}));

const secret = "whsec_emulator";
const stripeKey = process.env.BSC_STRIPE_TEST_KEY || "sk_test_emulator";
const recorded: Record<string, unknown> = {};
let admin: string;

beforeAll(async () => {
  Object.assign(process.env, { MAILJET_API_KEY: "k", MAILJET_API_SECRET: "s", STRIPE_SECRET_KEY: stripeKey, STRIPE_WEBHOOK_SECRET: secret });
  await resetData();
  admin = await signIn("admin", { role: "SUPER_ADMIN" });
});
afterAll(() => {
  if (process.env.BSC_RECORD_TO) writeFileSync(process.env.BSC_RECORD_TO + ".reg", JSON.stringify(recorded));
});

const pay = (eventId: string, registrationId: string) => {
  const body = JSON.stringify({
    id: "evt_1", object: "event", type: "checkout.session.completed", livemode: true,
    data: { object: { id: "cs_1", object: "checkout.session", mode: "payment", payment_status: "paid", livemode: true, amount_total: 5000, payment_intent: "pi_1", metadata: { registrations: JSON.stringify([{ eventId, registrationId }]) } } },
  });
  return call("web", "POST", "webhooks/stripe", { body, headers: { "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload: body, secret }) } });
};

describe.each(["NONE", "ACTIVE", "ARCHIVED", ...(process.env.BSC_SOURCE_ROOT ? [] : ["COMPLETED"])])("registrations, tournament: %s", (kind) => {
  it("signs up, pays, emails, and accepts admin edits", async () => {
    sent.length = 0;
    const id = kind.toLowerCase();
    const eventId = `ev-${id}`;
    if (kind === "NONE") await db.doc(`events/${eventId}`).set({ title: `Event ${id}` });
    else await seedTournament(id, kind);
    const before = await dump(`tournaments/${id}`, true);
    const register = (body: object) => call("web", "POST", "events/[id]/register", { params: { id: eventId }, body });
    const reg = async (rid: string) => (await db.doc(`events/${eventId}/event_registrations/${rid}`).get()).data();
    const out: unknown[] = [];

    const free = await register({ firstName: "Free", lastName: "Person", email: "free@example.com" });
    expect(free.body.status).toBe("CONFIRMED");
    out.push(free);

    await db.doc(`events/${eventId}`).update({ registrationFees: [{ type: "Standard", amount: 50 }] });
    const paid = await register({ firstName: "Paid", lastName: "Person", email: "paid@example.com", isDraft: true, paymentStatus: "pending_payment" });
    expect(paid.body.status).toBe("PENDING_PAYMENT");
    out.push(paid);

    if (process.env.BSC_STRIPE_TEST_KEY) {
      const checkout = await call("web", "POST", "checkout", { body: { items: [{ id: "x", type: "registration", title: "Reg", amount: 50, metadata: { eventId, registrationId: paid.body.id } }] } });
      expect(checkout.status).toBe(200);
      out.push({ checkout: String(checkout.body.url).startsWith("https://checkout.stripe.com/") });
    }

    expect((await pay(eventId, paid.body.id)).status).toBe(200);
    expect((await pay(eventId, paid.body.id)).status).toBe(200);
    expect(await reg(paid.body.id)).toMatchObject({ status: "CONFIRMED", paymentStatus: "paid", isDraft: false });

    const edit = await call("web", "PATCH", "admin/events/[eventId]/registrations/[registrationId]", {
      token: admin, params: { eventId, registrationId: paid.body.id }, body: { updates: { lastName: "Edited" } },
    });
    expect(edit.status).toBe(200);
    out.push(edit);
    await settle();
    expect(sent.map((m) => m.to).sort()).toEqual(["free@example.com", "paid@example.com", "paid@example.com"]);

    const player = (await db.doc(`tournaments/${id}/players/${paid.body.id}`).get()).data();
    if (kind === "ACTIVE") expect(player?.displayName).toBe("Paid Edited");
    if ((kind === "ARCHIVED" || kind === "COMPLETED") && !process.env.BSC_SOURCE_ROOT) expect(await dump(`tournaments/${id}`, true)).toEqual(before);

    recorded[kind] = {
      out, emails: [...sent].sort((a, b) => (a.to + a.subject < b.to + b.subject ? -1 : 1)),
      regs: [await reg(free.body.id), await reg(paid.body.id)],
      ...(kind === "ARCHIVED" ? {} : { tournament: await dump(`tournaments/${id}`) }),
    };
  });
});
