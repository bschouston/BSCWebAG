/**
 * Backfill stripeLivemode and stripeAmountPaid on paid token credits that
 * stored the charge in meta but never wrote the Stripe mode flag.
 *
 * Dry run (default):
 *   npx tsx --env-file=.env.local scripts/backfill-token-livemode.ts
 * Apply:
 *   npx tsx --env-file=.env.local scripts/backfill-token-livemode.ts --apply
 */
import { readFileSync } from "node:fs";
import { initializeApp, getApps, cert, type ServiceAccount } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import Stripe from "stripe";

const PAID_REASONS = new Set([
  "purchase",
  "package_purchase",
  "unit_purchase",
  "auto_replenish",
]);

function getDb() {
  if (!getApps().length) {
    const path = process.env.FIREBASE_SERVICE_ACCOUNT_KEY_PATH?.trim();
    const inline = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
    const raw = path ? readFileSync(path, "utf8") : inline;
    if (!raw?.trim()) throw new Error("Missing Firebase Admin credentials in env");
    initializeApp({
      credential: cert(JSON.parse(raw) as ServiceAccount),
      projectId: process.env.FIREBASE_PROJECT_ID,
    });
  }
  return getFirestore();
}

function stripeClient(mode: "live" | "test"): Stripe {
  const key =
    mode === "test"
      ? process.env.STRIPE_SECRET_KEY_TEST?.trim()
      : process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new Error(`Missing Stripe ${mode} secret`);
  return new Stripe(key);
}

async function retrievePaymentIntent(piId: string): Promise<Stripe.PaymentIntent> {
  const live = stripeClient("live");
  try {
    return await live.paymentIntents.retrieve(piId, { expand: ["latest_charge"] });
  } catch (liveErr) {
    if (!process.env.STRIPE_SECRET_KEY_TEST?.trim()) throw liveErr;
    return stripeClient("test").paymentIntents.retrieve(piId, { expand: ["latest_charge"] });
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  const db = getDb();
  const snap = await db.collection("token_transactions").get();

  let scanned = 0;
  let alreadySet = 0;
  let missingPi = 0;
  let updated = 0;
  let failed = 0;

  for (const doc of snap.docs) {
    const data = doc.data();
    if (data.type !== "CREDIT" || !PAID_REASONS.has(String(data.reason ?? ""))) continue;
    scanned += 1;

    if (typeof data.stripeLivemode === "boolean") {
      alreadySet += 1;
      continue;
    }

    const piId =
      typeof data.stripePaymentIntentId === "string" && data.stripePaymentIntentId
        ? data.stripePaymentIntentId
        : null;
    if (!piId) {
      missingPi += 1;
      console.log(`- ${doc.id} missing payment intent`);
      continue;
    }

    try {
      const pi = await retrievePaymentIntent(piId);
      const charge =
        typeof pi.latest_charge === "object" && pi.latest_charge !== null
          ? pi.latest_charge
          : null;
      const amountPaid = (pi.amount_received || charge?.amount || pi.amount || 0) / 100;
      console.log(
        `- ${doc.id} livemode=${pi.livemode} amountPaid=${amountPaid} reason=${String(data.reason)}`
      );
      if (apply) {
        await doc.ref.update({
          stripeLivemode: pi.livemode === true,
          stripeAmountPaid: amountPaid,
        });
      }
      updated += 1;
    } catch (err) {
      failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      console.log(`- ${doc.id} failed: ${message}`);
    }
  }

  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "dry-run",
        scanned,
        alreadySet,
        missingPi,
        updated,
        failed,
      },
      null,
      2
    )
  );
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
