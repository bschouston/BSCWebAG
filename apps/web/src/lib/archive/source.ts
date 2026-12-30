import type { Firestore, Query, QuerySnapshot } from "firebase-admin/firestore";
import {
  TrackerConfigSchema,
  livePageTitle,
  normalizeTrackerConfig,
  readStatTrackerId,
  sportFromStatTrackerId,
  tryGetContainerModule,
  tryGetSportContainer,
  type TrackerConfig,
} from "@bsc/shared";
import { hasCachedPublicProfile } from "@/lib/registration-public-profile";
import { readTournamentPlayerProfile } from "@/lib/tournament-player-profile";
import type { ArchiveSource, SourceDoc } from "./build";

const docs = (snap: QuerySnapshot): SourceDoc[] => snap.docs.map((d) => ({ ...d.data(), id: d.id }));
const all = async (q: Query) => docs(await q.get());

/** Read-only load of everything an archive is built from. */
export async function loadArchiveSource(db: Firestore, id: string): Promise<ArchiveSource | null> {
  const ref = db.collection("tournaments").doc(id);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const tournament = snap.data()!;
  const sub = (name: string) => all(ref.collection(name));

  const [teams, divisions, players, playersPrivate, matches, teamStats, playerStats, locks, fantasyTeams, fantasySnap] = await Promise.all([
    sub("teams"),
    all(ref.collection("divisions").orderBy("createdAt", "asc")),
    sub("players"),
    sub("playersPrivate"),
    sub("matches"),
    sub("teamStats"),
    sub("playerStats"),
    sub("locks"),
    sub("fantasyTeams"),
    ref.collection("fantasy").doc("config").get(),
  ]);

  const plays: Record<string, SourceDoc[]> = {};
  for (let i = 0; i < matches.length; i += 10) {
    await Promise.all(
      matches.slice(i, i + 10).map(async (m) => {
        plays[m.id] = await all(ref.collection("matches").doc(m.id).collection("plays"));
      })
    );
  }

  const trackerId = readStatTrackerId(tournament.statTrackerId);
  let trackerConfig: TrackerConfig | null = null;
  let rawTrackerStats: TrackerConfig["stats"] = [];
  let container = trackerId ? tryGetSportContainer(trackerId) : null;
  let sportName = container?.name ?? "";
  if (trackerId) {
    const sport = sportFromStatTrackerId(trackerId);
    const [cfgSnap, regSnap] = await Promise.all([
      db.collection("trackerConfigs").doc(sport).get(),
      container ? null : db.collection("sportTrackers").where("sport", "==", sport).limit(1).get(),
    ]);
    const reg = regSnap?.docs[0]?.data();
    if (reg) {
      container = tryGetContainerModule(String(reg.containerType ?? ""));
      sportName = String(reg.name ?? sport);
    }
    sportName ||= sport.charAt(0).toUpperCase() + sport.slice(1);
    if (cfgSnap.exists) {
      const parsed = TrackerConfigSchema.safeParse(cfgSnap.data());
      if (parsed.success) trackerConfig = normalizeTrackerConfig(parsed.data).config;
      const raw = cfgSnap.data()?.stats;
      rawTrackerStats = Array.isArray(raw) ? raw : [];
    } else if (container?.canAutoSeed) {
      trackerConfig = { ...container.defaultConfig(), sport };
      rawTrackerStats = trackerConfig.stats;
    }
  }

  let title = String(tournament.name ?? "Tournament");
  let registrations: SourceDoc[] = [];
  const formFieldTypes: Record<string, string> = {};
  const eventId = typeof tournament.eventId === "string" ? tournament.eventId.trim() : "";
  if (eventId) {
    const eventRef = db.collection("events").doc(eventId);
    const event = (await eventRef.get()).data();
    if (String(event?.title ?? "").trim()) title = String(event!.title).trim();
    if (readTournamentPlayerProfile(tournament.playerProfile)) {
      const formId = typeof event?.registrationFormId === "string" ? event.registrationFormId.trim() : "";
      const fields = formId ? (await db.collection("registrationForms").doc(formId).get()).data()?.fields : null;
      if (Array.isArray(fields)) for (const f of fields) if (f?.id) formFieldTypes[f.id] = String(f.type ?? "");
    } else if (players.some((p) => !hasCachedPublicProfile(p))) {
      registrations = await all(eventRef.collection("event_registrations"));
    }
  }

  return {
    id,
    title: livePageTitle(title),
    tournament,
    sportName,
    container,
    trackerConfig,
    rawTrackerStats,
    teams, divisions, players, playersPrivate, registrations, formFieldTypes,
    matches, teamStats, playerStats, locks, plays, fantasyTeams,
    fantasyConfig: fantasySnap.data() ?? null,
  };
}
