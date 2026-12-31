import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DocumentData, Firestore } from "firebase-admin/firestore";
import { loadScoringContext, trackerConfigRef } from "./trackers";

/**
 * 4-digit tracker passcode hashing. The passcode is never stored in plain
 * text; only a salted scrypt hash lives in a private doc that clients cannot
 * read, and verification happens exclusively server-side.
 */

export function isValidPasscodeFormat(passcode: unknown): passcode is string {
  return typeof passcode === "string" && /^\d{4}$/.test(passcode);
}

export function hashPasscode(passcode: string): { hash: string; salt: string } {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(passcode, salt, 64).toString("hex");
  return { hash, salt };
}

export function verifyPasscodeHash(passcode: string, hash: string, salt: string): boolean {
  const candidate = scryptSync(passcode, salt, 64);
  const stored = Buffer.from(hash, "hex");
  if (candidate.length !== stored.length) return false;
  return timingSafeEqual(candidate, stored);
}

export const tournamentPasscodeRef = (db: Firestore, tournamentId: string) =>
  db.collection("tournaments").doc(tournamentId).collection("private").doc("security");

const sportPasscodeRef = (db: Firestore, sport: string) =>
  trackerConfigRef(db, sport).collection("private").doc("security");

const MAX_FAILED_ATTEMPTS = 5;
const ATTEMPT_LOCKOUT_MS = 15 * 60 * 1000;

export type PasscodeCheck =
  | { ok: true }
  | { ok: false; status: number; error: string };

type SecurityDoc = {
  hash?: string;
  salt?: string;
  failedAttempts?: number;
  lockUntil?: number | null;
};

function tournamentWritable(data: DocumentData | undefined): boolean {
  return !!data && data.status !== "ARCHIVED" && !data.archiveFreeze && !data.archiveSealedAt;
}

/**
 * Existing tournaments inherited the sport passcode. Copy that hash onto the
 * tournament the first time it is needed, unless the tournament is archived
 * or frozen. New tournaments start with no passcode.
 */
export async function ensureTournamentPasscode(db: Firestore, tournamentId: string): Promise<SecurityDoc | undefined> {
  const tournamentRef = db.collection("tournaments").doc(tournamentId);
  const securityRef = tournamentPasscodeRef(db, tournamentId);
  const [tournamentSnap, securitySnap] = await Promise.all([tournamentRef.get(), securityRef.get()]);
  if (!tournamentSnap.exists) return undefined;
  const current = securitySnap.data() as SecurityDoc | undefined;
  if (current?.hash && current?.salt) return current;
  // New tournaments start blank. Only older events inherit the sport passcode.
  if (tournamentSnap.data()?.ownPasscode === true) return current;
  if (!tournamentWritable(tournamentSnap.data())) return current;

  let sport: string;
  try {
    sport = (await loadScoringContext(db, tournamentId)).sport;
  } catch {
    return current;
  }

  await db.runTransaction(async (tx) => {
    const [freshTournament, freshSecurity, sportSecurity] = await Promise.all([
      tx.get(tournamentRef),
      tx.get(securityRef),
      tx.get(sportPasscodeRef(db, sport)),
    ]);
    if (!freshTournament.exists || freshTournament.data()?.ownPasscode === true || !tournamentWritable(freshTournament.data())) return;
    const existing = freshSecurity.data() as SecurityDoc | undefined;
    if (existing?.hash && existing?.salt) return;
    const source = sportSecurity.data() as SecurityDoc | undefined;
    if (!source?.hash || !source?.salt) return;
    tx.set(securityRef, {
      hash: source.hash,
      salt: source.salt,
      failedAttempts: 0,
      lockUntil: null,
      copiedFromSport: sport,
      copiedAt: new Date().toISOString(),
    });
  });

  return (await securityRef.get()).data() as SecurityDoc | undefined;
}

export async function tournamentHasPasscode(db: Firestore, tournamentId: string): Promise<boolean> {
  const data = await ensureTournamentPasscode(db, tournamentId);
  return !!(data?.hash && data?.salt);
}

export async function setTournamentPasscode(
  db: Firestore,
  tournamentId: string,
  passcode: string,
  updatedBy: string
): Promise<void> {
  const { hash, salt } = hashPasscode(passcode);
  await tournamentPasscodeRef(db, tournamentId).set({
    hash,
    salt,
    failedAttempts: 0,
    lockUntil: null,
    updatedAt: new Date().toISOString(),
    updatedBy,
  });
}

export async function checkTournamentPasscode(
  db: Firestore,
  tournamentId: string,
  passcode: string
): Promise<PasscodeCheck> {
  const ref = tournamentPasscodeRef(db, tournamentId);
  const data = await ensureTournamentPasscode(db, tournamentId);

  if (!data?.hash || !data?.salt) {
    return {
      ok: false,
      status: 409,
      error: "No passcode configured. Set one on this tournament first.",
    };
  }

  const now = Date.now();
  if (data.lockUntil && data.lockUntil > now) {
    const mins = Math.ceil((data.lockUntil - now) / 60000);
    return { ok: false, status: 429, error: `Too many attempts. Try again in ${mins} min.` };
  }

  if (!verifyPasscodeHash(passcode, data.hash, data.salt)) {
    const failed = (data.failedAttempts ?? 0) + 1;
    await ref.set(
      failed >= MAX_FAILED_ATTEMPTS
        ? { failedAttempts: 0, lockUntil: now + ATTEMPT_LOCKOUT_MS }
        : { failedAttempts: failed },
      { merge: true }
    );
    return { ok: false, status: 403, error: "Incorrect passcode" };
  }

  if (data.failedAttempts || data.lockUntil) {
    await ref.set({ failedAttempts: 0, lockUntil: null }, { merge: true });
  }
  return { ok: true };
}
