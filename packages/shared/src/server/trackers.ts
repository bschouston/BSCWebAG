import type { DocumentData, DocumentSnapshot, Firestore } from "firebase-admin/firestore";
import { engineRefOf, engineSummary, isScoringSetupError, requireEngine, ScoringSetupError } from "../engines";
import type { EngineSummary, ScoringEngine } from "../engines/types";
import { MISSING_STAT_TRACKER_MESSAGE, readStatTrackerId } from "../missing-stat-tracker";
import {
  buildStatTrackerId,
  engineForModule,
  engineForTracker,
  isValidSportSlug,
  listSportContainers,
  normalizeSportSlug,
  parseTrackerConfig,
  tryGetContainerModule,
  type SportContainer,
  type SportTrackerRegistryEntry,
} from "../sport-containers";
import { assertSnapshotWritable, isTournamentReadOnlyError, tournamentReadOnlyResponse, type TournamentWriteCapability } from "../tournament-guard";
import type { TrackerConfig, TrackerStat } from "../tracker-config";

const registry = (db: Firestore) => db.collection("sportTrackers");
export const trackerConfigRef = (db: Firestore, sport: string) => db.collection("trackerConfigs").doc(sport);
export const tournamentTrackerSettingsRef = (db: Firestore, tournamentId: string) =>
  db.collection("tournaments").doc(tournamentId).collection("settings").doc("tracker");

export const MISSING_TOURNAMENT_SETTINGS_MESSAGE =
  "This tournament has no saved tracker settings.";

/** Snapshot written onto a tournament at create or convert. */
export function tournamentTrackerSettingsDoc(config: TrackerConfig) {
  return {
    sport: config.sport,
    stats: config.stats,
    colors: config.colors,
    layout: config.layout,
    ...(config.setRules ? { setRules: config.setRules } : {}),
    ...(config.phaseSetRules ? { phaseSetRules: config.phaseSetRules } : {}),
  };
}
const entryOf = (d: DocumentSnapshot) => ({ ...d.data(), id: d.id }) as SportTrackerRegistryEntry;

/** A response for expected refusals, or null for anything else. */
export function scoringErrorResponse(err: unknown): Response | null {
  if (isTournamentReadOnlyError(err)) return tournamentReadOnlyResponse(err);
  if (isScoringSetupError(err)) return Response.json({ error: err.message }, { status: err.status });
  return null;
}

/** The only place settings are created: together with a new tracker. */
async function addTracker(db: Firestore, entry: SportTrackerRegistryEntry, module: SportContainer) {
  engineForModule(module);
  const cfgRef = trackerConfigRef(db, entry.sport);
  await db.runTransaction(async (t) => {
    const [existing, cfg] = await Promise.all([t.get(registry(db).doc(entry.id)), t.get(cfgRef)]);
    if (existing.exists) throw new Error(`Tracker "${entry.id}" already exists`);
    t.set(registry(db).doc(entry.id), entry);
    if (!cfg.exists) t.set(cfgRef, { ...module.defaultConfig(), sport: entry.sport, updatedAt: entry.createdAt });
  });
}

/** Registers each built-in sport module once. */
export async function registerBuiltInTrackers(db: Firestore): Promise<void> {
  for (const m of listSportContainers()) {
    if ((await registry(db).doc(m.id).get()).exists) continue;
    try {
      await addTracker(
        db,
        { id: m.id, sport: m.sport, name: m.name, version: m.version, containerType: m.sport, entrypoint: m.entrypoint, createdAt: new Date().toISOString(), createdBy: "system" },
        m
      );
    } catch (err) {
      if (!(await registry(db).doc(m.id).get()).exists) throw err;
    }
  }
}

export async function listRegisteredTrackers(db: Firestore): Promise<(SportTrackerRegistryEntry & { engine: EngineSummary | null })[]> {
  await registerBuiltInTrackers(db);
  const snap = await registry(db).orderBy("name", "asc").get();
  return snap.docs.map((d) => {
    const entry = entryOf(d);
    try {
      return { ...entry, engine: engineSummary(engineForTracker(entry)) };
    } catch {
      return { ...entry, engine: null };
    }
  });
}

export async function getRegisteredTracker(db: Firestore, id: string): Promise<SportTrackerRegistryEntry | null> {
  const snap = await registry(db).doc(id).get();
  return snap.exists ? entryOf(snap) : null;
}

export async function findRegisteredTrackerBySport(db: Firestore, sport: string): Promise<SportTrackerRegistryEntry | null> {
  const snap = await registry(db).where("sport", "==", sport).limit(1).get();
  return snap.empty ? null : entryOf(snap.docs[0]);
}

export async function createSportTracker(
  db: Firestore,
  input: { containerType: string; name: string; sport?: string; version?: string; createdBy: string }
): Promise<SportTrackerRegistryEntry> {
  const module = tryGetContainerModule(input.containerType);
  if (!module) throw new Error(`Unknown scoring type "${input.containerType}".`);
  const name = String(input.name ?? "").trim();
  if (!name) throw new Error("Name is required");
  const sport = normalizeSportSlug(input.sport || module.sport);
  if (!isValidSportSlug(sport)) {
    throw new Error("Sport slug must start with a letter and use only lowercase letters, numbers, and underscores (max 32).");
  }
  const version = String(input.version ?? "").trim() || module.version;
  const id = buildStatTrackerId(sport, version);
  if (await getRegisteredTracker(db, id)) throw new Error(`Tracker "${id}" already exists`);
  const taken = await findRegisteredTrackerBySport(db, sport);
  if (taken) throw new Error(`Sport slug "${sport}" is already used by ${taken.id}`);
  const entry: SportTrackerRegistryEntry = {
    id, sport, name, version, containerType: module.sport, entrypoint: module.entrypoint,
    createdAt: new Date().toISOString(), createdBy: input.createdBy,
  };
  await addTracker(db, entry, module);
  return entry;
}

async function readConfig(db: Firestore, entry: SportTrackerRegistryEntry, engine: ScoringEngine): Promise<TrackerConfig> {
  if (!entry.sport) throw new ScoringSetupError(`Tracker "${entry.id}" has no sport.`);
  const ref = trackerConfigRef(db, entry.sport);
  let snap: DocumentSnapshot;
  try {
    snap = await ref.get();
  } catch (err) {
    console.error("Tracker config load failed", err);
    throw new ScoringSetupError("Tracker settings could not be loaded. Try again.", 503);
  }
  if (!snap.exists) throw new ScoringSetupError(`Tracker settings for "${entry.name || entry.sport}" are missing.`);
  return parseTrackerConfig(snap.data(), engine, tryGetContainerModule(entry.containerType)).config;
}

/** Settings for a registered sport. Never creates them and never rewrites them on read. */
export async function loadTrackerConfig(db: Firestore, sport: string) {
  const tracker = await findRegisteredTrackerBySport(db, sport);
  if (!tracker) throw new ScoringSetupError("Unknown sport", 404);
  const engine = engineForTracker(tracker);
  return { tracker, engine, config: await readConfig(db, tracker, engine) };
}

async function readTournamentSettings(
  db: Firestore,
  tournamentId: string,
  tracker: SportTrackerRegistryEntry,
  engine: ScoringEngine
): Promise<TrackerConfig> {
  let snap: DocumentSnapshot;
  try {
    snap = await tournamentTrackerSettingsRef(db, tournamentId).get();
  } catch (err) {
    console.error("Tournament tracker settings load failed", err);
    throw new ScoringSetupError("Tracker settings could not be loaded. Try again.", 503);
  }
  if (!snap.exists) throw new ScoringSetupError(MISSING_TOURNAMENT_SETTINGS_MESSAGE);
  return parseTrackerConfig(snap.data(), engine, tryGetContainerModule(tracker.containerType)).config;
}

export type ScoringContext = {
  engine: ScoringEngine;
  tracker: SportTrackerRegistryEntry;
  sport: string;
  config: TrackerConfig;
  statsByKey: Map<string, TrackerStat>;
};

/** Everything needed to score a tournament, from its stored engine, tracker, and settings snapshot. */
export async function scoringContextFor(
  db: Firestore,
  tournamentId: string,
  tournament: DocumentData | undefined
): Promise<ScoringContext> {
  const id = readStatTrackerId(tournament?.statTrackerId);
  if (!id) throw new ScoringSetupError(MISSING_STAT_TRACKER_MESSAGE);
  const engine = requireEngine(tournament?.engine);
  const tracker = await getRegisteredTracker(db, id);
  if (!tracker) throw new ScoringSetupError(`Tracker "${id}" is not registered.`);
  const config = await readTournamentSettings(db, tournamentId, tracker, engine);
  return { engine, tracker, sport: tracker.sport, config, statsByKey: new Map(config.stats.map((s) => [s.key, s])) };
}

export async function loadScoringContext(db: Firestore, tournamentId: string, capability?: TournamentWriteCapability): Promise<ScoringContext> {
  const snap = await db.collection("tournaments").doc(tournamentId).get();
  if (!snap.exists) throw new ScoringSetupError("Tournament not found", 404);
  if (capability) assertSnapshotWritable(snap, capability);
  return scoringContextFor(db, tournamentId, snap.data());
}

/** Fields and settings snapshot copied onto a new tournament from its tracker. */
export async function scoringFieldsForNewTournament(db: Firestore, statTrackerId: string) {
  await registerBuiltInTrackers(db);
  const tracker = await getRegisteredTracker(db, statTrackerId);
  if (!tracker) throw new ScoringSetupError(`Unknown stat tracker: ${statTrackerId}. Create it in the tracker app under All trackers first.`, 400);
  const engine = engineForTracker(tracker);
  const config = await readConfig(db, tracker, engine);
  return {
    tracker,
    config,
    fields: {
      statTrackerId: tracker.id,
      engine: engineRefOf(engine),
      standingsConfig: engine.standings.defaultConfig(),
    },
  };
}
