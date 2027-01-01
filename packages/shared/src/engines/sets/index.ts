import { derivePointToFromConfig, setRulesForMatch, type SetRules, type StatCategory, type TrackerConfig } from "../../tracker-config";
import type { ActionResult, EngineFailure, EngineMatch, EngineRef, PeriodScore, ScoringEngine, Side, SimulatedPlay, TeamTotals } from "../types";
import { setsStandings, setsStandingsFor } from "./standings";

export const SETS_ENGINE: EngineRef = { id: "sets", version: 1 };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const fail = (status: 400 | 409, error: string): EngineFailure => ({ ok: false, status, error });
const periods = (m: EngineMatch): PeriodScore[] =>
  (Array.isArray(m.setScores) ? m.setScores : []).map((s) => ({ a: num(s?.a), b: num(s?.b) }));
const currentPeriod = (m: EngineMatch) => m.currentSet ?? 1;
const liveIndex = (m: EngineMatch, count: number) => Math.min(currentPeriod(m) - 1, count - 1);

function rulesOf(config: TrackerConfig, match?: EngineMatch): SetRules {
  return setRulesForMatch(config, match ?? {});
}

function capOf(rules: SetRules, setNumber: number): number | null {
  const cap = setNumber >= rules.totalSets ? rules.decidingPointCap : rules.pointCap;
  return typeof cap === "number" && Number.isFinite(cap) ? cap : null;
}

function validateOne(rules: SetRules, label: string): string | null {
  if (rules.setsToWin > rules.totalSets) return `${label}: sets to win cannot exceed total sets`;
  if (rules.pointCap != null && rules.pointCap < rules.pointsToWinSet) {
    return `${label}: point cap cannot be below points per set`;
  }
  if (rules.decidingPointCap != null && rules.decidingPointCap < rules.pointsToWinDecidingSet) {
    return `${label}: deciding point cap cannot be below deciding set points`;
  }
  return null;
}

function countWins(sets: PeriodScore[], upTo: number): PeriodScore {
  let a = 0;
  let b = 0;
  for (const s of sets.slice(0, Math.max(0, upTo))) {
    if (s.a > s.b) a++;
    else if (s.b > s.a) b++;
  }
  return { a, b };
}

/**
 * Ending the deciding set awards it without opening another, so the stored
 * score then counts one more set than the sets before the current one.
 */
function decidingSetAwarded(m: EngineMatch): boolean {
  if (m.status !== "IN_PROGRESS") return false;
  const before = countWins(periods(m), currentPeriod(m) - 1);
  return num(m.scoreA) + num(m.scoreB) > before.a + before.b;
}

function finishedCount(m: EngineMatch): number {
  if (m.status === "COMPLETED") return periods(m).length;
  return currentPeriod(m) - (decidingSetAwarded(m) ? 0 : 1);
}

const setWins = (m: EngineMatch) => countWins(periods(m), finishedCount(m));

function resolveWinner(m: EngineMatch): string | null {
  if (m.status !== "COMPLETED") return null;
  const a = m.teamAId;
  const b = m.teamBId;
  if (!a || !b) return null;
  if (m.winnerTeamId === a || m.winnerTeamId === b) return m.winnerTeamId;
  let wins = { a: num(m.scoreA), b: num(m.scoreB) };
  if (wins.a === wins.b) wins = setWins(m);
  return wins.a > wins.b ? a : wins.b > wins.a ? b : null;
}

const emptyTotals = (): TeamTotals => ({ wins: 0, losses: 0, setsWon: 0, setsLost: 0, pointsFor: 0, pointsAgainst: 0 });

function matchTotals(m: EngineMatch): Record<string, TeamTotals> {
  const a = m.teamAId;
  const b = m.teamBId;
  if (!a || !b || !m.status || m.status === "UPCOMING" || m.status === "CANCELLED") return {};
  const sets = periods(m);
  // Results recorded without set scores still count their sets.
  const wins = sets.length || m.status !== "COMPLETED" ? setWins(m) : { a: num(m.scoreA), b: num(m.scoreB) };
  const pa = sets.reduce((s, x) => s + x.a, 0);
  const pb = sets.reduce((s, x) => s + x.b, 0);
  const w = resolveWinner(m);
  return {
    [a]: { wins: w === a ? 1 : 0, losses: w === b ? 1 : 0, setsWon: wins.a, setsLost: wins.b, pointsFor: pa, pointsAgainst: pb },
    [b]: { wins: w === b ? 1 : 0, losses: w === a ? 1 : 0, setsWon: wins.b, setsLost: wins.a, pointsFor: pb, pointsAgainst: pa },
  };
}

export function isSetComplete(a: number, b: number, setNumber: number, rules: SetRules): boolean {
  const target = setNumber >= rules.totalSets ? rules.pointsToWinDecidingSet : rules.pointsToWinSet;
  const hi = Math.max(a, b);
  const margin = Math.abs(a - b);
  if (hi < target || a === b) return false;
  if (margin >= rules.winBy) return true;
  const cap = capOf(rules, setNumber);
  return cap != null && hi >= cap;
}

/** Sets won if the match ended now. */
function prospectiveWins(m: EngineMatch): PeriodScore {
  const sets = periods(m);
  const live = sets[liveIndex(m, sets.length)];
  let a = num(m.scoreA);
  let b = num(m.scoreB);
  if (live && live.a !== live.b && a + b < currentPeriod(m)) {
    if (live.a > live.b) a++;
    else b++;
  }
  return { a, b };
}

const done = (m: EngineMatch, updates: Record<string, unknown>, result: Record<string, unknown>, completed = false): ActionResult => ({
  ok: true,
  updates,
  next: { ...m, ...updates },
  result,
  completed,
});

/** Set scores are entered by hand, so stats never award rally points. */
function normalizeConfig(config: TrackerConfig) {
  let changed = false;
  const stats = config.stats.map((s) => {
    if (s.key === "opponent_error") {
      if (s.enabled) changed = true;
      return { ...s, enabled: false };
    }
    if (s.category === "positive_scoring" || s.category === "negative_scoring") {
      changed = true;
      return { ...s, category: (s.category === "positive_scoring" ? "positive" : "negative") as StatCategory };
    }
    return s;
  });
  return { config: changed ? { ...config, stats } : config, changed };
}

const simulate: ScoringEngine["simulate"] = (config, { rosterA, rosterB, statKeys, teamAId, teamBId, random }) => {
  const rules = rulesOf(config);
  const pick = <T,>(arr: T[]): T => arr[Math.floor(random() * arr.length)]!;
  const randInt = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  let scoreA = 0;
  let scoreB = 0;
  const setScores: PeriodScore[] = [];
  const plays: SimulatedPlay[] = [];
  const matchWinner: Side = random() < 0.5 ? "A" : "B";
  const { setsToWin, totalSets } = rules;
  let setNumber = 1;

  while (Math.max(scoreA, scoreB) < setsToWin && setNumber <= totalSets) {
    let setWinner = matchWinner;
    const winnerSets = matchWinner === "A" ? scoreA : scoreB;
    const loserSets = matchWinner === "A" ? scoreB : scoreA;
    if (loserSets < setsToWin - 1 && winnerSets + (totalSets - setNumber) >= setsToWin && random() < 0.35) {
      setWinner = matchWinner === "A" ? "B" : "A";
    }
    const target = setNumber >= totalSets ? rules.pointsToWinDecidingSet : rules.pointsToWinSet;
    const winBy = Math.max(1, rules.winBy);
    const cap = capOf(rules, setNumber);
    let hi = target + randInt(0, 3);
    let lo = Math.max(0, hi - winBy - randInt(0, 5));
    if (cap != null) hi = Math.min(hi, cap);
    if (cap != null) lo = Math.min(lo, Math.max(0, hi - 1));
    if (!isSetComplete(hi, lo, setNumber, rules)) {
      hi = cap != null && cap - target < winBy ? cap : target;
      lo = Math.max(0, hi - (cap != null && hi === cap && cap - target < winBy ? 1 : winBy));
    }
    const final = setWinner === "A" ? { a: hi, b: lo } : { a: lo, b: hi };

    let a = 0;
    let b = 0;
    const path: Side[] = [];
    while (a < final.a || b < final.b) {
      const side: Side = a < final.a && b < final.b ? (random() < 0.5 ? "A" : "B") : a < final.a ? "A" : "B";
      path.push(side);
      if (side === "A") a++;
      else b++;
    }
    for (const teamKey of path) {
      const roster = teamKey === "A" ? rosterA : rosterB;
      const taps = randInt(0, 2);
      for (let i = 0; i < taps; i++) {
        plays.push({ seq: plays.length + 1, teamKey, setNumber, entries: [{ playerId: pick(roster), statKey: pick(statKeys) }], kind: "stat", pointTo: null });
      }
      plays.push({ seq: plays.length + 1, teamKey, setNumber, entries: [], kind: "score_adjust", delta: 1, pointTo: teamKey });
    }
    setScores.push(final);
    if (setWinner === "A") scoreA++;
    else scoreB++;
    setNumber++;
  }
  const winnerTeamId = scoreA > scoreB ? teamAId : teamBId;
  return {
    plays,
    scoreA,
    scoreB,
    winnerTeamId,
    match: { currentSet: Math.max(1, setScores.length), setScores, scoreA, scoreB, playSeq: plays.length, winnerTeamId },
  };
};

export const setsEngine: ScoringEngine = {
  ...SETS_ENGINE,
  name: "Sets scoring",
  description: "Points win sets and sets win matches. Standings count pool play only.",
  labels: { period: "Set", periodsWon: "Sets", location: "Court" },
  teamTotalLabels: {
    wins: "Wins",
    losses: "Losses",
    setsWon: "Sets won",
    setsLost: "Sets lost",
    pointsFor: "Points for",
    pointsAgainst: "Points against",
  },
  validateRules: (config) => {
    if (!config.setRules) return "Tracker settings are missing set rules.";
    return (
      validateOne(config.setRules, "Tournament") ||
      (config.phaseSetRules?.pool ? validateOne(config.phaseSetRules.pool, "Pool play") : null) ||
      (config.phaseSetRules?.playoff ? validateOne(config.phaseSetRules.playoff, "Playoffs") : null)
    );
  },
  normalizeConfig,
  describeRules: (config) => {
    const rules = rulesOf(config);
    return [
      { label: "Sets to win", value: rules.setsToWin },
      { label: "Points per set", value: rules.pointsToWinSet },
      ...(rules.pointCap != null ? [{ label: "Point cap", value: rules.pointCap }] : []),
    ];
  },
  backupRules: (config) => ({
    setRules: rulesOf(config),
    ...(config.phaseSetRules ? { phaseSetRules: config.phaseSetRules } : {}),
  }),

  emptyMatch: () => ({ scoreA: 0, scoreB: 0, currentSet: 1, setScores: [{ a: 0, b: 0 }] }),
  periods,
  currentPeriod,
  isPeriodClosed: (m, period) => m.status === "COMPLETED" || m.status === "CANCELLED" || period !== currentPeriod(m),
  isLivePeriod: (m, period) => m.status === "IN_PROGRESS" && period === currentPeriod(m) && !decidingSetAwarded(m),

  pointForPlay: derivePointToFromConfig,
  playDelta: (play) =>
    play.pointTo == null ? 0 : play.kind === "score_adjust" && typeof play.delta === "number" ? play.delta : 1,

  adjustScore(m, { period, side, delta, clamp }) {
    const sets = periods(m);
    if (!sets.length) {
      if (clamp) return { ok: true, updates: { setScores: sets }, next: { ...m, setScores: sets }, points: 0 };
      sets.push({ a: 0, b: 0 });
    }
    const idx = Math.min(period - 1, sets.length - 1);
    const key = side === "A" ? "a" : "b";
    let value = sets[idx][key] + delta;
    if (value < 0) {
      if (!clamp) return fail(400, "Score cannot go below zero");
      value = 0;
    }
    sets[idx][key] = value;

    const updates: Record<string, unknown> = { setScores: sets };
    const count = finishedCount(m);
    const before = countWins(periods(m), count);
    const after = countWins(sets, count);
    if (before.a !== after.a || before.b !== after.b) {
      updates.scoreA = after.a;
      updates.scoreB = after.b;
    }
    if (m.status === "COMPLETED" && after.a !== after.b) {
      const winner = after.a > after.b ? m.teamAId : m.teamBId;
      if (winner && winner !== m.winnerTeamId) updates.winnerTeamId = winner;
    }
    return { ok: true, updates, next: { ...m, ...updates }, points: value };
  },

  applyAction(m, action, config) {
    const rules = rulesOf(config, m);
    if (action === "start") {
      if (m.status === "COMPLETED") return fail(409, "Match is already completed");
      if (m.status === "CANCELLED") return fail(409, "Match is cancelled");
      if (m.status === "IN_PROGRESS") return { ok: true, updates: null, next: m, result: { status: "IN_PROGRESS" } };
      const sets = periods(m);
      return done(
        m,
        {
          status: "IN_PROGRESS",
          currentSet: currentPeriod(m),
          setScores: sets.length ? sets : [{ a: 0, b: 0 }],
          playSeq: m.playSeq ?? 0,
          setRules: rules,
        },
        { status: "IN_PROGRESS" }
      );
    }
    if (m.status !== "IN_PROGRESS") return fail(409, "Match is not in progress");

    if (action === "end_set") {
      const sets = periods(m);
      if (!sets.length) sets.push({ a: 0, b: 0 });
      const current = currentPeriod(m);
      const live = sets[liveIndex(m, sets.length)];
      if (live.a === live.b) return fail(409, "Set is tied; record the winning point first");
      if (current >= rules.totalSets) return fail(409, "This is the final set — end the match instead");
      if (Math.max(num(m.scoreA), num(m.scoreB)) >= rules.setsToWin) {
        return fail(409, "The match is already decided — end the match instead");
      }
      const scoreA = num(m.scoreA) + (live.a > live.b ? 1 : 0);
      const scoreB = num(m.scoreB) + (live.b > live.a ? 1 : 0);
      if (Math.max(scoreA, scoreB) >= rules.setsToWin) {
        return done(m, { scoreA, scoreB, setScores: sets }, { scoreA, scoreB, currentSet: current });
      }
      sets.push({ a: 0, b: 0 });
      return done(m, { scoreA, scoreB, setScores: sets, currentSet: current + 1 }, { scoreA, scoreB, currentSet: current + 1 });
    }

    const { a: scoreA, b: scoreB } = prospectiveWins(m);
    if (scoreA === scoreB) return fail(409, "Match is tied; end the deciding set first");
    if (Math.max(scoreA, scoreB) < rules.setsToWin) {
      return fail(409, `Best of ${rules.totalSets}: a team must win ${rules.setsToWin} sets to end the match`);
    }
    const result = { status: "COMPLETED", scoreA, scoreB, winnerTeamId: scoreA > scoreB ? m.teamAId : m.teamBId };
    return done(m, { ...result }, result, true);
  },

  liveState(m, config) {
    const rules = rulesOf(config, m);
    const sets = periods(m);
    const live = sets[liveIndex(m, sets.length)] ?? { a: 0, b: 0 };
    const reached = m.status === "IN_PROGRESS" && isSetComplete(live.a, live.b, currentPeriod(m), rules);
    const { a, b } = prospectiveWins(m);
    const short = Math.max(a, b) < rules.setsToWin;
    return {
      periods: rules.totalSets,
      periodTargetReached: reached,
      periodDecidesMatch: reached && !short,
      completeBlock: a === b ? "This match can't be ended yet — the set score is tied. Finish the deciding set first." : short ? `This match can't be ended yet — a team needs ${rules.setsToWin} sets to win (currently ${a}–${b}).` : null,
    };
  },

  resolveWinner,
  emptyTotals,
  matchTotals,
  standings: setsStandings,
  standingsView: (config) => setsStandingsFor(config?.phaseSetRules?.pool ?? config?.setRules),
  simulate,
};
