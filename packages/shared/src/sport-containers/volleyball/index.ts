import {
  DEFAULT_TRACKER_COLORS,
  DEFAULT_TRACKER_LAYOUT,
  type SetRules,
  type StatCategory,
  type TrackerColors,
  type TrackerConfig,
  type TrackerStat,
} from "../../tracker-config";
import { SETS_ENGINE } from "../../engines/sets";
import type { SportContainer } from "../types";

const STARTING_RULES: SetRules = {
  totalSets: 3,
  setsToWin: 2,
  pointsToWinSet: 25,
  pointsToWinDecidingSet: 15,
  winBy: 2,
};

const VOLLEYBALL_STAT_KEYS: { key: string; label: string; shortLabel: string; displayCategory: StatCategory; aggregateField: string; defaultLeaderboardPoints: number }[] = [
  {
    key: "serve_ace",
    label: "Ace",
    shortLabel: "Ace",
    displayCategory: "positive_points",
    aggregateField: "aces",
    defaultLeaderboardPoints: 3,
  },
  {
    key: "serve_error",
    label: "Serve Error",
    shortLabel: "SrvErr",
    displayCategory: "negative",
    aggregateField: "serveErrors",
    defaultLeaderboardPoints: -1,
  },
  {
    key: "receive",
    label: "Receive",
    shortLabel: "Rcv",
    displayCategory: "positive",
    aggregateField: "receives",
    defaultLeaderboardPoints: 1,
  },
  {
    key: "receive_error",
    label: "Receive Error",
    shortLabel: "RcvErr",
    displayCategory: "negative",
    aggregateField: "receiveErrors",
    defaultLeaderboardPoints: -1,
  },
  {
    key: "set_assist",
    label: "Set (Assist)",
    shortLabel: "Set",
    displayCategory: "positive",
    aggregateField: "assists",
    defaultLeaderboardPoints: 1,
  },
  {
    key: "attack_attempt",
    label: "Attack Attempt",
    shortLabel: "Att",
    displayCategory: "positive",
    aggregateField: "attempts",
    defaultLeaderboardPoints: 0,
  },
  {
    key: "attack_kill",
    label: "Kill",
    shortLabel: "Kill",
    displayCategory: "positive_points",
    aggregateField: "kills",
    defaultLeaderboardPoints: 2,
  },
  {
    key: "attack_error",
    label: "Attack Error",
    shortLabel: "AtkErr",
    displayCategory: "negative",
    aggregateField: "attackErrors",
    defaultLeaderboardPoints: -1,
  },
  {
    key: "block_point",
    label: "Block",
    shortLabel: "Blk",
    displayCategory: "positive_points",
    aggregateField: "blocks",
    defaultLeaderboardPoints: 2,
  },
  {
    key: "dump",
    label: "Dump",
    shortLabel: "Dump",
    displayCategory: "positive_points",
    aggregateField: "dumps",
    defaultLeaderboardPoints: 2,
  },
  {
    key: "dig",
    label: "Dig",
    shortLabel: "Dig",
    displayCategory: "positive",
    aggregateField: "digs",
    defaultLeaderboardPoints: 1,
  },
];

/** Fantasy default for the Generic Fault custom volleyball stat. Template copies only. */
export const GENERIC_FAULT_TEMPLATE_POINTS = -1;

export function isGenericFaultStat(stat: Pick<TrackerStat, "key" | "label">): boolean {
  const label = stat.label.trim().toLowerCase();
  return label === "generic fault" || stat.key === "generic_fault";
}

/**
 * Set Generic Fault to the template default of -1.
 * Call this only when writing a sport template. Do not run it on load or on
 * tournament snapshots — existing tournaments and July keep their copied points.
 */
export function applyGenericFaultTemplateDefault(config: TrackerConfig): {
  config: TrackerConfig;
  changed: boolean;
} {
  if (config.sport !== "volleyball") return { config, changed: false };
  let changed = false;
  const stats = config.stats.map((stat) => {
    if (!isGenericFaultStat(stat) || stat.points === GENERIC_FAULT_TEMPLATE_POINTS) return stat;
    changed = true;
    return { ...stat, points: GENERIC_FAULT_TEMPLATE_POINTS };
  });
  return { config: changed ? { ...config, stats } : config, changed };
}

export function defaultVolleyballTrackerConfig(): TrackerConfig {
  return {
    sport: "volleyball",
    stats: VOLLEYBALL_STAT_KEYS.map((s, i) => ({
      key: s.key,
      label: s.label,
      shortLabel: s.shortLabel,
      category: s.displayCategory,
      points: s.defaultLeaderboardPoints,
      showInTracker: true,
      showInLeaderboard: true,
      requiresPlayer: true,
      aggregateField: s.aggregateField,
      enabled: true,
      order: i,
    })),
    colors: { ...DEFAULT_TRACKER_COLORS },
    layout: { ...DEFAULT_TRACKER_LAYOUT },
    setRules: { ...STARTING_RULES },
  };
}

const POSITIVE_POINTS_STAT_KEYS = new Set(["serve_ace", "attack_kill", "block_point", "dump"]);

/**
 * Ensure volleyball configs have the positive_points category wired for Ace/Kill/Block/Dump.
 * Safe to run on every load; returns { config, changed }.
 */
function ensureVolleyballPositivePointsDefaults(config: TrackerConfig): {
  config: TrackerConfig;
  changed: boolean;
} {
  if (config.sport !== "volleyball") return { config, changed: false };

  let changed = false;
  const colors: TrackerColors = {
    ...DEFAULT_TRACKER_COLORS,
    ...config.colors,
    positive_points: config.colors.positive_points || DEFAULT_TRACKER_COLORS.positive_points,
  };
  if (config.colors.positive_points !== colors.positive_points) changed = true;

  let stats = config.stats.map((s) => {
    if (POSITIVE_POINTS_STAT_KEYS.has(s.key) && s.category !== "positive_points") {
      changed = true;
      return { ...s, category: "positive_points" as StatCategory };
    }
    return s;
  });

  if (!stats.some((s) => s.key === "dump")) {
    const block = stats.find((s) => s.key === "block_point");
    const insertAt = block ? (block.order ?? 0) + 1 : stats.length;
    stats = [
      ...stats.map((s) =>
        (s.order ?? 0) >= insertAt ? { ...s, order: (s.order ?? 0) + 1 } : s
      ),
      {
        key: "dump",
        label: "Dump",
        shortLabel: "Dump",
        category: "positive_points" as StatCategory,
        points: 2,
        showInTracker: true,
        showInLeaderboard: true,
        requiresPlayer: true,
        aggregateField: "dumps",
        enabled: true,
        order: insertAt,
      },
    ];
    changed = true;
  }

  return {
    config: changed ? { ...config, colors, stats } : { ...config, colors },
    changed,
  };
}

export const volleyballContainer: SportContainer = {
  id: "volleyball.v1",
  sport: "volleyball",
  name: "Volleyball",
  version: "v1",
  entrypoint: "volleyball/v1",
  engine: SETS_ENGINE,
  defaultConfig: defaultVolleyballTrackerConfig,
  migrateConfig: ensureVolleyballPositivePointsDefaults,
};
