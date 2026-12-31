/**
 * Edits to a finished period or match need a passcode-issued `editUnlock` on
 * the match doc, written only by the unlock API.
 */
export type EditUnlock = {
  scope: "set" | "match";
  setNumber: number | null;
  /** Epoch ms. */
  expiresAt: number;
  unlockedBy: string;
};

export function getActiveUnlock(match: { editUnlock?: EditUnlock | null }): EditUnlock | null {
  const u = match.editUnlock;
  if (!u || typeof u.expiresAt !== "number" || u.expiresAt <= Date.now()) return null;
  return u;
}

/** Whether an active unlock authorizes edits to the given set. */
export function unlockCoversSet(unlock: EditUnlock | null, setNumber: number): boolean {
  if (!unlock) return false;
  if (unlock.scope === "match") return true;
  return unlock.setNumber === setNumber;
}
