import { z } from "zod";
import {
  PhaseSetRulesSchema,
  SetRulesSchema,
  StatCategorySchema,
  TrackerColorsSchema,
  TrackerLayoutSchema,
  aggregateFieldFromKey,
  statKeyFromLabel,
  type TrackerConfig,
  type TrackerStat,
} from "../tracker-config";
import type { ScoringEngine } from "../engines/types";

const StatInputSchema = z.object({
  key: z.string().optional(),
  label: z.string().min(1).max(40),
  shortLabel: z.string().min(1).max(12),
  category: StatCategorySchema,
  points: z.number().finite(),
  showInTracker: z.boolean(),
  showInLeaderboard: z.boolean().optional(),
  countInFantasy: z.boolean().optional(),
  enabled: z.boolean(),
});

export const TrackerSettingsUpdateSchema = z.object({
  stats: z.array(StatInputSchema).min(1).max(40).optional(),
  colors: TrackerColorsSchema.optional(),
  layout: TrackerLayoutSchema.optional(),
  setRules: SetRulesSchema.optional(),
  phaseSetRules: z
    .object({
      pool: SetRulesSchema.nullable().optional(),
      playoff: SetRulesSchema.nullable().optional(),
    })
    .optional(),
});

export type TrackerSettingsUpdate = z.infer<typeof TrackerSettingsUpdateSchema>;

export type TrackerSettingsWrite =
  | { ok: true; updates: Record<string, unknown> }
  | { ok: false; error: string };

/** Validates a settings patch against the current config and scoring engine. */
export function trackerSettingsUpdates(
  current: TrackerConfig,
  engine: ScoringEngine,
  body: TrackerSettingsUpdate
): TrackerSettingsWrite {
  const updates: Record<string, unknown> = {};

  if (body.stats) {
    const existingByKey = new Map(current.stats.map((s) => [s.key, s]));
    const usedKeys = new Set<string>();
    const nextStats: TrackerStat[] = [];

    for (const [i, input] of body.stats.entries()) {
      const existing = input.key ? existingByKey.get(input.key) : undefined;
      let key: string;
      let aggregateField: string;

      if (existing) {
        key = existing.key;
        aggregateField = existing.aggregateField;
      } else {
        if (statKeyFromLabel(input.label) === "opponent_error") {
          return { ok: false, error: "Opponent Error is no longer supported" };
        }
        const base = statKeyFromLabel(input.label);
        if (!base) {
          return { ok: false, error: `Cannot derive a stat key from label "${input.label}"` };
        }

        const disabledReuse = current.stats.find(
          (s) =>
            !s.enabled &&
            !usedKeys.has(s.key) &&
            !body.stats!.some((inp) => inp.key === s.key) &&
            (s.key === base || statKeyFromLabel(s.label) === base)
        );

        if (disabledReuse) {
          key = disabledReuse.key;
          aggregateField = disabledReuse.aggregateField;
        } else {
          key = base;
          let n = 2;
          while (usedKeys.has(key) || existingByKey.has(key)) key = `${base}_${n++}`;
          aggregateField = aggregateFieldFromKey(key);
        }
      }

      if (usedKeys.has(key)) return { ok: false, error: `Duplicate stat: ${key}` };
      usedKeys.add(key);

      let category = input.category;
      if (category === "positive_scoring") category = "positive_points";
      if (category === "negative_scoring") category = "negative";
      if (category !== "positive" && category !== "positive_points" && category !== "negative") {
        return { ok: false, error: "Category must be positive, positive points, or negative" };
      }

      nextStats.push({
        key,
        label: input.label,
        shortLabel: input.shortLabel,
        category,
        points: input.points,
        showInTracker: input.showInTracker,
        showInLeaderboard: input.showInLeaderboard ?? existing?.showInLeaderboard ?? input.showInTracker,
        countInFantasy: input.countInFantasy ?? existing?.countInFantasy ?? input.showInTracker,
        requiresPlayer: true,
        aggregateField,
        enabled: input.enabled,
        order: i,
      });
    }

    for (const stat of current.stats) {
      if (!usedKeys.has(stat.key)) {
        nextStats.push({ ...stat, enabled: false, order: nextStats.length });
      }
    }

    if (!nextStats.some((s) => s.enabled)) {
      return { ok: false, error: "At least one stat must remain enabled" };
    }
    if (!nextStats.some((s) => s.enabled && s.showInTracker !== false)) {
      return { ok: false, error: "At least one stat must remain visible in the tracker" };
    }
    updates.stats = nextStats;
  }

  if (body.colors) updates.colors = body.colors;
  if (body.layout) updates.layout = body.layout;
  if (body.setRules) {
    const problem = engine.validateRules({ ...current, setRules: body.setRules });
    if (problem) return { ok: false, error: problem };
    updates.setRules = body.setRules;
  }

  if (body.phaseSetRules) {
    const nextPhase = { ...(current.phaseSetRules ?? {}) };
    for (const phase of ["pool", "playoff"] as const) {
      const value = body.phaseSetRules[phase];
      if (value === undefined) continue;
      if (value === null) {
        delete nextPhase[phase];
        continue;
      }
      const problem = engine.validateRules({ ...current, setRules: value, phaseSetRules: undefined });
      if (problem) return { ok: false, error: problem };
      nextPhase[phase] = value;
    }
    const parsed = PhaseSetRulesSchema.safeParse(nextPhase);
    if (!parsed.success) return { ok: false, error: "Phase set rules are invalid" };
    updates.phaseSetRules = parsed.data;
  }

  if (Object.keys(updates).length === 0) return { ok: false, error: "No valid fields to update" };
  return { ok: true, updates };
}
