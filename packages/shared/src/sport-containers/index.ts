import type { StatTrackerId } from "../stat-tracker";
import { normalizeTrackerConfig, TrackerConfigSchema, type TrackerConfig } from "../tracker-config";
import { findEngine, ScoringSetupError } from "../engines";
import type { EngineRef, ScoringEngine } from "../engines/types";
import type { SportContainer } from "./types";
import { volleyballContainer } from "./volleyball";

/** All sport modules shipped in code. */
export const sportContainers: readonly SportContainer[] = [volleyballContainer];

export type { SportContainer } from "./types";
export {
  GENERIC_FAULT_TEMPLATE_POINTS,
  applyGenericFaultTemplateDefault,
  isGenericFaultStat,
} from "./volleyball";

/** Firestore registry doc under `sportTrackers/{id}`. */
export type SportTrackerRegistryEntry = {
  id: StatTrackerId;
  /** Firestore trackerConfigs/{sport} doc id + settings route. */
  sport: string;
  name: string;
  version: string;
  /** Which code module powers this tracker (`SportContainer.sport`). */
  containerType: string;
  entrypoint: string;
  createdAt?: string;
  createdBy?: string;
};

export function listSportContainers(): readonly SportContainer[] {
  return sportContainers;
}

/** Distinct container modules (templates you can create trackers from). */
export function listSportContainerSports(): SportContainer[] {
  return [...new Map(sportContainers.map((c) => [c.sport, c])).values()];
}

export function tryGetContainerModule(containerType: string): SportContainer | null {
  return sportContainers.find((c) => c.sport === containerType) ?? null;
}

/** The engine a registered tracker uses, declared by its sport module. */
export function engineForTracker(entry: Pick<SportTrackerRegistryEntry, "id" | "containerType">): ScoringEngine {
  const module = tryGetContainerModule(String(entry.containerType ?? ""));
  if (!module) throw new ScoringSetupError(`Tracker "${entry.id}" uses an unknown scoring type.`);
  return engineForModule(module);
}

export function engineForModule(module: { id: string; engine?: EngineRef | null }): ScoringEngine {
  if (!module.engine) throw new ScoringSetupError(`"${module.id}" declares no scoring engine.`);
  const found = findEngine(module.engine);
  if (!found.engine) throw new ScoringSetupError(found.error);
  return found.engine;
}

/** Validate stored tracker settings. Nothing is filled in for missing settings. */
export function parseTrackerConfig(
  raw: unknown,
  engine: ScoringEngine,
  module: SportContainer | null
): { config: TrackerConfig; changed: boolean } {
  const parsed = TrackerConfigSchema.safeParse(raw);
  if (!parsed.success) throw new ScoringSetupError("Tracker settings are incomplete or invalid.");
  const a = engine.normalizeConfig(parsed.data);
  const b = module?.migrateConfig ? module.migrateConfig(a.config) : { config: a.config, changed: false };
  const c = normalizeTrackerConfig(b.config);
  const problem = engine.validateRules(c.config);
  if (problem) throw new ScoringSetupError(problem);
  return { config: c.config, changed: a.changed || b.changed || c.changed };
}

const SPORT_SLUG_RE = /^[a-z][a-z0-9_]{0,31}$/;

export function normalizeSportSlug(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function isValidSportSlug(sport: string): boolean {
  return SPORT_SLUG_RE.test(sport);
}

export function buildStatTrackerId(sport: string, version: string): string {
  return `${sport}.${version}`;
}
