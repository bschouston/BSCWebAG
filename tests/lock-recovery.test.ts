import { describe, expect, it } from "vitest";
import {
  LOCK_HIDE_GRACE_MS,
  LOCK_TTL_MS,
  classifyLockFailure,
  isLockLostMessage,
} from "../packages/shared/src/lock-lease";

describe("lock lease", () => {
  it("keeps a short hide grace that is well under the full lease", () => {
    expect(LOCK_HIDE_GRACE_MS).toBe(30_000);
    expect(LOCK_HIDE_GRACE_MS).toBeLessThan(LOCK_TTL_MS);
  });

  it("treats a missing status as a network failure", () => {
    expect(classifyLockFailure(null)).toBe("network");
    expect(classifyLockFailure(503)).toBe("network");
    expect(classifyLockFailure(429)).toBe("network");
  });

  it("treats a stolen, released, or expired lock as lost", () => {
    expect(classifyLockFailure(409, "Lock already held")).toBe("lost");
    expect(classifyLockFailure(409, "Not lock owner")).toBe("lost");
    expect(classifyLockFailure(423, "You no longer hold the lock for this team")).toBe("lost");
    expect(isLockLostMessage("You no longer hold the lock for this team")).toBe(true);
  });

  it("does not treat a capture validation error as a lost lock", () => {
    expect(classifyLockFailure(400, "Unknown statKey: serve_ace")).toBe("other");
    expect(isLockLostMessage("Unknown statKey: serve_ace")).toBe(false);
  });
});
