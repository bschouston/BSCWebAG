import { requireEngine } from "./engines";
import type { EngineMatch, StandingsColumn, StandingsCriterion, StandingsRow, TeamTotals } from "./engines/types";
import type { StandingsPoints } from "./standings-config";

export type StandingsTeamInput = {
  id: string;
  name: string;
};

/** Team row with optional division for standings scope filtering. */
export type StandingsTeamWithDivision = StandingsTeamInput & {
  divisionId?: string | null;
};

export type StandingsScope =
  | { type: "all" }
  | { type: "unassigned" }
  | { type: "division"; divisionId: string };

/** Filter teams for All / Unassigned / a specific division before ranking. */
export function filterTeamsForStandingsScope<T extends StandingsTeamWithDivision>(
  teams: T[],
  scope: StandingsScope
): T[] {
  if (scope.type === "all") return teams;
  if (scope.type === "unassigned") {
    return teams.filter((t) => !t.divisionId);
  }
  return teams.filter((t) => t.divisionId === scope.divisionId);
}

export function addTeamTotals(into: TeamTotals, add: TeamTotals): TeamTotals {
  for (const [key, value] of Object.entries(add)) into[key] = (into[key] ?? 0) + value;
  return into;
}

/** Standings count pool play only, including cross-division games. */
export function countsTowardStandings(match: Pick<EngineMatch, "phase" | "status">): boolean {
  return match.phase !== "PLAYOFF" && match.status !== "CANCELLED";
}

export function formatStandingsValue(column: Pick<StandingsColumn, "signed">, value: number): string {
  return `${column.signed && value > 0 ? "+" : ""}${value}`;
}

type Ctx = { matches: EngineMatch[]; points: StandingsPoints };

/** Sort by the first criterion, then break ties within each group with the next. */
function sortByCriteria(rows: StandingsRow[], criteria: StandingsCriterion[], ctx: Ctx): StandingsRow[] {
  let groups: StandingsRow[][] = [rows];
  for (const criterion of criteria) {
    const next: StandingsRow[][] = [];
    for (const group of groups) {
      if (group.length <= 1) {
        next.push(group);
        continue;
      }
      const cmp = (a: StandingsRow, b: StandingsRow) => criterion.compare(a, b, { ...ctx, group });
      const sorted = [...group].sort(cmp);
      let bucket = [sorted[0]];
      for (let i = 1; i < sorted.length; i++) {
        if (cmp(sorted[i], sorted[i - 1]) === 0) bucket.push(sorted[i]);
        else {
          next.push(bucket);
          bucket = [sorted[i]];
        }
      }
      next.push(bucket);
    }
    groups = next;
  }
  return groups.flat();
}

function applyManualOrder(rows: StandingsRow[], manualOrder: string[]): StandingsRow[] {
  const byId = new Map(rows.map((r) => [r.teamId, r]));
  const ordered: StandingsRow[] = [];
  const seen = new Set<string>();
  for (const id of manualOrder) {
    const row = byId.get(id);
    if (row && !seen.has(id)) {
      ordered.push(row);
      seen.add(id);
    }
  }
  for (const row of rows) if (!seen.has(row.teamId)) ordered.push(row);
  return ordered;
}

export type BuildStandingsInput = {
  /** The engine stored on the tournament. */
  engine: unknown;
  teams: StandingsTeamWithDivision[];
  matches: EngineMatch[];
  config?: unknown;
  scope?: StandingsScope;
};

/**
 * The one standings table used by admin, playoff seeding, the public page and
 * archives. An active custom order wins in every scope.
 */
export function buildStandings(input: BuildStandingsInput): StandingsRow[] {
  const engine = requireEngine(input.engine);
  const rules = engine.standings;
  const config = rules.resolveConfig(input.config);
  const matches = input.matches
    .filter(countsTowardStandings)
    .map((m) => (m.status === "COMPLETED" ? { ...m, winnerTeamId: engine.resolveWinner(m) } : m));

  const totals = new Map<string, TeamTotals>();
  for (const m of matches) {
    for (const [teamId, add] of Object.entries(engine.matchTotals(m))) {
      totals.set(teamId, addTeamTotals(totals.get(teamId) ?? engine.emptyTotals(), add));
    }
  }

  const rows = filterTeamsForStandingsScope(input.teams, input.scope ?? { type: "all" }).map((t) =>
    rules.buildRow(t, totals.get(t.id) ?? engine.emptyTotals(), matches, config.points)
  );
  const criteria = config.sortCriteria.map((id) => rules.criteria.find((c) => c.id === id)!);
  const ranked = sortByCriteria(rows, criteria, { matches, points: config.points });
  return config.manualOrder?.length ? applyManualOrder(ranked, config.manualOrder) : ranked;
}
