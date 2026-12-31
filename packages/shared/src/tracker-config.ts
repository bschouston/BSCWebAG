import { z } from "zod";
import type { StatOutcome } from "./stat-keys";

/**
 * Per-sport tracker template, stored in Firestore at `trackerConfigs/{sport}`.
 * Creating or converting a tournament copies it to
 * `tournaments/{id}/settings/tracker`. Scoring, tablets, leaderboards, and
 * Fantasy read that tournament copy.
 *
 * Starting values for each sport live in sport-containers/*.
 */

/**
 * Stat category drives both the button color and the score outcome:
 * - positive          (blue)   — good play, no rally point
 * - positive_points   (green)  — scoring play for Points column (+1), no auto rally
 * - positive_scoring  (green)  — legacy; collapsed by manual-scoring policy
 * - negative          (yellow) — bad play, no rally point
 * - negative_scoring  (red)    — legacy; collapsed by manual-scoring policy
 */
export const StatCategorySchema = z.enum([
  "positive",
  "positive_points",
  "positive_scoring",
  "negative",
  "negative_scoring",
]);
export type StatCategory = z.infer<typeof StatCategorySchema>;

/** Live categories after the older scoring aliases are folded in. */
export type CanonicalStatCategory = "positive" | "positive_points" | "negative";

export function canonicalStatCategory(category: StatCategory): CanonicalStatCategory {
  if (category === "positive_scoring") return "positive_points";
  if (category === "negative_scoring") return "negative";
  return category;
}

export const TrackerStatSchema = z.object({
  /** Stable stat_key stored on every play entry. Immutable after creation. */
  key: z.string().min(1),
  label: z.string().min(1),
  shortLabel: z.string().min(1),
  category: StatCategorySchema,
  /** Fantasy point weight for this stat. */
  points: z.number(),
  /** When true, this stat appears on the capture page. */
  showInTracker: z.boolean().default(true),
  /** When true, this stat appears as a leaderboard column. Missing values copy showInTracker. */
  showInLeaderboard: z.boolean().optional(),
  /** When true, this stat counts toward Fantasy points. Missing values copy showInTracker. */
  countInFantasy: z.boolean().optional(),
  /** All capture stats are recorded per player. */
  requiresPlayer: z.boolean().default(true),
  /** Counter field incremented in playerStats aggregates. Immutable. */
  aggregateField: z.string().min(1),
  /** Retired stats stay for historical counts and are hidden from new capture. */
  enabled: z.boolean().default(true),
  /** Display order in the capture UI. */
  order: z.number().int(),
});
export type TrackerStat = z.infer<typeof TrackerStatSchema>;

/**
 * True when Fantasy points disagree with the category sign.
 * Zero points is allowed. Negative categories should be 0 or below;
 * positive and positive-points categories should be 0 or above.
 */
export function statHasSignMismatch(
  stat: Pick<TrackerStat, "category" | "points">
): boolean {
  if (!Number.isFinite(stat.points) || stat.points === 0) return false;
  const category = canonicalStatCategory(stat.category);
  if (category === "negative") return stat.points > 0;
  return stat.points < 0;
}

export function statSignMismatchMessage(
  stat: Pick<TrackerStat, "label" | "category" | "points">
): string {
  const category = canonicalStatCategory(stat.category);
  const label = stat.label.trim() || "This stat";
  const unit = Math.abs(stat.points) === 1 ? "point" : "points";
  if (category === "negative") {
    return `${label} is a negative stat with ${stat.points} Fantasy ${unit}. Saving is still allowed.`;
  }
  return `${label} is a positive stat with ${stat.points} Fantasy ${unit}. Saving is still allowed.`;
}

export function statSignMismatchMessages(
  stats: Array<Pick<TrackerStat, "label" | "category" | "points">>
): string[] {
  return stats.filter(statHasSignMismatch).map(statSignMismatchMessage);
}

export const TrackerColorsSchema = z.object({
  positive: z.string().min(1),
  positive_points: z.string().min(1).default("#22c55e"),
  positive_scoring: z.string().min(1),
  negative: z.string().min(1),
  negative_scoring: z.string().min(1),
});
export type TrackerColors = z.infer<typeof TrackerColorsSchema>;

export const TrackerLayoutSchema = z.object({
  /** Player grid columns on the capture page: 2 (2x3) or 3 (3x2). */
  playerGridColumns: z.union([z.literal(2), z.literal(3)]),
  /** "grid": player cards in a grid. "rows": one player per line, all stats across. */
  playerLayout: z.enum(["grid", "rows"]).default("grid"),
});
export type TrackerLayout = z.infer<typeof TrackerLayoutSchema>;
export type PlayerLayout = TrackerLayout["playerLayout"];

export const SetRulesSchema = z.object({
  totalSets: z.number().int().min(1),
  setsToWin: z.number().int().min(1),
  pointsToWinSet: z.number().int().min(1),
  pointsToWinDecidingSet: z.number().int().min(1),
  winBy: z.number().int().min(1),
  /** Optional hard stop. A set can end here even without the win-by margin. */
  pointCap: z.number().int().min(1).nullable().optional(),
  /** Optional hard stop for the deciding set. */
  decidingPointCap: z.number().int().min(1).nullable().optional(),
});
export type SetRules = z.infer<typeof SetRulesSchema>;

export const PhaseSetRulesSchema = z.object({
  pool: SetRulesSchema.optional(),
  playoff: SetRulesSchema.optional(),
});
export type PhaseSetRules = z.infer<typeof PhaseSetRulesSchema>;

export const TrackerConfigSchema = z.object({
  sport: z.string().min(1),
  stats: z.array(TrackerStatSchema),
  colors: TrackerColorsSchema,
  layout: TrackerLayoutSchema,
  /** Validated by the scoring engine that uses it. */
  setRules: SetRulesSchema.optional(),
  /** Pool or playoff rules that replace the tournament default for unstarted matches. */
  phaseSetRules: PhaseSetRulesSchema.optional(),
  updatedAt: z.string().optional(),
  updatedBy: z.string().optional(),
});
export type TrackerConfig = z.infer<typeof TrackerConfigSchema>;

export type MatchSetRuleSource = {
  phase?: string | null;
  status?: string | null;
  startedAt?: unknown;
  setRules?: SetRules | null;
};

function validSetRules(raw: unknown): SetRules | null {
  const parsed = SetRulesSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function matchHasStarted(match: MatchSetRuleSource): boolean {
  return match.status === "IN_PROGRESS" || match.status === "COMPLETED" || !!match.startedAt;
}

/** Pool or playoff rules, or the tournament default. */
export function resolvePhaseSetRules(config: TrackerConfig, phase?: string | null): SetRules {
  if (!config.setRules) throw new Error("Tracker settings are missing set rules.");
  const override = phase === "PLAYOFF" ? config.phaseSetRules?.playoff : config.phaseSetRules?.pool;
  return override ?? config.setRules;
}

/**
 * Rules used to score a match. Started matches keep the copy frozen at start.
 * Unstarted matches follow the current tournament or phase rules.
 */
export function setRulesForMatch(config: TrackerConfig, match: MatchSetRuleSource): SetRules {
  const frozen = validSetRules(match.setRules);
  if (frozen && matchHasStarted(match)) return frozen;
  return resolvePhaseSetRules(config, match.phase);
}

export function configForMatch(config: TrackerConfig, match: MatchSetRuleSource): TrackerConfig {
  return { ...config, setRules: setRulesForMatch(config, match) };
}

/** Persist the resolved rules if this started match does not already have a copy. */
export function frozenSetRulesPatch(
  match: MatchSetRuleSource,
  config: TrackerConfig
): { setRules: SetRules } | Record<string, never> {
  if (validSetRules(match.setRules) && matchHasStarted(match)) return {};
  return { setRules: resolvePhaseSetRules(config, match.phase) };
}

/** Pool rules used for standings labels. Standings count pool play only. */
export function standingsSetRules(config: TrackerConfig | null | undefined): SetRules | null {
  if (!config?.setRules) return null;
  return config.phaseSetRules?.pool ?? config.setRules;
}

export const DEFAULT_TRACKER_COLORS: TrackerColors = {
  positive: "#3b82f6",
  positive_points: "#22c55e",
  positive_scoring: "#22c55e",
  negative: "#eab308",
  negative_scoring: "#ef4444",
};

export const DEFAULT_TRACKER_LAYOUT: TrackerLayout = {
  playerGridColumns: 3,
  playerLayout: "grid",
};

export function categoryToOutcome(category: StatCategory): StatOutcome {
  if (category === "positive_scoring") return "point_for";
  if (category === "negative_scoring") return "point_against";
  return "none";
}

/** Green "positive points" taps (+1 to leaderboard Points / pointsScored). */
export function categoryCountsTowardPoints(category: StatCategory): boolean {
  return category === "positive_points" || category === "positive_scoring";
}

/** Slugify a label into a stable stat_key (e.g. "Net Touch" -> "net_touch"). */
export function statKeyFromLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Aggregate field for a newly created stat (suffixed to avoid collisions). */
export function aggregateFieldFromKey(key: string): string {
  const camel = key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
  return `${camel}Count`;
}

function combinedVisibility(stat: Pick<TrackerStat, "showInTracker">): boolean {
  return stat.showInTracker !== false;
}

/** Fill missing leaderboard and Fantasy switches from the old combined checkbox. */
export function normalizeTrackerConfig(config: TrackerConfig): {
  config: TrackerConfig;
  changed: boolean;
} {
  let changed = false;
  const stats = config.stats.map((s) => {
    const combined = combinedVisibility(s);
    const showInLeaderboard = s.showInLeaderboard ?? combined;
    const countInFantasy = s.countInFantasy ?? combined;
    if (s.showInLeaderboard === showInLeaderboard && s.countInFantasy === countInFantasy) return s;
    changed = true;
    return { ...s, showInLeaderboard, countInFantasy };
  });
  return { config: changed ? { ...config, stats } : config, changed };
}

/** Stats available for new capture. Retired stats stay hidden. */
export function isTrackerStatVisible(stat: Pick<TrackerStat, "enabled" | "showInTracker">): boolean {
  return stat.enabled && stat.showInTracker !== false;
}

/** Leaderboard columns keep retired stats so recorded counts stay visible. */
export function isLeaderboardStatVisible(
  stat: Pick<TrackerStat, "showInTracker" | "showInLeaderboard">
): boolean {
  return (stat.showInLeaderboard ?? combinedVisibility(stat)) !== false;
}

/** Fantasy totals keep retired stats so recorded counts still score. */
export function isFantasyStatCounted(
  stat: Pick<TrackerStat, "showInTracker" | "countInFantasy">
): boolean {
  return (stat.countInFantasy ?? combinedVisibility(stat)) !== false;
}

/** Resolve button / column color for a stat category. */
export function colorForStatCategory(
  colors: Partial<TrackerColors> | undefined,
  category: StatCategory
): string {
  const c = { ...DEFAULT_TRACKER_COLORS, ...colors };
  if (category === "positive_points" || category === "positive_scoring") {
    return c.positive_points || c.positive_scoring || DEFAULT_TRACKER_COLORS.positive_points;
  }
  if (category === "negative_scoring") {
    return c.negative_scoring || c.negative || DEFAULT_TRACKER_COLORS.negative;
  }
  if (category === "positive") return c.positive || DEFAULT_TRACKER_COLORS.positive;
  if (category === "negative") return c.negative || DEFAULT_TRACKER_COLORS.negative;
  return "#888888";
}

/** Stats rendered as buttons on the match capture page. */
export function trackerConfigCaptureStats(
  config: Pick<TrackerConfig, "stats">
): TrackerStat[] {
  return config.stats.filter(isTrackerStatVisible).sort((a, b) => a.order - b.order);
}

/** statKey -> leaderboard points map (visible stats only). */
export function trackerConfigWeights(config: Pick<TrackerConfig, "stats">): Record<string, number> {
  return Object.fromEntries(
    config.stats
      .filter(isFantasyStatCounted)
      .map((s) => [s.key, s.points])
  );
}

export type LeaderboardColumnDef = {
  field: string;
  label: string;
  category: StatCategory;
  color: string;
};

/** Counter columns for leaderboard tables (visible stats only, settings order). */
export function trackerConfigLeaderboardColumns(
  config: Pick<TrackerConfig, "stats" | "colors">
): LeaderboardColumnDef[] {
  return config.stats
    .filter(isLeaderboardStatVisible)
    .sort((a, b) => a.order - b.order)
    .map((s) => ({
      field: s.aggregateField,
      label: s.shortLabel,
      category: s.category,
      color: colorForStatCategory(config.colors, s.category),
    }));
}

/** Stats shown as leaderboard columns, including retired stats (settings order). */
export function trackerConfigLeaderboardStats(
  config: Pick<TrackerConfig, "stats">
): TrackerStat[] {
  return config.stats.filter(isLeaderboardStatVisible).sort((a, b) => a.order - b.order);
}

/** Stats that contribute Fantasy points, including retired stats (settings order). */
export function trackerConfigFantasyStats(
  config: Pick<TrackerConfig, "stats">
): TrackerStat[] {
  return config.stats.filter(isFantasyStatCounted).sort((a, b) => a.order - b.order);
}

/**
 * Total Fantasy Pts for a player. Only stats marked for Fantasy scoring
 * contribute (counter × Fantasy Pts weight), including retired stats.
 */
export function computeLeaderboardValue(
  playerStats: Record<string, unknown>,
  config: Pick<TrackerConfig, "stats">
): number {
  let total = 0;
  for (const stat of trackerConfigFantasyStats(config)) {
    const count = playerStats[stat.aggregateField];
    if (typeof count === "number") total += count * stat.points;
  }
  return total;
}

/** Sum of raw counts for stats shown on the leaderboard (ignores point weights). */
export function playerLeaderboardStatCount(
  playerStats: Record<string, unknown>,
  config: Pick<TrackerConfig, "stats">
): number {
  let total = 0;
  for (const stat of trackerConfigLeaderboardStats(config)) {
    const count = playerStats[stat.aggregateField];
    if (typeof count === "number" && count > 0) total += count;
  }
  return total;
}

/** True when a player has at least one recorded stat that appears on the leaderboard. */
export function playerHasLeaderboardActivity(
  playerStats: Record<string, unknown>,
  config: Pick<TrackerConfig, "stats">
): boolean {
  return playerLeaderboardStatCount(playerStats, config) > 0;
}

type PlayEntryLike = { playerId: string | null; statKey: string };
type PlayLike = { entries: PlayEntryLike[]; deleted?: boolean };

/**
 * Recompute player aggregate counters from play history using statKey → aggregateField.
 * Used to repair drift when config keys stay stable but counters get out of sync.
 */
export function aggregatePlayerStatsFromPlays(
  plays: PlayLike[],
  statsByKey: Map<string, Pick<TrackerStat, "aggregateField" | "category">>,
  playersById: Map<string, { teamId?: string | null; displayName?: string | null }>
): Map<string, Record<string, number>> {
  const totals = new Map<string, Record<string, number>>();

  for (const play of plays) {
    if (play.deleted) continue;
    for (const entry of play.entries ?? []) {
      if (!entry?.playerId || !entry?.statKey) continue;
      const stat = statsByKey.get(entry.statKey);
      if (!stat) continue;

      const row = totals.get(entry.playerId) ?? {};
      row[stat.aggregateField] = (row[stat.aggregateField] ?? 0) + 1;
      if (categoryCountsTowardPoints(stat.category)) {
        row.pointsScored = (row.pointsScored ?? 0) + 1;
      }
      totals.set(entry.playerId, row);
    }
  }

  // Ensure every rostered player referenced in plays has a row (even if empty).
  for (const [playerId, meta] of playersById) {
    if (!totals.has(playerId)) totals.set(playerId, {});
    void meta;
  }

  return totals;
}

/** statKey -> aggregateField map from a config (all stats, so history keeps resolving). */
export function trackerConfigAggregateFields(
  config: Pick<TrackerConfig, "stats">
): Record<string, string> {
  return Object.fromEntries(config.stats.map((s) => [s.key, s.aggregateField]));
}

/**
 * Resolve the score outcome for a
 * play from stat categories. Throws when entries mix for/against outcomes.
 */
export function derivePointToFromConfig(
  statKeys: string[],
  recordingTeam: "A" | "B",
  statsByKey: Map<string, TrackerStat>
): "A" | "B" | null {
  const outcomes = new Set<StatOutcome>();
  for (const key of statKeys) {
    const stat = statsByKey.get(key);
    if (!stat) throw new Error(`Unknown statKey: ${key}`);
    const outcome = categoryToOutcome(stat.category);
    if (outcome !== "none") outcomes.add(outcome);
  }
  if (outcomes.size === 0) return null;
  if (outcomes.size > 1) {
    throw new Error("A play cannot contain both point_for and point_against stats");
  }
  const other = recordingTeam === "A" ? "B" : "A";
  return outcomes.has("point_for") ? recordingTeam : other;
}

