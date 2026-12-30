import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { DocumentReference, Firestore } from "firebase-admin/firestore";
import { ARCHIVE_COLLECTION, parseArchive, type TournamentArchive, type TournamentArchiveBackup } from "@bsc/shared/archive";
import { getAdminStorage } from "@/lib/firebase/admin";

export const BACKUP_PREFIX = "tournament-archives";
/** Bytes per chunk document, well under Firestore's 1 MiB limit. */
export const CHUNK_BYTES = 500_000;

export class ArchiveIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveIntegrityError";
  }
}

export type StoredResults = { revision: string; checksum: string; chunkCount: number };
export type StoredBackup = { path: string; checksum: string; bytes: number };

export const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
export const archiveRef = (db: Firestore, id: string) => db.collection(ARCHIVE_COLLECTION).doc(id);

export function splitChunks(data: Buffer, size = CHUNK_BYTES): Buffer[] {
  const out: Buffer[] = [];
  for (let i = 0; i < data.length; i += size) out.push(data.subarray(i, i + size));
  return out.length ? out : [Buffer.alloc(0)];
}

const chunkId = (revision: string, i: number) => `${revision}-${String(i).padStart(5, "0")}`;

/** Writes a new immutable revision. `create` fails if a chunk already exists. */
export async function writeResults(ref: DocumentReference, revision: string, results: TournamentArchive): Promise<StoredResults> {
  const data = Buffer.from(JSON.stringify(results), "utf8");
  const chunks = splitChunks(data);
  for (let i = 0; i < chunks.length; i += 8) {
    const batch = ref.firestore.batch();
    chunks.slice(i, i + 8).forEach((c, j) => batch.create(ref.collection("chunks").doc(chunkId(revision, i + j)), { revision, index: i + j, data: c }));
    await batch.commit();
  }
  const stored = { revision, checksum: sha256(data), chunkCount: chunks.length };
  await readResultsJson(ref, stored);
  return stored;
}

export async function readResultsJson(ref: DocumentReference, stored: StoredResults): Promise<string> {
  const snap = await ref.collection("chunks").where("revision", "==", stored.revision).get();
  const parts = snap.docs.map((d) => d.data()).sort((a, b) => a.index - b.index);
  if (parts.length !== stored.chunkCount || parts.some((p, i) => p.index !== i)) {
    throw new ArchiveIntegrityError("Archived results are incomplete.");
  }
  const data = Buffer.concat(parts.map((p) => Buffer.from(p.data)));
  if (sha256(data) !== stored.checksum) throw new ArchiveIntegrityError("Archived results failed their checksum.");
  return data.toString("utf8");
}

export async function readResults(ref: DocumentReference, stored: StoredResults): Promise<TournamentArchive> {
  return parseArchive(await readResultsJson(ref, stored));
}

export async function deleteResults(ref: DocumentReference, revision: string) {
  const snap = await ref.collection("chunks").where("revision", "==", revision).get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
}

const file = (path: string) => getAdminStorage().bucket().file(path);
export const backupPath = (id: string, name: string) => `${BACKUP_PREFIX}/${id}/${name}.json.gz`;

export function encodeBackup(backup: TournamentArchiveBackup): { data: Buffer; checksum: string } {
  const data = gzipSync(Buffer.from(JSON.stringify(backup), "utf8"));
  return { data, checksum: sha256(data) };
}

/**
 * Create-only write. If the same bytes are already there (a resumed attempt)
 * this succeeds; different bytes are never overwritten.
 */
export async function writeBackup(path: string, data: Buffer, checksum = sha256(data)): Promise<StoredBackup> {
  const stored = { path, checksum, bytes: data.length };
  // The precondition below is the atomic guard; this check also covers stores that ignore it.
  const [exists] = await file(path).exists();
  if (exists) {
    await readBackupBytes(stored);
    return stored;
  }
  try {
    await file(path).save(data, {
      resumable: false,
      contentType: "application/gzip",
      metadata: { cacheControl: "private, no-store", metadata: { sha256: checksum } },
      preconditionOpts: { ifGenerationMatch: 0 },
    });
  } catch (err) {
    if ((err as { code?: number }).code !== 412) throw err;
  }
  await readBackupBytes(stored);
  return stored;
}

export async function readBackupBytes(stored: StoredBackup): Promise<Buffer> {
  let data: Buffer;
  try {
    [data] = await file(stored.path).download();
  } catch (err) {
    if ((err as { code?: number }).code === 404) throw new ArchiveIntegrityError("The archive backup file is missing.");
    throw err;
  }
  if (sha256(data) !== stored.checksum) throw new ArchiveIntegrityError("The archive backup failed its checksum.");
  return data;
}

export async function readBackup(stored: StoredBackup): Promise<TournamentArchiveBackup> {
  return JSON.parse(gunzipSync(await readBackupBytes(stored)).toString("utf8"));
}

export async function deleteBackup(path: string) {
  if (!path.startsWith(`${BACKUP_PREFIX}/`)) throw new Error("Refusing to delete outside the archive folder");
  await file(path).delete({ ignoreNotFound: true });
}

export async function deleteBackupFolder(id: string, keep?: string) {
  const [files] = await getAdminStorage().bucket().getFiles({ prefix: `${BACKUP_PREFIX}/${id}/` });
  await Promise.all(files.filter((f) => f.name !== keep).map((f) => f.delete({ ignoreNotFound: true })));
}
