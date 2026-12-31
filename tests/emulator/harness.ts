import { generateKeyPairSync } from "node:crypto";
import { join, resolve } from "node:path";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, Timestamp, type DocumentReference } from "firebase-admin/firestore";
import { NextRequest } from "next/server";
import { ROOT } from "../route-inventory";

const isLocal = (host?: string) => /^(127\.0\.0\.1|localhost):\d+$/.test(host ?? "");
export const PROJECT = process.env.GCLOUD_PROJECT ?? "";
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (!PROJECT.startsWith("demo-") || !isLocal(firestoreHost) || !isLocal(authHost)) {
  throw new Error("Emulator tests only run against local emulators and a demo- project.");
}
for (const key of Object.keys(process.env)) {
  if (/^(FIREBASE_(SERVICE|PROJECT)|GOOGLE_APPLICATION|STRIPE_|MAILJET_)/.test(key)) delete process.env[key];
}
process.env.FIREBASE_PROJECT_ID = PROJECT;

// Throwaway key so the Admin SDK can sign custom tokens offline.
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const app =
  getApps()[0] ??
  initializeApp({
    projectId: PROJECT,
    storageBucket: `${PROJECT}.appspot.com`,
    credential: cert({ projectId: PROJECT, clientEmail: `test@${PROJECT}.iam.gserviceaccount.com`, privateKey }),
  });
export const db = getFirestore(app);
export const auth = getAuth(app);

export const SOURCE = resolve(process.env.BSC_SOURCE_ROOT || ROOT);
export const load = (file: string): Promise<any> => import(/* @vite-ignore */ join(SOURCE, file).replace(/\\/g, "/"));

export async function resetData() {
  await fetch(`http://${firestoreHost}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  await fetch(`http://${authHost}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });
}

export async function signIn(uid: string, profile: Record<string, unknown>) {
  const email = `${uid}@example.com`;
  await auth.createUser({ uid, email, password: "test-password" });
  await db.doc(`users/${uid}`).set({ email, firstName: uid, lastName: "Test", ...profile });
  const res = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "test-password", returnSecureToken: true }),
  });
  return (await res.json()).idToken as string;
}

export const signInAll = async () => ({
  web: await signIn("admin", { role: "SUPER_ADMIN" }),
  tracker: await signIn("tablet", { role: "TRACKER", isTrackerDevice: true, isTrackerAdmin: true }),
  tracker2: await signIn("tablet2", { role: "TRACKER", isTrackerDevice: true }),
  fantasy: await signIn("fan", { role: "FANTASY", isFantasyUser: true, isFantasyAdmin: true, fantasyAuthType: "password" }),
});

export type Result = { status: number; body: any };

/** Calls a route handler in-process. `route` uses [param] segments. */
export async function call(
  appName: string,
  method: string,
  route: string,
  opts: { token?: string; params?: Record<string, string>; body?: unknown; query?: string; headers?: Record<string, string> } = {}
): Promise<Result> {
  const mod = await load(`apps/${appName}/src/app/api/${route}/route.ts`);
  const params = opts.params ?? {};
  const path = route.replace(/\[(\w+)\]/g, (_, k) => params[k]);
  const headers: Record<string, string> = { "content-type": "application/json", ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const body = opts.body === undefined ? (method === "GET" ? undefined : "{}") : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
  const req = new NextRequest(`http://localhost/api/${path}${opts.query ?? ""}`, { method, headers, body });
  try {
    const res: Response = await mod[method](req, { params: Promise.resolve(params) });
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch {}
    return { status: res.status, body: parsed };
  } catch (err) {
    return { status: 599, body: { thrown: String((err as Error).message) } };
  }
}

export const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

/** Every document under a ref (or the whole database), keyed by path. */
export async function dump(root?: string, withVersions = false): Promise<Record<string, any>> {
  const out: Record<string, any> = {};
  const visit = async (ref: DocumentReference) => {
    const snap = await ref.get();
    if (snap.exists) out[ref.path] = withVersions ? { v: snap.updateTime!.toMillis() + ":" + snap.updateTime!.nanoseconds, data: snap.data() } : snap.data();
    for (const c of await ref.listCollections()) await Promise.all((await c.listDocuments()).map(visit));
  };
  if (root) await visit(db.doc(root));
  else for (const c of await db.listCollections()) await Promise.all((await c.listDocuments()).map(visit));
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export const TEAMS = ["ta", "tb", "tc", "td"];

export async function seedTracker() {
  const { registerBuiltInTrackers } = await load("packages/shared/src/server.ts");
  await registerBuiltInTrackers(db);
}

export async function seedTournament(id: string, status = "ACTIVE") {
  const eventId = `ev-${id}`;
  const t = db.doc(`tournaments/${id}`);
  const batch = db.batch();
  batch.set(db.doc(`events/${eventId}`), { title: `Event ${id}`, tournamentId: id });
  batch.set(t, { name: `Cup ${id}`, status, statTrackerId: "volleyball.v1", engine: { id: "sets", version: 1 }, eventId, publicLiveEnabled: true, createdAt: Timestamp.fromMillis(1_700_000_000_000) });
  const template = (await db.doc("trackerConfigs/volleyball").get()).data();
  if (template) batch.set(t.collection("settings").doc("tracker"), template);
  batch.set(t.collection("divisions").doc("d1"), { name: "Open", color: "#1a3556" });
  batch.set(t.collection("divisions").doc("d2"), { name: "Spare", color: "#1a3556" });
  TEAMS.forEach((team, i) => {
    batch.set(t.collection("teams").doc(team), { name: `Team ${team}`, divisionId: "d1", color: null });
    for (const n of [1, 2]) {
      const pid = `p${i}${n}`;
      batch.set(db.doc(`events/${eventId}/event_registrations/${pid}`), {
        firstName: `First${pid}`, lastName: `Last${pid}`, email: `${pid}@example.com`, status: "CONFIRMED", paymentStatus: "paid",
        heightFeet: 5, heightInches: 10, dateOfBirth: "01/15/1995", skills: { serving: 3, digging: 4 },
      });
      batch.set(t.collection("players").doc(pid), { displayName: `First${pid} Last${pid}`, teamId: team, number: n });
      batch.set(t.collection("playersPrivate").doc(pid), { email: `${pid}@example.com`, source: { type: "event_registration", eventId, registrationId: pid } });
    }
  });
  [["m1", "ta", "tb"], ["m2", "tc", "td"], ["m3", "ta", "tc"]].forEach(([mid, teamAId, teamBId], i) =>
    batch.set(t.collection("matches").doc(mid), {
      teamAId, teamBId, scheduledAt: Timestamp.fromMillis(1_800_000_000_000 + i * 3_600_000), status: "UPCOMING",
      scoreA: 0, scoreB: 0, currentSet: 1, setScores: [{ a: 0, b: 0 }], playSeq: 0, startedAt: null, completedAt: null,
      winnerTeamId: null, lastPlayAt: null, courtNumber: 1,
    })
  );
  await batch.commit();
  return { id, eventId, ref: t };
}
