import { setsEngine } from "./sets";
import type { EngineRef, EngineSummary, ScoringEngine } from "./types";

export type * from "./types";

/** Every scoring engine shipped in code. */
const engines: readonly ScoringEngine[] = [setsEngine];

const SCORING_SETUP_CODE = "SCORING_SETUP";

/** A missing or unusable engine, tracker, or tracker settings. */
export class ScoringSetupError extends Error {
  readonly code = SCORING_SETUP_CODE;
  constructor(message: string, readonly status = 409) {
    super(message);
    this.name = "ScoringSetupError";
  }
}

export function isScoringSetupError(err: unknown): err is ScoringSetupError {
  return (err as { code?: unknown } | null)?.code === SCORING_SETUP_CODE;
}

export function readEngineRef(raw: unknown): EngineRef | null {
  const r = raw as Partial<EngineRef> | null | undefined;
  if (!r || typeof r !== "object" || typeof r.id !== "string" || !r.id || typeof r.version !== "number") return null;
  return { id: r.id, version: r.version };
}

/** The engine a stored reference names. There is no default. */
export function requireEngine(raw: unknown): ScoringEngine {
  if (raw == null) throw new ScoringSetupError("This tournament has no scoring engine, so it can't be scored.");
  const ref = readEngineRef(raw);
  if (!ref) throw new ScoringSetupError("This tournament's scoring engine is invalid, so it can't be scored.");
  const engine = engines.find((e) => e.id === ref.id && e.version === ref.version);
  if (!engine) throw new ScoringSetupError(`Unknown scoring engine "${ref.id}" version ${ref.version}.`);
  return engine;
}

export function findEngine(raw: unknown): { engine: ScoringEngine; error: null } | { engine: null; error: string } {
  try {
    return { engine: requireEngine(raw), error: null };
  } catch (err) {
    return { engine: null, error: (err as Error).message };
  }
}

export function engineRefOf(engine: EngineRef): EngineRef {
  return { id: engine.id, version: engine.version };
}

export function engineSummary(engine: ScoringEngine): EngineSummary {
  return { ...engineRefOf(engine), name: engine.name, description: engine.description };
}

export const SCORING_HELP = {
  title: "How scoring works",
  points: [
    "A scoring engine is the logic that decides how matches are won and how standings are calculated.",
    "A tracker adds one sport's stats and rules on top of an engine.",
    "To reuse an existing engine for another sport, use Add tracker in the tracker app's settings.",
    "A sport scored in a different way, such as soccer, needs a developer to build a new engine.",
  ],
};
