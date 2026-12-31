import { findRegisteredTrackerBySport, loadTrackerConfig, trackerConfigRef } from "@bsc/shared/server";
import { getAdminDb } from "./firebase/admin";
import { verifyPasscodeHash } from "./passcode";

export function configRef(sport: string) {
  return trackerConfigRef(getAdminDb(), sport);
}

/** Private security doc (passcode hash); denied to clients in firestore.rules. */
export function securityRef(sport: string) {
  return configRef(sport).collection("private").doc("security");
}

export async function isKnownSport(sport: string): Promise<boolean> {
  return !!(await findRegisteredTrackerBySport(getAdminDb(), sport));
}

export function loadSettings(sport: string) {
  return loadTrackerConfig(getAdminDb(), sport, { persist: true });
}

export async function getTrackerConfig(sport: string) {
  return (await loadSettings(sport)).config;
}

const MAX_FAILED_ATTEMPTS = 5;
const ATTEMPT_LOCKOUT_MS = 15 * 60 * 1000;

export type PasscodeCheck =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * Verify the sport passcode against the stored hash, with a small lockout
 * after repeated failures. All verification is server-side; clients only ever
 * send the candidate passcode over an authenticated API call.
 */
export async function checkPasscode(sport: string, passcode: string): Promise<PasscodeCheck> {
  const ref = securityRef(sport);
  const snap = await ref.get();
  const data = snap.data() as
    | { hash?: string; salt?: string; failedAttempts?: number; lockUntil?: number }
    | undefined;

  if (!data?.hash || !data?.salt) {
    return {
      ok: false,
      status: 409,
      error: "No passcode configured. Set one in tracker settings first.",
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
