import type { SetRules } from "./tracker-config";

export type MatchOutcomeKind = "FORFEIT" | "RETIREMENT" | "CANCELLED";
export type OutcomeSide = "A" | "B";

export type OutcomeMatch = {
  status?: string;
  startedAt?: unknown;
  teamAId?: string | null;
  teamBId?: string | null;
  winnerTeamId?: string | null;
  scoreA?: number;
  scoreB?: number;
  currentSet?: number;
  setScores?: { a?: number; b?: number }[] | null;
  phase?: string | null;
  bracketMatchId?: string | null;
  outcome?: string | null;
};

export type OutcomeFill = {
  status: "COMPLETED";
  scoreA: number;
  scoreB: number;
  setScores: { a: number; b: number }[];
  currentSet: number;
  winnerTeamId: string;
  outcome: "FORFEIT" | "RETIREMENT";
  outcomeTeamId: string;
  outcomeReason: string;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function periods(match: OutcomeMatch) {
  return (Array.isArray(match.setScores) ? match.setScores : []).map((s) => ({
    a: num(s?.a),
    b: num(s?.b),
  }));
}

function setWins(sets: { a: number; b: number }[]) {
  let a = 0;
  let b = 0;
  for (const set of sets) {
    if (set.a > set.b) a += 1;
    else if (set.b > set.a) b += 1;
  }
  return { a, b };
}

function pointsForSet(rules: SetRules, setNumber: number) {
  return setNumber >= rules.totalSets ? rules.pointsToWinDecidingSet : rules.pointsToWinSet;
}

function sweepSet(winner: OutcomeSide, setNumber: number, rules: SetRules) {
  const points = pointsForSet(rules, setNumber);
  return winner === "A" ? { a: points, b: 0 } : { a: 0, b: points };
}

function finishedSets(match: OutcomeMatch) {
  const sets = periods(match);
  if (match.status === "UPCOMING" || !sets.length) return [];
  if (match.status === "COMPLETED") return sets.filter((s) => s.a !== s.b);
  const current = Math.max(1, match.currentSet ?? 1);
  const kept = sets.slice(0, Math.max(0, current - 1)).filter((s) => s.a !== s.b);
  const live = sets[current - 1];
  if (live && live.a !== live.b) {
    // Keep a live set only when it already has a winner; otherwise the opponent is awarded it.
  }
  return kept;
}

/** Keep completed sets, award the rest to the opponent as sweep scores. */
export function fillAwardedResult(
  match: OutcomeMatch,
  concedingSide: OutcomeSide,
  rules: SetRules,
  outcome: "FORFEIT" | "RETIREMENT",
  reason: string
): OutcomeFill | { error: string } {
  const teamAId = match.teamAId ?? "";
  const teamBId = match.teamBId ?? "";
  if (!teamAId || !teamBId) return { error: "Match is missing a team" };
  const winnerSide: OutcomeSide = concedingSide === "A" ? "B" : "A";
  const winnerTeamId = winnerSide === "A" ? teamAId : teamBId;
  const outcomeTeamId = concedingSide === "A" ? teamAId : teamBId;
  const kept = finishedSets(match);
  const sets = [...kept];
  let wins = setWins(sets);
  while (Math.max(wins.a, wins.b) < rules.setsToWin && sets.length < rules.totalSets) {
    sets.push(sweepSet(winnerSide, sets.length + 1, rules));
    wins = setWins(sets);
  }
  if ((winnerSide === "A" ? wins.a : wins.b) < rules.setsToWin) {
    return { error: "Could not award enough sets for a winner" };
  }
  return {
    status: "COMPLETED",
    scoreA: wins.a,
    scoreB: wins.b,
    setScores: sets,
    currentSet: sets.length,
    winnerTeamId,
    outcome,
    outcomeTeamId,
    outcomeReason: reason,
  };
}

export function cancelledResult(reason: string) {
  return {
    status: "CANCELLED" as const,
    winnerTeamId: null,
    outcome: "CANCELLED" as const,
    outcomeReason: reason,
  };
}

export function validateCompletedSetScores(
  setScores: { a?: number; b?: number }[],
  rules: SetRules
): { scoreA: number; scoreB: number; winnerSide: OutcomeSide } | { error: string } {
  if (!Array.isArray(setScores) || setScores.length === 0) {
    return { error: "Enter at least one set score" };
  }
  if (setScores.length > rules.totalSets) {
    return { error: `Best of ${rules.totalSets}: too many sets` };
  }
  const sets = setScores.map((s) => ({ a: num(s?.a), b: num(s?.b) }));
  for (const [i, set] of sets.entries()) {
    if (set.a < 0 || set.b < 0) return { error: `Set ${i + 1} scores cannot be negative` };
    if (set.a === set.b) return { error: `Set ${i + 1} is tied` };
  }
  const wins = setWins(sets);
  if (Math.max(wins.a, wins.b) < rules.setsToWin) {
    return { error: `A team must win ${rules.setsToWin} sets` };
  }
  if (wins.a === wins.b) return { error: "Match is tied" };
  // Extra sets after the match was already decided are not allowed.
  let running = { a: 0, b: 0 };
  for (const [i, set] of sets.entries()) {
    if (Math.max(running.a, running.b) >= rules.setsToWin) {
      return { error: `Set ${i + 1} was played after the match was already decided` };
    }
    if (set.a > set.b) running.a += 1;
    else running.b += 1;
  }
  return { scoreA: wins.a, scoreB: wins.b, winnerSide: wins.a > wins.b ? "A" : "B" };
}

export function playoffWinnerChangeWarning(
  match: OutcomeMatch,
  nextWinnerTeamId: string | null,
  laterMatches: OutcomeMatch[]
): string | null {
  if (match.phase !== "PLAYOFF") return null;
  const previous = match.winnerTeamId ?? null;
  if (!previous || previous === nextWinnerTeamId) return null;
  const affected = laterMatches.filter(
    (m) => m.teamAId === previous || m.teamBId === previous
  );
  if (!affected.length) return null;
  return "Changing this winner may leave later playoff matches with the previous winner. Those later matches will not be rewritten automatically.";
}

export function matchOutcomeLabel(match: { status?: string; outcome?: string | null }) {
  if (match.status === "CANCELLED" || match.outcome === "CANCELLED") return "Cancelled";
  if (match.outcome === "FORFEIT") return "Forfeit";
  if (match.outcome === "RETIREMENT") return "Retirement";
  return null;
}

export function isClosedMatchStatus(status?: string | null) {
  return status === "COMPLETED" || status === "CANCELLED";
}
