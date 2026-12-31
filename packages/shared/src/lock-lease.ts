/** Full tracker lock lease, renewed by heartbeat and capture writes. */
export const LOCK_TTL_MS = 5 * 60 * 1000;
/** After hide/sleep/refresh, another tablet may take the lock once this passes. */
export const LOCK_HIDE_GRACE_MS = 30 * 1000;
export const LOCK_HEARTBEAT_MS = 60 * 1000;
export const LOCK_RECONNECT_MS = 4 * 1000;

export type LockFailureKind = "network" | "lost" | "auth" | "other";

/** Classify a lock API result so a network blip is not treated as a stolen lock. */
export function classifyLockFailure(
  status: number | null,
  error?: string | null
): LockFailureKind {
  if (status == null) return "network";
  if (status === 401) return "auth";
  if (status === 409 || status === 423) return "lost";
  if (status >= 500 || status === 408 || status === 429) return "network";
  if (status === 403) return "lost";
  if (isLockLostMessage(error)) return "lost";
  return "other";
}

export function isLockLostMessage(error?: string | null): boolean {
  return /lock already held|not lock owner|lock was released|lock not found|no longer hold the lock/i.test(
    String(error ?? "")
  );
}
