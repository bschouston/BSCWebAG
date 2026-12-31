import { describe, expect, it } from "vitest";
import { parseCaptureActionId } from "../packages/shared/src/server/capture-action";
import {
  captureQueueStorageKey,
  isRetryableCaptureFailure,
  pruneExpiredCaptureItems,
  readCaptureQueue,
  writeCaptureQueue,
  type CaptureQueueItem,
} from "../apps/tracker/src/lib/capture-queue";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    getItem: (key: string) => data[key] ?? null,
    setItem: (key: string, value: string) => {
      data[key] = value;
    },
    removeItem: (key: string) => {
      delete data[key];
    },
  };
}

const item = (overrides: Partial<CaptureQueueItem> = {}): CaptureQueueItem => ({
  actionId: "action-1234",
  kind: "play",
  path: "/api/plays",
  body: { teamKey: "A" },
  createdAt: 1_000,
  attempts: 0,
  ...overrides,
});

describe("capture action id", () => {
  it("accepts a uuid-like id and rejects junk", () => {
    expect(parseCaptureActionId("550e8400-e29b-41d4-a716-446655440000")).toBe(
      "550e8400-e29b-41d4-a716-446655440000"
    );
    expect(parseCaptureActionId("short")).toBeNull();
    expect(parseCaptureActionId("../hack")).toBeNull();
  });
});

describe("capture queue storage", () => {
  it("drops items older than one hour and keeps newer ones", () => {
    const now = 60 * 60 * 1000 + 5_000;
    expect(
      pruneExpiredCaptureItems(
        [item({ createdAt: 1_000 }), item({ actionId: "keep-me-12", createdAt: now - 1_000 })],
        now
      ).map((row) => row.actionId)
    ).toEqual(["keep-me-12"]);
  });

  it("round-trips a queue and ignores expired rows on read", () => {
    const storage = memoryStorage();
    const key = captureQueueStorageKey("t1", "m1", "A");
    writeCaptureQueue(storage, key, [
      item({ createdAt: 1 }),
      item({ actionId: "fresh-item", createdAt: 50_000 }),
    ]);
    expect(readCaptureQueue(storage, key, 60 * 60 * 1000 + 10).map((row) => row.actionId)).toEqual([
      "fresh-item",
    ]);
  });

  it("retries timeouts and server errors, and drops locked or invalid taps", () => {
    expect(isRetryableCaptureFailure(null, true)).toBe(true);
    expect(isRetryableCaptureFailure(500, false)).toBe(true);
    expect(isRetryableCaptureFailure(423, false)).toBe(false);
    expect(isRetryableCaptureFailure(409, false)).toBe(false);
    expect(isRetryableCaptureFailure(400, false)).toBe(false);
  });
});
