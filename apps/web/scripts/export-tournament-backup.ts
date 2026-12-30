/**
 * Read-only export of tournament data, tracker config, audit logs, and the
 * currently deployed security rules. Player photos and their links are omitted.
 *
 *   npx tsx --env-file=.env.local scripts/export-tournament-backup.ts <output-dir>
 *   npx tsx scripts/export-tournament-backup.ts --verify <output-dir>
 *
 * The output directory must be outside the repository because it holds personal data.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { cert, initializeApp, type ServiceAccount } from "firebase-admin/app";
import {
  DocumentReference,
  GeoPoint,
  Timestamp,
  getFirestore,
  type CollectionReference,
  type DocumentSnapshot,
  type Firestore,
} from "firebase-admin/firestore";
import { getSecurityRules } from "firebase-admin/security-rules";

type ExportedDoc = { path: string; data: Record<string, unknown> };
type Manifest = {
  createdAt: string;
  projectId: string;
  omittedPhotoFields: number;
  files: { name: string; sha256: string; documents?: number }[];
};

const PHOTO_KEYS = new Set(["photoUrl", "portraitUrl", "playerPhotoUrl"]);
let omitted = 0;

const sha256 = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");

function isPhotoLink(value: unknown): boolean {
  return typeof value === "string" && /registration-photos(%2F|\/)/i.test(value);
}

function encode(value: unknown): unknown {
  if (value instanceof Timestamp) {
    return { __type: "timestamp", seconds: value.seconds, nanoseconds: value.nanoseconds };
  }
  if (value instanceof GeoPoint) {
    return { __type: "geopoint", latitude: value.latitude, longitude: value.longitude };
  }
  if (value instanceof DocumentReference) return { __type: "reference", path: value.path };
  if (Buffer.isBuffer(value)) return { __type: "bytes", base64: value.toString("base64") };
  if (Array.isArray(value)) {
    return value
      .filter((item) => {
        const drop =
          isPhotoLink(item) ||
          (item && typeof item === "object" && isPhotoLink((item as { value?: unknown }).value));
        if (drop) omitted += 1;
        return !drop;
      })
      .map(encode);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (PHOTO_KEYS.has(key) || isPhotoLink(item)) {
        omitted += 1;
        continue;
      }
      out[key] = encode(item);
    }
    return out;
  }
  return value;
}

function toDoc(snap: DocumentSnapshot): ExportedDoc {
  return { path: snap.ref.path, data: encode(snap.data() ?? {}) as Record<string, unknown> };
}

async function exportTree(ref: DocumentReference, out: ExportedDoc[]) {
  for (const col of await ref.listCollections()) await exportCollection(col, out);
}

async function exportCollection(col: CollectionReference, out: ExportedDoc[]) {
  // `plays` and `locks` have no children; skip the per-document lookup.
  const leaf = col.id === "plays" || col.id === "locks";
  const snap = await col.get();
  for (const doc of snap.docs) {
    out.push(toDoc(doc));
    if (!leaf) await exportTree(doc.ref, out);
  }
}

function verify(dir: string) {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
  for (const file of manifest.files) {
    const content = readFileSync(join(dir, file.name));
    if (sha256(content) !== file.sha256) throw new Error(`Checksum mismatch: ${file.name}`);
    if (file.documents !== undefined) {
      const docs = JSON.parse(content.toString("utf8")) as ExportedDoc[];
      if (docs.length !== file.documents) throw new Error(`Count mismatch: ${file.name}`);
    }
  }
  console.log(`Verified ${manifest.files.length} file(s) in ${dir}`);
}

async function exportAll(db: Firestore, dir: string, projectId: string) {
  const manifest: Manifest = {
    createdAt: new Date().toISOString(),
    projectId,
    omittedPhotoFields: 0,
    files: [],
  };
  const write = (name: string, content: string, documents?: number) => {
    writeFileSync(join(dir, name), content);
    manifest.files.push({ name, sha256: sha256(content), documents });
    console.log(`  ${name}${documents !== undefined ? ` (${documents} docs)` : ""}`);
  };
  const writeDocs = (name: string, docs: ExportedDoc[]) => write(name, JSON.stringify(docs), docs.length);

  for (const ref of await db.collection("tournaments").listDocuments()) {
    const docs: ExportedDoc[] = [];
    const snap = await ref.get();
    if (snap.exists) docs.push(toDoc(snap));
    await exportTree(ref, docs);
    writeDocs(`tournament-${ref.id}.json`, docs);
  }

  const config: ExportedDoc[] = [];
  await exportCollection(db.collection("sportTrackers"), config);
  // Top-level config only: the private subcollection holds the passcode hash.
  for (const doc of (await db.collection("trackerConfigs").get()).docs) config.push(toDoc(doc));
  writeDocs("tracker-config.json", config);

  writeDocs("tracker-audit-logs.json", (await db.collection("trackerAuditLogs").get()).docs.map(toDoc));

  const rules = getSecurityRules();
  write("firestore.rules", (await rules.getFirestoreRuleset()).source[0].content);
  const bucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
  if (!bucket) throw new Error("Missing NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET");
  write("storage.rules", (await rules.getStorageRuleset(bucket)).source[0].content);

  manifest.omittedPhotoFields = omitted;
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`Omitted ${omitted} photo field(s).`);
}

async function main() {
  const args = process.argv.slice(2);
  const verifyOnly = args.includes("--verify");
  const target = args.find((a) => !a.startsWith("--"));
  if (!target) throw new Error("Usage: export-tournament-backup.ts [--verify] <output-dir>");
  const dir = resolve(target);
  if (verifyOnly) return verify(dir);

  const rel = relative(resolve(__dirname, "../../.."), dir);
  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    throw new Error("Choose an output directory outside the repository.");
  }
  if (existsSync(dir) && readdirSync(dir).length) throw new Error("Output directory is not empty.");

  const path = process.env.FIREBASE_SERVICE_ACCOUNT_KEY_PATH?.trim();
  const raw = path ? readFileSync(path, "utf8") : process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw?.trim()) throw new Error("Missing Firebase Admin credentials in env");
  const credentials = JSON.parse(raw) as ServiceAccount & { project_id?: string };
  const projectId = process.env.FIREBASE_PROJECT_ID ?? credentials.project_id ?? "";
  initializeApp({ credential: cert(credentials), projectId });

  mkdirSync(dir, { recursive: true });
  await exportAll(getFirestore(), dir, projectId);
  verify(dir);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
