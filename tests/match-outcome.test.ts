import { describe, expect, it } from "vitest";
import {
  fillAwardedResult,
  playoffWinnerChangeWarning,
  validateCompletedSetScores,
} from "../packages/shared/src/match-outcome";
import { countsTowardStandings } from "../packages/shared/src/standings-rank";
import type { SetRules } from "../packages/shared/src/tracker-config";

const rules: SetRules = {
  totalSets: 3,
  setsToWin: 2,
  pointsToWinSet: 25,
  pointsToWinDecidingSet: 15,
  winBy: 2,
};

describe("forfeit and retirement fill", () => {
  it("keeps played sets and awards the rest as a sweep", () => {
    const filled = fillAwardedResult(
      {
        status: "IN_PROGRESS",
        teamAId: "ta",
        teamBId: "tb",
        currentSet: 2,
        setScores: [
          { a: 25, b: 20 },
          { a: 8, b: 6 },
        ],
      },
      "B",
      rules,
      "FORFEIT",
      "no show"
    );
    expect(filled).toMatchObject({
      status: "COMPLETED",
      scoreA: 2,
      scoreB: 0,
      winnerTeamId: "ta",
      setScores: [
        { a: 25, b: 20 },
        { a: 25, b: 0 },
      ],
    });
  });

  it("awards a full sweep when the match has not started", () => {
    const filled = fillAwardedResult(
      { status: "UPCOMING", teamAId: "ta", teamBId: "tb", setScores: [{ a: 0, b: 0 }] },
      "A",
      rules,
      "RETIREMENT",
      "injury"
    );
    expect(filled).toMatchObject({
      scoreA: 0,
      scoreB: 2,
      winnerTeamId: "tb",
      outcome: "RETIREMENT",
    });
  });
});

describe("result validation and standings", () => {
  it("accepts a complete best-of-three and rejects a tied set", () => {
    expect(validateCompletedSetScores([{ a: 25, b: 20 }, { a: 25, b: 18 }], rules)).toEqual({
      scoreA: 2,
      scoreB: 0,
      winnerSide: "A",
    });
    expect(validateCompletedSetScores([{ a: 25, b: 25 }], rules)).toMatchObject({
      error: "Set 1 is tied",
    });
  });

  it("leaves cancelled matches out of standings", () => {
    expect(countsTowardStandings({ phase: null, status: "COMPLETED" })).toBe(true);
    expect(countsTowardStandings({ phase: null, status: "CANCELLED" })).toBe(false);
  });

  it("warns when a playoff winner change would leave later matches stale", () => {
    expect(
      playoffWinnerChangeWarning(
        { phase: "PLAYOFF", winnerTeamId: "ta" },
        "tb",
        [{ teamAId: "ta", teamBId: "tc" }]
      )
    ).toMatch(/later playoff/);
    expect(
      playoffWinnerChangeWarning({ phase: "PLAYOFF", winnerTeamId: "ta" }, "ta", [
        { teamAId: "ta", teamBId: "tc" },
      ])
    ).toBeNull();
  });
});
