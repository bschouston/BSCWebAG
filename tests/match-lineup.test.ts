import { describe, expect, it } from "vitest";
import {
  isPlayerAbsent,
  nextAbsentIds,
  playerCountsAsPlayed,
} from "../packages/shared/src/match-lineup";

const match = {
  status: "COMPLETED",
  startedAt: "now",
  teamAId: "ta",
  teamBId: "tb",
  absentAIds: ["p02"],
};

describe("match lineup", () => {
  it("treats a missing absence list as the full roster present", () => {
    expect(isPlayerAbsent({ teamAId: "ta" }, "A", "p01")).toBe(false);
    expect(playerCountsAsPlayed({ ...match, absentAIds: undefined }, { id: "p01", teamId: "ta" })).toBe(true);
  });

  it("keeps absent players out of matches played", () => {
    expect(playerCountsAsPlayed(match, { id: "p01", teamId: "ta" })).toBe(true);
    expect(playerCountsAsPlayed(match, { id: "p02", teamId: "ta" })).toBe(false);
    expect(playerCountsAsPlayed({ ...match, startedAt: null }, { id: "p01", teamId: "ta" })).toBe(false);
  });

  it("adds and removes a player from the absence list", () => {
    expect(nextAbsentIds(match, "A", "p01", true).sort()).toEqual(["p01", "p02"]);
    expect(nextAbsentIds(match, "A", "p02", false)).toEqual([]);
  });

  it("rebuilds matches played from the live roster minus absences", () => {
    const roster = [
      { id: "p01", teamId: "ta" },
      { id: "p02", teamId: "ta" },
      { id: "p11", teamId: "tb" },
      { id: "p12", teamId: "tb" },
    ];
    const played = roster.filter((p) => playerCountsAsPlayed(match, p)).map((p) => p.id);
    expect(played).toEqual(["p01", "p11", "p12"]);
    const laterAdd = [...roster, { id: "p03", teamId: "ta" }];
    expect(laterAdd.filter((p) => playerCountsAsPlayed(match, p)).map((p) => p.id)).toEqual([
      "p01",
      "p11",
      "p12",
      "p03",
    ]);
  });
});
