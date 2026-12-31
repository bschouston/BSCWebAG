import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildStandings, engineForModule, engineForTracker, engineRefOf, findEngine, listSportContainers,
  parseTrackerConfig, requireEngine, setRulesForMatch, type EngineMatch,
} from "../packages/shared/src/index";
import { isSetComplete } from "../packages/shared/src/engines/sets";
import { ROOT, rel, walk } from "./route-inventory";

const sportModule = listSportContainers().find((m) => m.sport === "volleyball")!;
const engine = engineForModule(sportModule);
const ref = engineRefOf(engine);
const config = parseTrackerConfig(sportModule.defaultConfig(), engine, sportModule).config;

const game = (teamAId: string, teamBId: string, sets: [number, number][], extra: Partial<EngineMatch> = {}): EngineMatch => {
  const scoreA = sets.filter(([a, b]) => a > b).length;
  const scoreB = sets.filter(([a, b]) => b > a).length;
  return {
    status: "COMPLETED", teamAId, teamBId, scoreA, scoreB, currentSet: sets.length,
    setScores: sets.map(([a, b]) => ({ a, b })), winnerTeamId: scoreA > scoreB ? teamAId : teamBId, ...extra,
  };
};
const sweep = (a: string, b: string, extra?: Partial<EngineMatch>) => game(a, b, [[25, 20], [25, 20]], extra);

describe("explicit engine", () => {
  it("refuses a missing, invalid, or unknown engine", () => {
    expect(() => requireEngine(undefined)).toThrow(/no scoring engine/);
    expect(() => requireEngine("sets")).toThrow(/invalid/);
    expect(() => requireEngine({ id: "nope", version: 1 })).toThrow(/Unknown scoring engine/);
    expect(() => requireEngine({ ...ref, version: 99 })).toThrow(/Unknown scoring engine/);
    expect(() => buildStandings({ engine: null, teams: [], matches: [] })).toThrow(/no scoring engine/);
    expect(findEngine(null).engine).toBeNull();
  });

  it("requires every sport module to declare a known engine", () => {
    for (const m of listSportContainers()) {
      const e = engineForModule(m);
      expect(e.name && e.description).toBeTruthy();
      expect(() => parseTrackerConfig(m.defaultConfig(), e, m)).not.toThrow();
    }
    expect(() => engineForModule({ id: "x" })).toThrow(/declares no scoring engine/);
    expect(() => engineForTracker({ id: "x.v1", containerType: "nope" })).toThrow(/unknown scoring type/);
  });

  it("never fills in missing settings", () => {
    expect(() => parseTrackerConfig(undefined, engine, sportModule)).toThrow(/incomplete/);
    expect(() => parseTrackerConfig({ ...config, stats: undefined }, engine, sportModule)).toThrow(/incomplete/);
    expect(() => parseTrackerConfig({ ...config, setRules: undefined }, engine, sportModule)).toThrow(/missing set rules/);
  });

  it("names specific engines and sports only inside their own folders", () => {
    const roots = [
      "packages/shared/src", "apps/tracker/src", "apps/fantasy/src",
      "apps/web/src/app/api/tournaments", "apps/web/src/app/api/admin/tournaments",
      "apps/web/src/app/api/tracker-config", "apps/web/src/app/api/sport-trackers",
      "apps/web/src/app/(dashboard)/admin/tournaments", "apps/web/src/components/tournament",
      "apps/web/src/components/admin", "apps/web/src/lib/archive",
    ];
    const allowed = /^packages\/shared\/src\/(engines|sport-containers)\//;
    const banned = /volleyball|setsEngine|SETS_ENGINE|engines\/sets|["'`]sets["'`]|winIn2Sets|setDifferential/i;
    const hits = roots
      .flatMap((r) => walk(join(ROOT, r)))
      .filter((f) => /\.tsx?$/.test(f) && !allowed.test(rel(f)))
      .filter((f) => banned.test(readFileSync(f, "utf8")))
      .map(rel);
    expect(hits).toEqual([]);
  });
});

describe("team totals", () => {
  it("reads points from set scores and respects −1 corrections", () => {
    expect(engine.playDelta({ pointTo: "A", kind: "score_adjust", delta: -1 })).toBe(-1);
    expect(engine.playDelta({ pointTo: null })).toBe(0);
    expect(engine.matchTotals(sweep("a", "b"))).toEqual({
      a: { wins: 1, losses: 0, setsWon: 2, setsLost: 0, pointsFor: 50, pointsAgainst: 40 },
      b: { wins: 0, losses: 1, setsWon: 0, setsLost: 2, pointsFor: 40, pointsAgainst: 50 },
    });
  });

  it("infers a missing winner and leaves undecidable matches without one", () => {
    expect(engine.resolveWinner(sweep("a", "b", { winnerTeamId: null }))).toBe("a");
    expect(engine.resolveWinner(sweep("a", "b", { winnerTeamId: null, scoreA: 0, scoreB: 0 }))).toBe("a");
    const tied = game("a", "b", [[25, 20], [20, 25]], { winnerTeamId: null });
    expect(engine.resolveWinner(tied)).toBeNull();
    for (const t of Object.values(engine.matchTotals(tied))) expect([t.wins, t.losses]).toEqual([0, 0]);
  });

  it("counts a deciding set awarded before the match is ended", () => {
    const live = sweep("a", "b", { status: "IN_PROGRESS", scoreA: 1, winnerTeamId: null });
    expect(engine.matchTotals(live).a.setsWon).toBe(1);
    const ended = engine.applyAction(live, "end_set", config);
    if (!ended.ok) throw new Error(ended.error);
    expect(engine.matchTotals(ended.next).a).toMatchObject({ setsWon: 2, wins: 0 });
    expect(engine.isLivePeriod(ended.next, 2)).toBe(false);
  });

  it("tells tablets when a match can end", () => {
    const live = sweep("a", "b", { status: "IN_PROGRESS", scoreA: 1, winnerTeamId: null });
    expect(engine.liveState(live, config)).toEqual({ periods: 3, periodTargetReached: true, periodDecidesMatch: true, completeBlock: null });
    expect(engine.liveState({ status: "IN_PROGRESS", setScores: [{ a: 0, b: 0 }] }, config).completeBlock).toMatch(/tied/);
    expect(engine.liveState({ status: "IN_PROGRESS", setScores: [{ a: 3, b: 0 }] }, config).completeBlock).toMatch(/needs 2 sets/);
  });

  it("ends a set at the point cap without the win-by margin", () => {
    const rules = { ...config.setRules!, pointCap: 27, decidingPointCap: 17 };
    expect(isSetComplete(27, 26, 1, rules)).toBe(true);
    expect(isSetComplete(26, 25, 1, rules)).toBe(false);
    expect(isSetComplete(17, 16, 3, rules)).toBe(true);
    expect(engine.validateRules({ ...config, setRules: { ...config.setRules!, pointCap: 20 } })).toMatch(/point cap/);
  });

  it("freezes set rules on start and keeps them after later edits", () => {
    const started = engine.applyAction({ status: "UPCOMING", phase: "POOL", setScores: [{ a: 0, b: 0 }] }, "start", config);
    if (!started.ok) throw new Error(started.error);
    expect(started.updates?.setRules).toEqual(config.setRules);
    const later = {
      ...config,
      setRules: { ...config.setRules!, pointsToWinSet: 21 },
      phaseSetRules: { playoff: { ...config.setRules!, totalSets: 5, setsToWin: 3 } },
    };
    expect(setRulesForMatch(later, { ...started.next, status: "IN_PROGRESS" }).pointsToWinSet).toBe(25);
    expect(setRulesForMatch(later, { status: "UPCOMING", phase: "PLAYOFF" })).toMatchObject({ totalSets: 5, setsToWin: 3 });
    expect(engine.liveState(
      { status: "IN_PROGRESS", currentSet: 1, setScores: [{ a: 21, b: 19 }], setRules: started.next.setRules },
      later
    ).periodTargetReached).toBe(false);
  });

  it("labels standings from the pool format", () => {
    const view = engine.standingsView({
      ...config,
      setRules: { ...config.setRules!, totalSets: 5, setsToWin: 3 },
    });
    expect(view.columns.find((c) => c.key === "winsIn2Sets")?.label).toBe("W in 3");
    expect(view.columns.find((c) => c.key === "winsIn3Sets")?.label).toBe("W in 5");
    expect(view.pointFields.find((f) => f.key === "winIn2Sets")?.label).toBe("Win in 3 sets");
  });
});

describe("standings", () => {
  const teams = [
    { id: "a", name: "A", divisionId: "d1" }, { id: "b", name: "B", divisionId: "d1" }, { id: "c", name: "C", divisionId: "d2" },
  ];
  const pool = [sweep("a", "b"), sweep("a", "c"), sweep("b", "c")];
  const ids = (rows: { teamId: string }[]) => rows.map((r) => r.teamId);

  it("counts pool play only, including cross-division games", () => {
    const rows = buildStandings({ engine: ref, teams, matches: [...pool, sweep("c", "a", { phase: "PLAYOFF" })] });
    expect(rows).toEqual(buildStandings({ engine: ref, teams, matches: pool }));
    expect(ids(rows)).toEqual(["a", "b", "c"]);
    const d1 = buildStandings({ engine: ref, teams, matches: pool, scope: { type: "division", divisionId: "d1" } });
    expect(d1[1].values).toMatchObject({ wins: 1, losses: 1, pointsFor: 90 });
  });

  it("applies a custom order in every scope", () => {
    const custom = { ...engine.standings.defaultConfig(), manualOrder: ["c", "b", "a"] };
    const at = (scope?: any) => ids(buildStandings({ engine: ref, teams, matches: pool, config: custom, scope }));
    expect(at()).toEqual(["c", "b", "a"]);
    expect(at({ type: "division", divisionId: "d1" })).toEqual(["b", "a"]);
  });
});
