import { describe, expect, it } from "vitest";
import { lastPlayInSet } from "../apps/tracker/src/lib/play-history";

const plays = [
  { id: "c", seq: 4, setNumber: 2 },
  { id: "b", seq: 3, setNumber: 1 },
  { id: "a", seq: 1, setNumber: 1 },
];

describe("last play in set", () => {
  it("returns the highest sequence number in the viewed set", () => {
    expect(lastPlayInSet(plays, 1)?.id).toBe("b");
    expect(lastPlayInSet(plays, 2)?.id).toBe("c");
  });

  it("returns null when the set has no plays", () => {
    expect(lastPlayInSet(plays, 3)).toBeNull();
  });
});
