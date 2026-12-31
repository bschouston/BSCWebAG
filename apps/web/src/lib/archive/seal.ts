import { randomUUID } from "node:crypto";
import { FieldValue, type DocumentData, type Firestore } from "firebase-admin/firestore";
import { isPracticeTournament, PRACTICE_ARCHIVE_MESSAGE } from "@bsc/shared";
import { canSealTournament } from "@bsc/shared/tournament-guard";
import {
  ARCHIVE_COLLECTION,
  removePersonFromArchive,
  summarizeArchive,
  toPublicArchive,
  type ArchiveRemovalTarget,
  type ArchiveSummary,
  type TournamentArchive,
} from "@bsc/shared/archive";
import { isScoringSetupError } from "@bsc/shared";
import { clearRemovedMatches } from "@bsc/shared/server";
import { buildArchive, buildBackup, reviewArchive, type ArchiveOptions, type ArchiveReview } from "./build";
import { loadArchiveSource } from "./source";
import {
  archiveRef, backupPath, deleteBackup, deleteBackupFolder, deleteResults, encodeBackup,
  readBackup, readBackupBytes, readResults, readResultsJson, writeBackup, writeResults,
  type StoredBackup, type StoredResults,
} from "./storage";

export class ArchiveError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
    this.name = "ArchiveError";
  }
}

export type Actor = { uid: string; email?: string | null };
type Version = { results: StoredResults; backup: StoredBackup };
type Lease = { token: string; until: number; action: string };
export type CleanupState = { status: "pending" | "done" | "failed"; at?: string; players?: number; error?: string };

const LEASE_MS = 5 * 60_000;
const now = () => new Date().toISOString();
const lease = (action: string): Lease => ({ token: randomUUID(), until: Date.now() + LEASE_MS, action });
const busy = (d: DocumentData | undefined) => !!d?.lease && d.lease.until > Date.now();
const actorFields = (a: Actor) => ({ uid: a.uid, email: a.email ?? null });
const tRef = (db: Firestore, id: string) => db.collection("tournaments").doc(id);
const BUSY = "Another archiving step is running. Wait a moment and refresh.";

export function parseOptions(raw: unknown): ArchiveOptions {
  const o = (raw ?? {}) as Record<string, unknown>;
  const title = typeof o.title === "string" ? o.title.trim() : "";
  const notes = typeof o.notes === "string" ? o.notes.trim() : "";
  if (!title || title.length > 120) throw new ArchiveError("Enter a title of up to 120 characters.", 400);
  if (notes.length > 4000) throw new ArchiveError("Notes can be up to 4000 characters.", 400);
  const extraFieldIds = Array.isArray(o.extraFieldIds) ? o.extraFieldIds.filter((x): x is string => typeof x === "string") : [];
  return { title, notes, extraFieldIds };
}

export type SealStatus =
  | { state: "unavailable"; message: string }
  | { state: "review"; review: ArchiveReview }
  | { state: "frozen"; preview: TournamentArchive | null; checksum: string | null; frozenAt: string; busy: boolean; lastError: string | null; sealAttempted: boolean }
  | { state: "sealed"; cleanup: CleanupState };

export async function getSealStatus(db: Firestore, id: string): Promise<SealStatus> {
  const ref = archiveRef(db, id);
  const [t, a] = await Promise.all([tRef(db, id).get(), ref.get()]);
  if (!t.exists) throw new ArchiveError("Tournament not found", 404);
  const doc = a.data();
  if (doc?.state === "sealed") return { state: "sealed", cleanup: doc.cleanup ?? { status: "pending" } };
  if (doc?.state === "frozen") {
    const v = doc.version as Version | null;
    return {
      state: "frozen",
      preview: v ? await readResults(ref, v.results) : null,
      checksum: v?.results.checksum ?? null,
      frozenAt: doc.frozenAt,
      busy: busy(doc),
      lastError: doc.lastError ?? null,
      sealAttempted: doc.sealAttempted === true,
    };
  }
  if (isPracticeTournament(t.data())) return { state: "unavailable", message: PRACTICE_ARCHIVE_MESSAGE };
  if (!canSealTournament(t.data()!)) return { state: "unavailable", message: "Mark this tournament completed before sealing it." };
  try {
    return { state: "review", review: reviewArchive((await loadArchiveSource(db, id))!) };
  } catch (err) {
    if (isScoringSetupError(err)) return { state: "unavailable", message: err.message };
    throw err;
  }
}

/** Runs `fn` in a transaction only while this caller still holds the lease. */
async function withLease<T>(db: Firestore, id: string, held: Lease, fn: (tx: FirebaseFirestore.Transaction, doc: DocumentData) => Promise<T> | T) {
  return db.runTransaction(async (tx) => {
    const doc = (await tx.get(archiveRef(db, id))).data();
    if (!doc || doc.lease?.token !== held.token) throw new ArchiveError(BUSY);
    return fn(tx, doc);
  });
}

async function acquire(db: Firestore, id: string, state: "frozen" | "sealed", action: string, extra: DocumentData = {}) {
  const held = lease(action);
  const ref = archiveRef(db, id);
  const doc = await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    if (d?.state !== state) throw new ArchiveError(state === "frozen" ? (d ? "This tournament is already sealed." : "Freeze the tournament first.") : "This tournament isn't sealed.");
    if (busy(d)) throw new ArchiveError(BUSY);
    tx.update(ref, { lease: held, ...extra });
    return d;
  });
  return { held, doc };
}

async function release(db: Firestore, id: string, held: Lease, err?: unknown) {
  await withLease(db, id, held, (tx) => {
    tx.update(archiveRef(db, id), { lease: null, ...(err ? { lastError: err instanceof Error ? err.message : "Failed" } : {}) });
  }).catch(() => undefined);
}

async function clearAttempt(db: Firestore, id: string, held: Lease) {
  const ref = archiveRef(db, id);
  await deleteBackupFolder(id);
  const chunks = await ref.collection("chunks").get();
  await Promise.all(chunks.docs.map((d) => d.ref.delete()));
  await withLease(db, id, held, (tx) => {
    tx.delete(ref);
    tx.update(tRef(db, id), { archiveFreeze: FieldValue.delete() });
  });
}

export async function freezeArchive(db: Firestore, id: string, opts: ArchiveOptions, actor: Actor) {
  const ref = archiveRef(db, id);
  const held = lease("freeze");
  const attemptId = randomUUID();
  const frozenAt = now();
  await db.runTransaction(async (tx) => {
    const [t, a] = await Promise.all([tx.get(tRef(db, id)), tx.get(ref)]);
    if (!t.exists) throw new ArchiveError("Tournament not found", 404);
    if (a.exists) throw new ArchiveError("Archiving has already started for this tournament.");
    if (isPracticeTournament(t.data())) throw new ArchiveError(PRACTICE_ARCHIVE_MESSAGE);
    if (!canSealTournament(t.data()!)) throw new ArchiveError("Mark this tournament completed before sealing it.");
    tx.update(t.ref, { archiveFreeze: { attemptId, frozenAt } });
    tx.create(ref, { state: "frozen", attemptId, frozenAt, frozenBy: actorFields(actor), lease: held, version: null, isPublic: false });
  });
  try {
    const src = (await loadArchiveSource(db, id))!;
    const results = buildArchive(src, opts, new Date(frozenAt));
    const { data, checksum } = encodeBackup(buildBackup(src, results));
    const backup = await writeBackup(backupPath(id, `${attemptId}-preview`), data, checksum);
    const version: Version = { results: await writeResults(ref, attemptId, results), backup };
    await withLease(db, id, held, (tx) => tx.update(ref, { version, lease: null }));
    return { checksum: version.results.checksum };
  } catch (err) {
    await clearAttempt(db, id, held).catch(() => release(db, id, held, err));
    throw err;
  }
}

export async function cancelArchive(db: Firestore, id: string) {
  const { held } = await acquire(db, id, "frozen", "cancel");
  try {
    await clearAttempt(db, id, held);
  } catch (err) {
    await release(db, id, held, err);
    throw err;
  }
}

export async function sealArchive(db: Firestore, id: string, input: { confirmTitle?: unknown; checksum?: unknown }, actor: Actor) {
  const ref = archiveRef(db, id);
  const existing = (await ref.get()).data();
  if (existing?.state === "sealed") return { cleanup: existing.cleanup as CleanupState };
  const { held, doc } = await acquire(db, id, "frozen", "seal");
  let results: TournamentArchive;
  try {
    const draft = doc.version as Version | null;
    if (!draft) throw new ArchiveError("The preview wasn't finished. Cancel and start again.");
    if (input.checksum !== draft.results.checksum) throw new ArchiveError("The preview has changed. Refresh and review it again.");
    results = await readResults(ref, draft.results);
    if (typeof input.confirmTitle !== "string" || input.confirmTitle.trim() !== results.title) {
      throw new ArchiveError("The name you typed doesn't match the tournament title.", 400);
    }
    await withLease(db, id, held, (tx) => tx.update(ref, { sealAttempted: true, lastError: null }));

    const bytes = await readBackupBytes(draft.backup);
    const backup = await writeBackup(backupPath(id, `${doc.attemptId}`), bytes, draft.backup.checksum);
    const saved = await readBackup(backup);
    if (JSON.stringify(saved.results) !== JSON.stringify(results)) throw new ArchiveError("The backup doesn't match the preview.", 500);
    await readResultsJson(ref, draft.results);

    const sealedAt = now();
    await withLease(db, id, held, (tx) => {
      tx.set(ref, {
        ...summarizeArchive(results, sealedAt),
        state: "sealed",
        sealedBy: actorFields(actor),
        version: { results: draft.results, backup },
        cleanup: { status: "pending" },
        stale: [{ backupPath: draft.backup.path }],
        lease: null,
      });
      tx.update(tRef(db, id), {
        status: "ARCHIVED",
        publicLiveEnabled: false,
        archiveSealedAt: sealedAt,
        archivedTitle: results.title,
        archiveFreeze: FieldValue.delete(),
      });
    });
  } catch (err) {
    await release(db, id, held, err instanceof ArchiveError && err.status < 500 ? undefined : err);
    throw err;
  }
  return { cleanup: await runCleanup(db, id) };
}

/** Removes superseded files left behind after a version switch. */
async function purgeStale(db: Firestore, id: string) {
  const ref = archiveRef(db, id);
  const doc = (await ref.get()).data();
  const stale = (doc?.stale ?? []) as { backupPath?: string; revision?: string }[];
  for (const s of stale) {
    if (s.backupPath && s.backupPath !== doc!.version.backup.path) await deleteBackup(s.backupPath);
    if (s.revision && s.revision !== doc!.version.results.revision) await deleteResults(ref, s.revision);
  }
  if (stale.length) await ref.update({ stale: FieldValue.arrayRemove(...stale) });
}

const PHOTO_FIELDS = ["photoUrl", "portraitUrl", "playerPhotoUrl", "avatarUrl", "imageUrl"];
const PRIVATE_FIELDS = ["email", "dateOfBirth", "phone", "dob"];

/** Tidies the tournament's own player copies. Event registrations are never touched. */
export async function runCleanup(db: Firestore, id: string): Promise<CleanupState> {
  const ref = archiveRef(db, id);
  const doc = (await ref.get()).data();
  if (doc?.state !== "sealed") throw new ArchiveError("This tournament isn't sealed.");
  let cleanup: CleanupState;
  try {
    await purgeStale(db, id);
    await clearRemovedMatches(db, id);
    const t = tRef(db, id);
    const [players, priv] = await Promise.all([t.collection("players").get(), t.collection("playersPrivate").get()]);
    const privById = new Map(priv.docs.map((d) => [d.id, d.data()]));
    let count = 0;
    for (let i = 0; i < players.docs.length; i += 200) {
    // Each batch saves the private copy and clears the original together.
    const batch = db.batch();
    let ops = 0;
    for (const p of players.docs.slice(i, i + 200)) {
      const data = p.data();
      const drop: DocumentData = {};
      const move: DocumentData = {};
      for (const f of PHOTO_FIELDS) if (f in data) drop[f] = FieldValue.delete();
      for (const f of PRIVATE_FIELDS) {
        if (!(f in data)) continue;
        drop[f] = FieldValue.delete();
        if (data[f] != null && data[f] !== "" && !privById.get(p.id)?.[f]) move[f] = data[f];
      }
      if (!Object.keys(drop).length) continue;
      count++;
      ops++;
      if (Object.keys(move).length) batch.set(t.collection("playersPrivate").doc(p.id), move, { merge: true });
      batch.update(p.ref, drop);
    }
    if (ops) await batch.commit();
    }
    cleanup = { status: "done", at: now(), players: count + (doc.cleanup?.players ?? 0) };
  } catch (err) {
    console.error("Archive cleanup failed", err);
    cleanup = { status: "failed", at: now(), error: "Cleanup didn't finish. Try again." };
  }
  await ref.update({ cleanup });
  return cleanup;
}

function summaryOf(d: DocumentData): ArchiveSummary {
  const { tournamentId, formatVersion, title, sport, startDate, endDate, timeZone, championName, teamCount, matchCount, playerCount, hasFantasy, sealedAt, isPublic } = d;
  return { tournamentId, formatVersion, title, sport, startDate, endDate, timeZone, championName, teamCount, matchCount, playerCount, hasFantasy, sealedAt, isPublic: isPublic === true };
}

async function sealedDoc(db: Firestore, id: string) {
  const ref = archiveRef(db, id);
  const d = (await ref.get()).data();
  return d?.state === "sealed" ? { ref, d, version: d.version as Version } : null;
}

export async function getAdminArchive(db: Firestore, id: string, includeLog: boolean) {
  const s = await sealedDoc(db, id);
  if (!s) throw new ArchiveError("Archive not found", 404);
  const log = includeLog
    ? (await s.ref.collection("log").orderBy("at", "desc").limit(50).get()).docs.map((l) => ({ id: l.id, ...l.data() }))
    : [];
  return {
    summary: summaryOf(s.d),
    results: await readResults(s.ref, s.version.results),
    checksum: s.version.results.checksum,
    backupBytes: s.version.backup.bytes,
    cleanup: (s.d.cleanup ?? { status: "pending" }) as CleanupState,
    pendingPurge: (s.d.stale ?? []).length > 0,
    log,
  };
}

export async function getArchiveFiles(db: Firestore, id: string) {
  const s = await sealedDoc(db, id);
  if (!s) throw new ArchiveError("Archive not found", 404);
  return {
    title: String(s.d.title),
    backupChecksum: s.version.backup.checksum,
    json: () => readResultsJson(s.ref, s.version.results),
    backup: () => readBackupBytes(s.version.backup),
  };
}

export async function getPublicArchive(db: Firestore, id: string): Promise<TournamentArchive | null> {
  const s = await sealedDoc(db, id);
  if (!s || s.d.isPublic !== true) return null;
  return toPublicArchive(await readResults(s.ref, s.version.results));
}

export async function listPublicArchives(db: Firestore): Promise<ArchiveSummary[]> {
  const snap = await db.collection(ARCHIVE_COLLECTION).where("isPublic", "==", true).get();
  return snap.docs
    .map((d) => d.data())
    .filter((d) => d.state === "sealed")
    .map(summaryOf)
    .sort((a, b) => (b.startDate ?? b.sealedAt).localeCompare(a.startDate ?? a.sealedAt));
}

export async function hasPublicArchives(db: Firestore): Promise<boolean> {
  const snap = await db.collection(ARCHIVE_COLLECTION).where("isPublic", "==", true).limit(1).get();
  return !snap.empty;
}

export async function setArchivePublic(db: Firestore, id: string, isPublic: boolean, actor: Actor) {
  const ref = archiveRef(db, id);
  await db.runTransaction(async (tx) => {
    const d = (await tx.get(ref)).data();
    if (d?.state !== "sealed") throw new ArchiveError("This tournament isn't sealed.");
    tx.update(ref, { isPublic });
    tx.create(ref.collection("log").doc(), { action: isPublic ? "published" : "unpublished", at: now(), by: actorFields(actor) });
  });
}

export async function removePerson(db: Firestore, id: string, target: ArchiveRemovalTarget, actor: Actor) {
  const ref = archiveRef(db, id);
  const { held, doc } = await acquire(db, id, "sealed", "remove");
  const revision = randomUUID();
  const path = backupPath(id, revision);
  let switched = false;
  try {
    const old = doc.version as Version;
    const [current, backup] = await Promise.all([readResults(ref, old.results), readBackup(old.backup)]);
    const person = target.kind === "player"
      ? current.players.find((p) => p.id === target.id) ?? current.leaderboard.rows.find((r) => r.playerId === target.id)
      : current.fantasy.find((f) => f.id === target.id);
    if (!person) throw new ArchiveError("Person not found in this archive.", 404);
    if ("removed" in person && person.removed) throw new ArchiveError("This person was already removed.");
    const results = removePersonFromArchive(current, target);
    const { data, checksum } = encodeBackup({ ...backup, results });
    const version: Version = { results: await writeResults(ref, revision, results), backup: await writeBackup(path, data, checksum) };
    await withLease(db, id, held, (tx) => {
      tx.update(ref, { version, lease: null, stale: FieldValue.arrayUnion({ backupPath: old.backup.path, revision: old.results.revision }) });
      tx.create(ref.collection("log").doc(), { action: "removed", kind: target.kind, targetId: target.id, at: now(), by: actorFields(actor) });
    });
    switched = true;
  } catch (err) {
    if (!switched) {
      const live = (await ref.get()).data()?.version as Version | undefined;
      if (live && live.results.revision !== revision) {
        await Promise.allSettled([deleteBackup(path), deleteResults(ref, revision)]);
      }
    }
    await release(db, id, held);
    throw err;
  }
  return purgeOldVersions(db, id);
}

export async function purgeOldVersions(db: Firestore, id: string) {
  try {
    await purgeStale(db, id);
    return { purged: true };
  } catch (err) {
    console.error("Archive purge failed", err);
    return { purged: false };
  }
}
