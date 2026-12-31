import type { TrackerConfig } from "../tracker-config";
import type { StatTrackerId } from "../stat-tracker";
import type { EngineRef } from "../engines/types";

/**
 * Code package for a sport: the scoring engine it uses and the settings a new
 * tracker starts with. Tournament data stays under each tournament doc.
 */
export type SportContainer = {
  id: StatTrackerId;
  sport: string;
  name: string;
  version: string;
  /** Soft routing hint for future sport-specific UI modules. */
  entrypoint: string;
  engine: EngineRef;
  /** Starting settings, used only when a tracker is created. */
  defaultConfig: () => TrackerConfig;
  /** Upgrades older saved settings for this sport. */
  migrateConfig?: (config: TrackerConfig) => { config: TrackerConfig; changed: boolean };
};
