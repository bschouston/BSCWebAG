import type { z } from "zod";
import type { SetRules, TrackerConfig, TrackerStat } from "../tracker-config";
import type { StandingsConfig, StandingsPoints } from "../standings-config";

/** Stored on each tournament as `engine`. */
export type EngineRef = { id: string; version: number };

export type EngineSummary = EngineRef & { name: string; description: string };

export type Side = "A" | "B";
export type PeriodScore = { a: number; b: number };

/** The fields of a match document an engine may read. */
export type EngineMatch = {
  status?: string;
  phase?: string | null;
  teamAId?: string | null;
  teamBId?: string | null;
  winnerTeamId?: string | null;
  scoreA?: number;
  scoreB?: number;
  currentSet?: number;
  setScores?: PeriodScore[] | null;
  playSeq?: number;
  startedAt?: unknown;
  /** Frozen copy of the set rules this match started with. */
  setRules?: SetRules | null;
};

export type EnginePlay = {
  pointTo?: string | null;
  kind?: string | null;
  delta?: number | null;
  setNumber?: number | null;
};

export type TeamTotals = Record<string, number>;

export type EngineFailure = { ok: false; status: 400 | 409; error: string };

export type ScoreChange = {
  ok: true;
  /** Fields to write on the match document. */
  updates: Record<string, unknown>;
  /** The match as it will be stored. */
  next: EngineMatch;
  /** The edited side's score in that period. */
  points: number;
};

export type MatchAction = "start" | "end_set" | "complete";

export type ActionResult = {
  ok: true;
  /** Null when nothing needs to change. */
  updates: Record<string, unknown> | null;
  next: EngineMatch;
  /** What the caller reports back. */
  result: Record<string, unknown>;
  completed?: boolean;
};

export type StandingsRow = { teamId: string; name: string; values: Record<string, number> };

export type StandingsColumn = {
  key: string;
  label: string;
  description: string;
  hint?: string;
  signed?: boolean;
  emphasis?: boolean;
};

export type PublicStandingsColumn = {
  key: string;
  label: string;
  hint?: string;
  emphasis?: boolean;
  format: (row: StandingsRow) => string;
};

export type StandingsCriterion = {
  id: string;
  label: string;
  compare: (
    a: StandingsRow,
    b: StandingsRow,
    ctx: { group: StandingsRow[]; matches: EngineMatch[]; points: StandingsPoints }
  ) => number;
};

export type EngineStandings = {
  pointsHelp: string;
  pointFields: readonly { key: string; label: string }[];
  criteria: readonly StandingsCriterion[];
  columns: readonly StandingsColumn[];
  publicColumns: readonly PublicStandingsColumn[];
  configSchema: z.ZodType<StandingsConfig>;
  defaultConfig: () => StandingsConfig;
  /** Fills in partial or older saved settings. */
  resolveConfig: (raw: unknown) => StandingsConfig;
  /** Matches arrive with winners already resolved. */
  buildRow: (
    team: { id: string; name: string },
    totals: TeamTotals,
    matches: EngineMatch[],
    points: StandingsPoints
  ) => StandingsRow;
};

export type SimulatedPlay = {
  seq: number;
  teamKey: Side;
  setNumber: number;
  entries: { playerId: string; statKey: string }[];
  kind: "score_adjust" | "stat";
  delta?: number;
  pointTo: Side | null;
};

export type LiveMatchState = {
  periods: number;
  /** The live period has reached its target score. */
  periodTargetReached: boolean;
  /** Ending the live period would decide the match. */
  periodDecidesMatch: boolean;
  /** Why the match can't be ended yet, or null. */
  completeBlock: string | null;
};

export type ScoringEngine = EngineSummary & {
  labels: { period: string; periodsWon: string; location: string };
  /** Labels for each stored team total. */
  teamTotalLabels: Readonly<Record<string, string>>;

  validateRules: (config: TrackerConfig) => string | null;
  /** Applies the engine's scoring policy to stat categories. */
  normalizeConfig: (config: TrackerConfig) => { config: TrackerConfig; changed: boolean };
  describeRules: (config: TrackerConfig) => { label: string; value: string | number }[];
  backupRules: (config: TrackerConfig) => Record<string, unknown>;

  /** Score fields of an unplayed match. */
  emptyMatch: () => Record<string, unknown>;
  periods: (match: EngineMatch) => PeriodScore[];
  currentPeriod: (match: EngineMatch) => number;
  /** True for finished periods and finished matches. */
  isPeriodClosed: (match: EngineMatch, period: number) => boolean;
  /** True only for the period still being played. */
  isLivePeriod: (match: EngineMatch, period: number) => boolean;

  pointForPlay: (statKeys: string[], side: Side, stats: Map<string, TrackerStat>) => Side | null;
  playDelta: (play: EnginePlay) => number;
  adjustScore: (
    match: EngineMatch,
    change: { period: number; side: Side; delta: number; clamp?: boolean }
  ) => ScoreChange | EngineFailure;
  applyAction: (match: EngineMatch, action: MatchAction, config: TrackerConfig) => ActionResult | EngineFailure;
  liveState: (match: EngineMatch, config: TrackerConfig) => LiveMatchState;

  /** Stored winner, or the one the score implies. Null when undecidable. */
  resolveWinner: (match: EngineMatch) => string | null;
  emptyTotals: () => TeamTotals;
  /** What one match adds to each team's totals. */
  matchTotals: (match: EngineMatch) => Record<string, TeamTotals>;

  standings: EngineStandings;
  /** Standings labels for this tournament's pool format. */
  standingsView: (config: TrackerConfig | null | undefined) => EngineStandings;

  simulate: (
    config: TrackerConfig,
    input: { rosterA: string[]; rosterB: string[]; statKeys: string[]; teamAId: string; teamBId: string; random: () => number }
  ) => { plays: SimulatedPlay[]; match: Record<string, unknown>; scoreA: number; scoreB: number; winnerTeamId: string };
};
