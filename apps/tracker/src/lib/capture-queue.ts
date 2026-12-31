export const CAPTURE_QUEUE_TTL_MS = 60 * 60 * 1000;
export const CAPTURE_SEND_TIMEOUT_MS = 8_000;
export const CAPTURE_MAX_ATTEMPTS = 5;

export type CaptureQueueKind = "play" | "score" | "delete";

export type CaptureQueueItem = {
  actionId: string;
  kind: CaptureQueueKind;
  path: string;
  body: Record<string, unknown>;
  createdAt: number;
  attempts: number;
};

export function captureQueueStorageKey(
  tournamentId: string,
  matchId: string,
  teamKey: string
) {
  return `bsc.captureQueue.${tournamentId}.${matchId}.${teamKey}`;
}

export function newCaptureActionId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function pruneExpiredCaptureItems(
  items: CaptureQueueItem[],
  now = Date.now(),
  ttlMs = CAPTURE_QUEUE_TTL_MS
) {
  return items.filter((item) => now - item.createdAt < ttlMs);
}

export function readCaptureQueue(
  storage: Pick<Storage, "getItem">,
  key: string,
  now = Date.now()
): CaptureQueueItem[] {
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const items = parsed.filter(isCaptureQueueItem);
    return pruneExpiredCaptureItems(items, now);
  } catch {
    return [];
  }
}

export function writeCaptureQueue(
  storage: Pick<Storage, "setItem" | "removeItem">,
  key: string,
  items: CaptureQueueItem[]
) {
  if (items.length === 0) {
    storage.removeItem(key);
    return;
  }
  storage.setItem(key, JSON.stringify(items));
}

function isCaptureQueueItem(value: unknown): value is CaptureQueueItem {
  if (!value || typeof value !== "object") return false;
  const item = value as CaptureQueueItem;
  return (
    typeof item.actionId === "string" &&
    (item.kind === "play" || item.kind === "score" || item.kind === "delete") &&
    typeof item.path === "string" &&
    !!item.body &&
    typeof item.body === "object" &&
    typeof item.createdAt === "number" &&
    typeof item.attempts === "number"
  );
}

export function isRetryableCaptureFailure(status: number | null, aborted: boolean) {
  if (aborted || status == null) return true;
  return status >= 500 || status === 408 || status === 429;
}
