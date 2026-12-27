/**
 * Rewrite Bohra Super Bowl registrations that were saved under the old form keys.
 *
 * Dry run (default):
 *   npx tsx --env-file=.env.local scripts/fix-super-bowl-registration-keys.ts
 * Apply:
 *   npx tsx --env-file=.env.local scripts/fix-super-bowl-registration-keys.ts --apply
 */
import { readFileSync } from "node:fs";
import { initializeApp, getApps, cert, type ServiceAccount } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

const EVENT_ID = "dH6IsMIekqpy0HS1OoFY";
const FORM_ID = "DjZ73x2xxpopkyTApUYj";

const RENAMES: Array<[from: string, to: string]> = [
  ["Title", "title"],
  ["FirstName", "firstName"],
  ["LastName", "lastName"],
  ["InstagramHandle", "instagramHandle"],
];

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

function hasValue(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  return true;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const db = getDb();

  const formSnap = await db.collection("registrationForms").doc(FORM_ID).get();
  if (!formSnap.exists) throw new Error(`Form ${FORM_ID} not found`);
  const formFields = (formSnap.data()?.fields ?? []) as Array<{ id?: string }>;
  const formIds = new Set(formFields.map((field) => String(field.id ?? "")).filter(Boolean));
  for (const required of ["title", "firstName", "lastName", "instagramHandle"]) {
    if (!formIds.has(required)) {
      throw new Error(`Form is missing canonical key ${required}; aborting`);
    }
  }

  const snap = await db.collection("events").doc(EVENT_ID).collection("event_registrations").get();
  console.log(`Registrations: ${snap.size}`);
  console.log(apply ? "Mode: apply" : "Mode: dry run");

  let changed = 0;
  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const updates: Record<string, unknown> = {};
    const notes: string[] = [];

    for (const [from, to] of RENAMES) {
      const hasOld = Object.prototype.hasOwnProperty.call(data, from);
      if (!hasOld) continue;
      if (!hasValue(data[to]) && hasValue(data[from])) {
        updates[to] = data[from];
        notes.push(`${from} -> ${to}`);
      } else if (hasValue(data[to])) {
        notes.push(`${from} present; kept existing ${to}`);
      } else {
        notes.push(`${from} present but empty; removed`);
      }
      updates[from] = FieldValue.delete();
    }

    const leftover = Object.keys(data).filter((key) =>
      ["Title", "FirstName", "LastName", "InstagramHandle"].includes(key)
    );

    if (notes.length === 0) {
      console.log(`- ${doc.id} status=${String(data.status ?? "")} no key changes`);
      continue;
    }

    changed += 1;
    console.log(`- ${doc.id} status=${String(data.status ?? "")} ${notes.join("; ")}`);
    if (leftover.length) {
      console.log(`  leftover old keys: ${leftover.join(", ")}`);
    }

    if (apply) {
      await doc.ref.update(updates);
    }
  }

  console.log(`${apply ? "Updated" : "Would update"} ${changed} registration(s)`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
