/**
 * Pins today's standings, points, and bracket results. A failure here means
 * computed tournament results changed.
 */
import { describe, expect, it } from "vitest";
import {
  buildStandings,
  engineForModule,
  parseTrackerConfig,
  buildPlayoffResultsMap,
  buildPlayoffTeamMetaFromSeeds,
  computeFantasyRosterCost,
  computeFantasyTeamValue,
  computeLeaderboardValue,
  derivePointToFromConfig,
  formatBracketSlotRef,
  generateDoubleEliminationBracket,
  listAllBracketMatches,
  materializePlayoffStructure,
  resolvePlayoffChampion,
  type PlayoffMatchResultInput,
  type TrackerStat,
} from "../packages/shared/src/index";
import { isSetComplete } from "../packages/shared/src/engines/sets";
import { defaultVolleyballTrackerConfig, volleyballContainer } from "../packages/shared/src/sport-containers/volleyball";

const engine = engineForModule(volleyballContainer);
const DEFAULT_STANDINGS_CONFIG = engine.standings.defaultConfig();

const teams = ["a", "b", "c", "d"].map((id) => ({ id, name: `Team ${id}` }));
const game = (id: string, teamAId: string, teamBId: string, scoreA: number, scoreB: number, lo: number) => ({
  id,
  status: "COMPLETED",
  teamAId,
  teamBId,
  scoreA,
  scoreB,
  winnerTeamId: scoreA > scoreB ? teamAId : teamBId,
  setScores: [
    ...Array.from({ length: Math.min(scoreA, scoreB) }, () => (scoreA > scoreB ? { a: 20, b: 25 } : { a: 25, b: 20 })),
    ...Array.from({ length: Math.max(scoreA, scoreB) }, () => (scoreA > scoreB ? { a: 25, b: lo } : { a: lo, b: 25 })),
  ],
});
const matches = [
  game("1", "a", "b", 2, 1, 20),
  game("2", "c", "d", 2, 0, 15),
  game("3", "a", "c", 1, 2, 18),
  game("4", "b", "d", 2, 0, 17),
  game("5", "a", "d", 2, 0, 19),
  game("6", "b", "c", 2, 1, 20),
  { id: "7", status: "UPCOMING", teamAId: "a", teamBId: "b" },
];
const rank = (config?: unknown) =>
  buildStandings({ engine, teams, matches, config }).map(({ teamId, name, values }) => ({ teamId, name, ...values }) as Record<string, any>);
const order = (config?: unknown) => rank(config).map((r) => `${r.teamId}:${r.tournamentPoints}`);

describe("standings", () => {
  it("ranks with default criteria", () => {
    expect(rank()).toMatchSnapshot();
  });
  it("ranks with custom criteria and manual order", () => {
    const sortCriteria = ["headToHead", "pointDifferential", "setDifferential", "tournamentPoints", "winsLosses"];
    expect(order({ ...DEFAULT_STANDINGS_CONFIG, sortCriteria })).toMatchSnapshot();
    expect(order({ ...DEFAULT_STANDINGS_CONFIG, manualOrder: ["d", "b"] })).toMatchSnapshot();
    expect(order({ points: { winIn2Sets: 5, winIn3Sets: 4, loss: 1 } })).toMatchSnapshot();
  });
});

const stat = (key: string, points: number, extra: Partial<TrackerStat> = {}): TrackerStat => ({
  key, label: key, shortLabel: key, category: "positive", points, showInTracker: true,
  showInLeaderboard: true, requiresPlayer: true, aggregateField: key, enabled: true, order: 0, ...extra,
});
const config = {
  stats: [
    stat("kill", 3, { category: "positive_points" }),
    stat("fault", -1, { category: "negative" }),
    stat("odd", 1, { category: "negative" }),
    stat("hidden", 10, { showInTracker: false }),
    stat("off", 10, { enabled: false }),
  ],
};
const stats = { p1: { kill: 4, fault: 2, odd: 1, hidden: 5, off: 5 }, p2: { kill: 1, fault: 4 } };

describe("points", () => {
  it("computes leaderboard and fantasy values", () => {
    expect(computeLeaderboardValue(stats.p1, config)).toBe(61);
    expect(computeLeaderboardValue(stats.p2, config)).toBe(-1);
    expect(computeFantasyTeamValue(["p1", "p2", "none"], stats, config)).toBe(60);
    expect(computeFantasyRosterCost(["p1", "p2"], { p1: 12, p2: -3 })).toBe(12);
  });
  it("keeps default volleyball scoring", () => {
    const { config: vb } = parseTrackerConfig(defaultVolleyballTrackerConfig(), engine, volleyballContainer);
    const byKey = new Map(vb.stats.map((s) => [s.key, s]));
    expect(vb.stats.map((s) => [s.key, s.category, s.points, s.aggregateField, derivePointToFromConfig([s.key], "A", byKey)])).toMatchSnapshot();
    expect([[25, 23, 1], [25, 24, 1], [15, 13, 3], [15, 13, 2]].map(([a, b, n]) => isSetComplete(a, b, n, vb.setRules!))).toEqual([true, false, true, false]);
  });
});

describe("brackets", () => {
  it.each([4, 6, 8, 12])("plays out a %i-team bracket", (count) => {
    const seeded = Array.from({ length: count }, (_, i) => ({ teamId: `t${i + 1}`, name: `T${i + 1}` }));
    const structure = generateDoubleEliminationBracket({ teams: seeded });
    const meta = buildPlayoffTeamMetaFromSeeds(seeded.map((t, i) => ({ ...t, seed: i + 1 })));
    const show = (s: typeof structure) => listAllBracketMatches(s).map((m) => `${m.id} ${formatBracketSlotRef(m.teamA)} v ${formatBracketSlotRef(m.teamB)}`);
    const played: PlayoffMatchResultInput[] = [];
    let live = structure;
    for (let round = 0; round < 20; round++) {
      for (const m of listAllBracketMatches(live)) {
        if (m.teamA.type !== "team" || m.teamB.type !== "team" || played.some((p) => p.bracketMatchId === m.id)) continue;
        const upset = played.length % 4 === 3;
        const [hi, lo] = m.teamA.seed < m.teamB.seed ? [m.teamA, m.teamB] : [m.teamB, m.teamA];
        played.push({ bracketMatchId: m.id, status: "COMPLETED", teamAId: m.teamA.teamId, teamBId: m.teamB.teamId, winnerTeamId: (upset ? lo : hi).teamId });
      }
      live = materializePlayoffStructure(structure, buildPlayoffResultsMap(played), meta);
    }
    const champion = resolvePlayoffChampion(live, buildPlayoffResultsMap(played));
    expect(champion).not.toBeNull();
    expect({ template: show(structure), final: show(live), champion }).toMatchSnapshot();
  });
});
