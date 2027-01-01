import { FieldValue, Timestamp, type DocumentData, type DocumentReference, type Firestore } from "firebase-admin/firestore";
import type { ScoringEngine } from "../engines/types";
import { collectTeamIdsFromPlayoffBracket, isMatchReplaceableBySchedule, isSavedPlayoffBracket } from "../tournament-delete";
import { assertSnapshotWritable, assertTournamentWritable } from "../tournament-guard";
import { normalizeTrackerEmail, type TrackerAuditAction } from "../tracker-access";
import type { RecoveryEntry, RecoveryKind } from "../match-recovery";
import { inBatches, isActiveLock, lockRef, mapChunks, rebuildTournamentAggregates } from "./scoring";
import { loadScoringContext, scoringContextFor } from "./trackers";

/** Server-only copies of removed matches. Firestore rules grant clients no access. */
const COLLECTION = "matchRecovery";
const PLAYS_PER_CHUNK = 300;
const RESTORE_CLAIM_MS = 5 * 60_000;
const PLAYOFF_FIELDS = ["playoffBracket", "lastPlayoffGenerateAt", "lastPlayoffGenerationId", "championTeamId", "championCrownedAt", "championBracketMatchId"];

export type RecoveryActor = { uid: string; email?: string | null };

export class RecoveryError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
    this.name = "RecoveryError";
  }
}

type Saved = { id: string; data: DocumentData; plays: { id: string; data: DocumentData }[] };

const isReset = (kind: RecoveryKind) => kind === "reset" || kind === "reset_all";
const cleared = () => ({ status: "UPCOMING", playSeq: 0, startedAt: null, completedAt: null, winnerTeamId: null, lastPlayAt: null, editUnlock: null, setRules: FieldValue.delete(), absentAIds: FieldValue.delete(), absentBIds: FieldValue.delete() });
const resultKeys = (engine: ScoringEngine) => [...Object.keys(cleared()).filter((k) => k !== "setRules"), "setRules", ...Object.keys(engine.emptyMatch())];

async function actorName(db: Firestore, actor: RecoveryActor): Promise<string> {
  const u = (await db.collection("users").doc(actor.uid).get()).data() ?? {};
  const name = [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.displayName;
  return String(name || actor.email || u.email || "Admin");
}

async function audit(db: Firestore, actor: RecoveryActor, name: string, action: TrackerAuditAction, t: { id: string; name: unknown }, matchIds: string[], label: string, recoveryId: string | null) {
  try {
    await db.collection("trackerAuditLogs").add({
      userId: actor.uid,
      userEmail: actor.email ? normalizeTrackerEmail(actor.email) : null,
      userDisplayName: name,
      action,
      tournamentId: t.id,
      tournamentName: String(t.name ?? ""),
      matchId: matchIds.length === 1 ? matchIds[0] : null,
      teamKey: null,
      statLabel: label,
      details: { matchIds, recoveryId },
      createdAt: Timestamp.now(),
    });
  } catch (err) {
    console.error("Failed to write tracker audit log", err);
  }
}

function summarize(kind: RecoveryKind, labels: string[]): string {
  const n = `${labels.length} ${labels.length === 1 ? "match" : "matches"}`;
  if (kind === "reset") return `Reset ${labels[0]}`;
  if (kind === "delete") return `Deleted ${labels[0]}`;
  if (kind === "reset_all") return `Reset ${n}`;
  if (kind === "delete_all") return `Deleted ${n}`;
  return `Deleted playoffs (${n})`;
}

async function loadMatches(ref: DocumentReference, ids: string[]): Promise<Saved[]> {
  return mapChunks(ids, async (id) => {
    const m = ref.collection("matches").doc(id);
    const [snap, plays] = await Promise.all([m.get(), m.collection("plays").get()]);
    if (!snap.exists) throw new Error("Match not found");
    return { id, data: snap.data()!, plays: plays.docs.map((p) => ({ id: p.id, data: p.data() })) };
  });
}

async function saveCopy(db: Firestore, ref: DocumentReference, kind: RecoveryKind, saved: Saved[], extra: DocumentData) {
  const entry = ref.collection(COLLECTION).doc();
  const chunks: { id: string; matchId: string; plays: Saved["plays"] }[] = [];
  for (const m of saved) {
    for (let i = 0; i < m.plays.length; i += PLAYS_PER_CHUNK) {
      chunks.push({ id: `${m.id}_${i / PLAYS_PER_CHUNK}`, matchId: m.id, plays: m.plays.slice(i, i + PLAYS_PER_CHUNK) });
    }
  }
  try {
    await inBatches(db, chunks, (b, c) => b.set(entry.collection("chunks").doc(c.id), { matchId: c.matchId, plays: c.plays }), 10);
    // Written last, so a listed entry is always complete.
    await entry.set({
      kind,
      ...extra,
      matches: saved.map((m) => ({ id: m.id, data: m.data, playCount: m.plays.length })),
      playCount: saved.reduce((n, m) => n + m.plays.length, 0),
      removedAt: Timestamp.now(),
    });
  } catch (err) {
    console.error("Saving recovery copy failed", err);
    await db.recursiveDelete(entry).catch(() => {});
    throw new RecoveryError("Couldn't save a backup copy, so nothing was removed. Try again.", 500);
  }
  return entry.id;
}

async function wipe(db: Firestore, ref: DocumentReference, saved: Saved[], engine: ScoringEngine | null) {
  const refs: DocumentReference[] = [];
  for (const m of saved) {
    const mRef = ref.collection("matches").doc(m.id);
    refs.push(...m.plays.map((p) => mRef.collection("plays").doc(p.id)), lockRef(ref, m.id, "A"), lockRef(ref, m.id, "B"));
    if (!engine) refs.push(mRef);
  }
  await inBatches(db, refs, (b, r) => b.delete(r));
  if (engine) await inBatches(db, saved, (b, m) => b.update(ref.collection("matches").doc(m.id), { ...cleared(), ...engine.emptyMatch() }));
}

/** Copies matches aside, removes or resets them, then rebuilds stats. */
export async function removeMatches(db: Firestore, tournamentId: string, kind: RecoveryKind, matchIds: string[], actor: RecoveryActor) {
  const ref = db.collection("tournaments").doc(tournamentId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Tournament not found");
  assertSnapshotWritable(snap, "rebuild");
  const tournament = snap.data()!;
  const { engine } = await scoringContextFor(db, tournamentId, tournament);
  const [saved, teams, name] = await Promise.all([loadMatches(ref, matchIds), ref.collection("teams").get(), actorName(db, actor)]);

  const names = Object.fromEntries(teams.docs.map((d) => [d.id, String(d.data().name ?? d.id)]));
  const team = (id: unknown) => (typeof id === "string" && id ? names[id] ?? id : "TBD");
  const labels = saved.map(({ data: d }) =>
    `${team(d.teamAId)} vs ${team(d.teamBId)}${d.status === "COMPLETED" ? ` (${d.scoreA ?? 0}–${d.scoreB ?? 0})` : ""}`
  );
  const summary = summarize(kind, labels);
  const tournamentFields: DocumentData = {};
  if (kind === "playoffs") {
    for (const f of [...PLAYOFF_FIELDS, "playoffConfig"]) if (tournament[f] !== undefined) tournamentFields[f] = tournament[f];
  }

  const used = new Set<string>(saved.flatMap((m) => [m.data.teamAId, m.data.teamBId]).filter(Boolean));
  if (kind === "playoffs") for (const id of collectTeamIdsFromPlayoffBracket(tournament.playoffBracket)) used.add(id);
  const skip = (kind === "delete" && saved.every((m) => m.data.phase === "PLAYOFF")) || (!saved.length && !Object.keys(tournamentFields).some((f) => f !== "playoffConfig"));

  const recoveryId = skip
    ? null
    : await saveCopy(db, ref, kind, saved, {
        summary,
        labels,
        teamIds: [...used],
        teamNames: Object.fromEntries([...used].map((id) => [id, team(id)])),
        tournamentFields,
        removedByUid: actor.uid,
        removedBy: name,
      });

  await wipe(db, ref, saved, isReset(kind) ? engine : null);
  if (kind === "playoffs") {
    await ref.update({ ...Object.fromEntries(PLAYOFF_FIELDS.map((f) => [f, FieldValue.delete()])), updatedAt: Timestamp.now() });
  }
  if (recoveryId) await audit(db, actor, name, isReset(kind) ? "match_reset" : "match_delete", { id: tournamentId, name: tournament.name }, matchIds, summary, recoveryId);
  if (saved.length) await rebuildTournamentAggregates(db, tournamentId);
  return { count: saved.length, playsDeleted: saved.reduce((n, m) => n + m.plays.length, 0), recoveryId };
}

/** For unplayed matches replaced by schedule generation. Keeps no copy. */
export async function deleteUnplayedMatches(db: Firestore, tournamentId: string, matchIds: string[]) {
  if (!matchIds.length) return;
  await assertTournamentWritable(db, tournamentId, "rebuild");
  const ref = db.collection("tournaments").doc(tournamentId);
  await wipe(db, ref, await loadMatches(ref, matchIds), null);
}

export async function listRemovedMatches(db: Firestore, tournamentId: string): Promise<RecoveryEntry[]> {
  const snap = await db.collection("tournaments").doc(tournamentId).collection(COLLECTION).orderBy("removedAt", "desc").get();
  return snap.docs.map((d) => {
    const e = d.data();
    return { id: d.id, kind: e.kind, summary: e.summary, matches: e.labels ?? [], playCount: e.playCount ?? 0, removedBy: e.removedBy, removedAt: e.removedAt.toDate().toISOString() };
  });
}

export async function countRemovedMatches(db: Firestore, tournamentId: string): Promise<number> {
  return (await db.collection("tournaments").doc(tournamentId).collection(COLLECTION).count().get()).data().count;
}

export async function clearRemovedMatches(db: Firestore, tournamentId: string) {
  await db.recursiveDelete(db.collection("tournaments").doc(tournamentId).collection(COLLECTION));
}

async function restoreBlock(ref: DocumentReference, tournament: DocumentData, entry: DocumentData): Promise<string | null> {
  const [teams, matches, locks] = await Promise.all(["teams", "matches", "locks"].map((c) => ref.collection(c).get()));
  const current = new Map(matches.docs.map((d) => [d.id, d.data()]));
  if (isSavedPlayoffBracket(tournament.playoffBracket) || matches.docs.some((d) => d.data().phase === "PLAYOFF")) {
    return entry.kind === "playoffs" ? "Other playoffs are active now. Delete them before restoring these." : "Playoffs are active. Delete playoffs before restoring pool matches.";
  }
  const teamIds = new Set(teams.docs.map((d) => d.id));
  const missing = (entry.teamIds as string[]).filter((id) => !teamIds.has(id));
  if (missing.length) return `${missing.map((id) => entry.teamNames?.[id] ?? id).join(", ")} no longer ${missing.length === 1 ? "exists" : "exist"}.`;

  const saved = entry.matches as { id: string; data: DocumentData }[];
  for (const [i, m] of saved.entries()) {
    const label = entry.labels?.[i] ?? m.id;
    const now = current.get(m.id);
    if (!isReset(entry.kind)) {
      if (now) return `${label} already exists.`;
      continue;
    }
    if (!now) return `${label} has since been deleted from the schedule.`;
    if (now.teamAId !== m.data.teamAId || now.teamBId !== m.data.teamBId) return `The teams in ${label} have changed.`;
    const plays = await ref.collection("matches").doc(m.id).collection("plays").limit(1).get();
    if (!isMatchReplaceableBySchedule(now, { playCount: plays.size })) return `${label} has been played again.`;
    if (locks.docs.some((l) => (l.id === `${m.id}_A` || l.id === `${m.id}_B`) && isActiveLock(l.data()))) {
      return `A tablet is tracking ${label}. Release its lock first.`;
    }
  }
  return null;
}

export async function restoreRemovedMatches(db: Firestore, tournamentId: string, entryId: string, actor: RecoveryActor) {
  const ref = db.collection("tournaments").doc(tournamentId);
  const entryRef = ref.collection(COLLECTION).doc(entryId);
  const { engine } = await loadScoringContext(db, tournamentId, "rebuild");

  const { entry, tournament } = await db.runTransaction(async (t) => {
    const [tSnap, eSnap] = await Promise.all([t.get(ref), t.get(entryRef)]);
    assertSnapshotWritable(tSnap, "rebuild");
    const e = eSnap.data();
    if (!e) throw new RecoveryError("This entry was already restored or no longer exists.", 404);
    if (e.restoringUntil > Date.now()) throw new RecoveryError("This entry is already being restored.");
    t.update(entryRef, { restoringUntil: Date.now() + RESTORE_CLAIM_MS });
    return { entry: e, tournament: tSnap.data()! };
  });

  const saved = entry.matches as { id: string; data: DocumentData; playCount: number }[];
  let plays: { ref: DocumentReference; data: DocumentData }[];
  try {
    const block = await restoreBlock(ref, tournament, entry);
    if (block) throw new RecoveryError(block);
    const chunks = (await entryRef.collection("chunks").get()).docs.map((d) => d.data());
    plays = chunks.flatMap((c) =>
      (c.plays as Saved["plays"]).map((p) => ({ ref: ref.collection("matches").doc(c.matchId).collection("plays").doc(p.id), data: p.data }))
    );
    if (plays.length !== entry.playCount) throw new RecoveryError("This backup copy is incomplete, so it can't be restored.");
  } catch (err) {
    await entryRef.update({ restoringUntil: FieldValue.delete() });
    throw err;
  }

  try {
    await inBatches(db, plays, (b, p) => b.set(p.ref, p.data));
    await inBatches(db, saved, (b, m) => {
      const mRef = ref.collection("matches").doc(m.id);
      if (!isReset(entry.kind)) return void b.set(mRef, { ...m.data, editUnlock: null });
      // Keep any later schedule edits; only results come back.
      const results = Object.fromEntries(resultKeys(engine).map((k) => [k, m.data[k] === undefined ? FieldValue.delete() : m.data[k]]));
      b.update(mRef, { ...results, editUnlock: null });
    });
    if (entry.kind === "playoffs") await ref.update({ ...entry.tournamentFields, updatedAt: Timestamp.now() });
  } catch (err) {
    await entryRef.update({ restoringUntil: FieldValue.delete() }).catch(() => {});
    throw err;
  }
  await clearEntry(db, entryRef);
  await audit(db, actor, await actorName(db, actor), "match_restore", { id: tournamentId, name: tournament.name }, saved.map((m) => m.id), `Restored: ${entry.summary}`, entryId);
  await rebuildTournamentAggregates(db, tournamentId);
  return { count: saved.length };
}

async function clearEntry(db: Firestore, entryRef: DocumentReference) {
  await entryRef.delete();
  await db.recursiveDelete(entryRef.collection("chunks"));
}
