/** Stable JSON used to detect unsaved settings edits. */
export function stableSettingsSnapshot(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * A form is dirty only after a saved baseline exists.
 * `extraDirty` covers separate fields such as an unsaved passcode.
 */
export function isSettingsFormDirty(
  savedSnapshot: string | null,
  currentSnapshot: string,
  extraDirty = false
): boolean {
  if (extraDirty) return true;
  if (savedSnapshot == null) return false;
  return savedSnapshot !== currentSnapshot;
}

export type TournamentListLoadResult<T> =
  | { ok: true; tournaments: T[] }
  | { ok: false; error: string };

/** Successful empty lists stay empty; failed loads become an error. */
export function interpretTournamentListLoad<T>(
  responseOk: boolean,
  data: { error?: unknown; tournaments?: unknown } | null | undefined,
  fallbackError = "Failed to load tournaments"
): TournamentListLoadResult<T> {
  if (!responseOk) {
    const message = typeof data?.error === "string" && data.error.trim() ? data.error : fallbackError;
    return { ok: false, error: message };
  }
  const tournaments = Array.isArray(data?.tournaments) ? (data.tournaments as T[]) : [];
  return { ok: true, tournaments };
}
