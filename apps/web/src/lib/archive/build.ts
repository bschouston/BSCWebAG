import {
  DEFAULT_TOURNAMENT_TIMEZONE,
  STANDINGS_CRITERION_LABELS,
  aggregatePlayerStatsFromPlays,
  applyReseedIntentToStructure,
  buildPlayoffResultsMap,
  buildPlayoffTeamMetaFromSeeds,
  colorForStatCategory,
  computeFantasyTeamValue,
  computeLeaderboardValue,
  formatBracketSlotRef,
  filterTeamsForStandingsScope,
  materializePlayoffStructure,
  playerHasLeaderboardActivity,
  rankStandings,
  resolvePlayoffChampion,
  resolvePlayoffConfig,
  resolveStandingsConfig,
  trackerConfigLeaderboardColumns,
  trackerConfigLeaderboardStats,
  type BracketMatch,
  type BracketSlotRef,
  type PlayoffBracketDoc,
  type SportContainer,
  type StandingsRow,
  type StandingsScope,
  type TrackerConfig,
} from "@bsc/shared";
import {
  ARCHIVE_FORMAT_VERSION,
  type ArchiveBackupPlay,
  type ArchiveBracket,
  type ArchiveBracketSlot,
  type ArchiveColumn,
  type ArchiveMatch,
  type ArchivePlayer,
  type ArchiveProfileField,
  type ArchiveSetting,
  type ArchiveStandingsTable,
  type TournamentArchive,
  type TournamentArchiveBackup,
} from "@bsc/shared/archive";
import { parseCachedSkills, publicProfileFromRegistration } from "@/lib/registration-public-profile";
import { readTournamentPlayerProfile } from "@/lib/tournament-player-profile";
import { ageOn, isBlockedProfileField, safeColor, safeName, safeText } from "./privacy";

export type SourceDoc = { id: string; [key: string]: any };

export type ArchiveSource = {
  id: string;
  title: string;
  tournament: Record<string, any>;
  sportName: string;
  container: SportContainer | null;
  trackerConfig: TrackerConfig | null;
  /** Raw stats as stored, used only to compare counters with play history. */
  rawTrackerStats: TrackerConfig["stats"];
  teams: SourceDoc[];
  divisions: SourceDoc[];
  players: SourceDoc[];
  playersPrivate: SourceDoc[];
  registrations: SourceDoc[];
  formFieldTypes: Record<string, string>;
  matches: SourceDoc[];
  teamStats: SourceDoc[];
  playerStats: SourceDoc[];
  locks: SourceDoc[];
  plays: Record<string, SourceDoc[]>;
  fantasyTeams: SourceDoc[];
  fantasyConfig: Record<string, any> | null;
};

export type ArchiveOptions = {
  title: string;
  notes: string;
  extraFieldIds: string[];
};

export type ArchiveReview = {
  title: string;
  flags: { id: string; message: string; details: string[] }[];
  extraFields: { id: string; label: string }[];
  counts: { teams: number; players: number; matches: number; plays: number };
};

export function toMillis(v: any): number | null {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (v instanceof Date) return v.getTime();
  if (typeof v === "string" && v.trim()) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}
const iso = (v: any) => {
  const t = toMillis(v);
  return t == null ? null : new Date(t).toISOString();
};
const num = (v: any) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: any) => (typeof v === "string" && v.trim() ? v.trim() : null);
const numbersOnly = (doc: Record<string, any>) =>
  Object.fromEntries(Object.entries(doc).filter(([, v]) => typeof v === "number" && Number.isFinite(v))) as Record<string, number>;

/** Same order the admin stats API returns. Matches without a time go last. */
function orderedMatches(src: ArchiveSource) {
  return [...src.matches].sort((a, b) => (toMillis(a.scheduledAt) ?? Infinity) - (toMillis(b.scheduledAt) ?? Infinity));
}

/** An active custom order wins in every table, as on the public page. */
function standingsFor(src: ArchiveSource) {
  const config = resolveStandingsConfig(src.tournament.standingsConfig);
  const teams = src.teams.map((t) => ({ id: t.id, name: String(t.name ?? t.id), divisionId: (t.divisionId ?? null) as string | null }));
  const teamStats = src.teamStats.map((s) => ({
    teamId: s.id, wins: s.wins, losses: s.losses, setsWon: s.setsWon, setsLost: s.setsLost,
    pointsFor: s.pointsFor, pointsAgainst: s.pointsAgainst,
  }));
  const matches = orderedMatches(src) as any[];
  const rank = (scope: StandingsScope) =>
    rankStandings({
      teams: filterTeamsForStandingsScope(teams, scope).map((t) => ({ id: t.id, name: t.name })),
      teamStats,
      matches,
      config,
    });
  const scopes: { id: string; title: string; scope: StandingsScope }[] = [];
  if (src.divisions.length > 1) {
    for (const d of src.divisions) scopes.push({ id: d.id, title: String(d.name ?? d.id), scope: { type: "division", divisionId: d.id } });
    if (teams.some((t) => !t.divisionId)) scopes.push({ id: "unassigned", title: "Unassigned", scope: { type: "unassigned" } });
  }
  return {
    config,
    overall: rank({ type: "all" }),
    divisions: scopes.map((s) => ({ id: s.id, title: s.title, rows: rank(s.scope) })),
  };
}

function profileLines(doc: SourceDoc): ArchiveProfileField[] {
  return Array.isArray(doc.profile)
    ? doc.profile.filter((l: any) => l && typeof l.id === "string" && typeof l.label === "string" && typeof l.value === "string")
    : [];
}

/** Only fields the tournament already shows publicly can be offered. */
export function availableExtraFields(src: ArchiveSource): { id: string; label: string }[] {
  const config = readTournamentPlayerProfile(src.tournament.playerProfile);
  if (!config) return [];
  const seen = new Map<string, string>();
  for (const f of config.fields) if (f.visibility === "public") seen.set(f.id, f.label);
  const unsafe = new Set<string>();
  for (const p of src.players) {
    for (const l of profileLines(p)) {
      if (seen.has(l.id) && l.value.trim() && !safeText(l.value)) unsafe.add(l.id);
    }
  }
  return [...seen]
    .filter(([id, label]) => id !== config.portraitFieldId && !unsafe.has(id) && !isBlockedProfileField(id, label, src.formFieldTypes[id]))
    .map(([id, label]) => ({ id, label }));
}

function tournamentDates(src: ArchiveSource) {
  const times = orderedMatches(src).map((m) => iso(m.scheduledAt)).filter((t): t is string => !!t);
  return {
    startDate: iso(src.tournament.startDate) ?? times[0] ?? null,
    endDate: iso(src.tournament.endDate) ?? times[times.length - 1] ?? null,
  };
}

function buildPlayers(src: ArchiveSource, opts: ArchiveOptions, onDate: string | null): ArchivePlayer[] {
  const chosen = readTournamentPlayerProfile(src.tournament.playerProfile);
  const allowed = new Map(availableExtraFields(src).filter((f) => opts.extraFieldIds.includes(f.id)).map((f) => [f.id, f.label]));
  const priv = new Map(src.playersPrivate.map((p) => [p.id, p]));
  const regs = new Map(src.registrations.map((r) => [r.id, r]));
  return src.players
    .map((p): ArchivePlayer => {
      const n = p.number != null && String(p.number).trim() !== "" ? Number(p.number) : NaN;
      const base = {
        id: p.id,
        name: safeName(p.displayName, "Player"),
        number: Number.isFinite(n) ? n : null,
        teamId: str(p.teamId),
      };
      if (chosen) {
        const extra = profileLines(p)
          .filter((l) => allowed.has(l.id))
          .map((l) => ({ id: l.id, label: allowed.get(l.id)!, value: safeText(l.value) ?? "" }))
          .filter((l) => l.value);
        return { ...base, height: null, age: null, skills: [], extra };
      }
      const secret = priv.get(p.id);
      const reg = regs.get(String(secret?.source?.registrationId ?? p.source?.registrationId ?? p.id));
      const fromReg = reg ? publicProfileFromRegistration(reg) : null;
      let skills = parseCachedSkills(p.skills);
      if (!skills.length) skills = fromReg?.skills ?? [];
      return {
        ...base,
        height: safeText(str(p.height) ?? fromReg?.height),
        age: ageOn(str(p.dateOfBirth) ?? str(secret?.dateOfBirth) ?? fromReg?.dateOfBirth, onDate, DEFAULT_TOURNAMENT_TIMEZONE),
        skills: skills.map((s) => ({ label: s.label, rating: s.rating })),
        extra: [],
      };
    })
    .sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

function resolveBracket(src: ArchiveSource, matches: Map<string, ArchiveMatch>) {
  const saved = src.tournament.playoffBracket as PlayoffBracketDoc | undefined;
  const nameById = new Map(src.teams.map((t) => [t.id, String(t.name ?? t.id)]));
  const stored = str(src.tournament.championTeamId);
  const s = saved?.structure;
  if (!saved?.seeds?.length || !s || !Array.isArray(s.mainRounds)) {
    return { bracket: null, championId: stored, finalId: null as string | null, stageByMatch: new Map<string, string>(), mismatches: [] as string[], config: null };
  }
  const structure = { ...s, playIns: s.playIns ?? [], lowerRounds: s.lowerRounds ?? [], finals: s.finals ?? [] };
  const config = resolvePlayoffConfig(src.tournament.playoffConfig);
  const published = orderedMatches(src).filter((m) => m.phase === "PLAYOFF" && m.bracketMatchId);
  const bySlot = new Map(published.map((m) => [String(m.bracketMatchId), m]));
  const results = buildPlayoffResultsMap(published.map((m) => ({ ...m, bracketMatchId: String(m.bracketMatchId) })));
  const meta = buildPlayoffTeamMetaFromSeeds(saved.seeds, nameById);
  const resolved = applyReseedIntentToStructure(
    materializePlayoffStructure(structure, results, meta),
    config.reseedEnabled ? config.reseedRoundKeys : []
  );
  const stageByMatch = new Map<string, string>();
  const mismatches: string[] = [];
  const teamName = (id: string) => nameById.get(id) ?? meta.get(id)?.name ?? id;

  const convert = (bm: BracketMatch, title: string) => {
    const doc = bySlot.get(bm.id);
    const m = doc ? matches.get(doc.id) : undefined;
    if (m) stageByMatch.set(m.id, title);
    let refs: (BracketSlotRef | { type: "team"; teamId: string; seed: number; name: string })[] = [bm.teamA, bm.teamB];
    if (m?.teamAId && m.teamBId) {
      const ids = refs.map((r) => (r.type === "team" ? r.teamId : null));
      if (!ids.includes(m.teamAId) || !ids.includes(m.teamBId)) {
        mismatches.push(`${title} (${bm.id}): recorded ${m.teamAName} vs ${m.teamBName}`);
        refs = [m.teamAId, m.teamBId].map((id) => ({ type: "team" as const, teamId: id, seed: meta.get(id)?.seed ?? 0, name: teamName(id) }));
      }
    }
    const slots: ArchiveBracketSlot[] = refs.map((r) => {
      if (r.type !== "team") return { teamId: null, label: formatBracketSlotRef(r), seed: null, score: null, winner: false };
      const score = !m ? null : r.teamId === m.teamAId ? m.scoreA : r.teamId === m.teamBId ? m.scoreB : null;
      return { teamId: r.teamId, label: teamName(r.teamId), seed: r.seed || null, score, winner: !!m?.completed && m.winnerTeamId === r.teamId };
    });
    const flip = !!m && slots[0].teamId === m.teamBId;
    const detail = m ? m.periods.map((p) => (flip ? `${p.b}–${p.a}` : `${p.a}–${p.b}`)).join(", ") : "";
    return { id: bm.id, matchId: m?.id ?? null, slots, detail };
  };

  const rounds = [
    { id: "final", title: "Final", section: "Final", list: resolved.finals },
    { id: "play-ins", title: "Play-ins", section: "Winners", list: resolved.playIns },
    ...resolved.mainRounds.map((r) => ({ id: `winners-r${r.roundNumber}`, title: r.title || `Round ${r.roundNumber}`, section: "Winners", list: r.matches })),
    ...resolved.lowerRounds.map((r) => ({ id: `losers-${r.label}`, title: `Losers ${r.label}`, section: "Losers", list: r.matches })),
  ]
    .filter((r) => r.list.length)
    .map((r) => ({ id: r.id, title: r.title, section: r.section, matches: r.list.map((bm) => convert(bm, r.title)) }));

  const bracket: ArchiveBracket = {
    seeds: [...saved.seeds].sort((a, b) => a.seed - b.seed).map((x) => ({ seed: x.seed, teamId: x.teamId, teamName: teamName(x.teamId) })),
    rounds,
  };
  const champ = resolvePlayoffChampion(structure, results);
  return {
    bracket,
    championId: stored ?? champ?.teamId ?? null,
    finalId: str(src.tournament.championBracketMatchId) ?? champ?.bracketMatchId ?? null,
    stageByMatch,
    mismatches,
    config,
  };
}

const STATUS_LABELS: Record<string, string> = { COMPLETED: "Final", IN_PROGRESS: "Unfinished", UPCOMING: "Not played" };

function buildMatches(src: ArchiveSource): ArchiveMatch[] {
  const teamName = new Map(src.teams.map((t) => [t.id, String(t.name ?? t.id)]));
  const divName = new Map(src.divisions.map((d) => [d.id, String(d.name ?? d.id)]));
  const period = src.container?.periodLabel ?? "Set";
  return orderedMatches(src).map((m) => {
    const a = str(m.teamAId);
    const b = str(m.teamBId);
    const status = String(m.status ?? "UPCOMING");
    const periods = (Array.isArray(m.setScores) ? m.setScores : []).map((p: any, i: number) => ({ label: `${period} ${i + 1}`, a: num(p?.a), b: num(p?.b) }));
    return {
      id: m.id,
      stage: m.phase === "PLAYOFF" ? "Playoffs" : "Pool play",
      group: m.pairingType === "CROSS" ? "Cross-division" : (divName.get(m.divisionId) ?? null),
      scheduledAt: iso(m.scheduledAt),
      location: typeof m.courtNumber === "number" ? `Court ${m.courtNumber}` : null,
      status: STATUS_LABELS[status] ?? status,
      completed: status === "COMPLETED",
      teamAId: a,
      teamBId: b,
      teamAName: (a && teamName.get(a)) || "TBD",
      teamBName: (b && teamName.get(b)) || "TBD",
      scoreA: num(m.scoreA),
      scoreB: num(m.scoreB),
      periods: status === "UPCOMING" && periods.every((p: any) => !p.a && !p.b) ? [] : periods,
      winnerTeamId: str(m.winnerTeamId),
    };
  });
}

const STANDINGS_COLUMNS: (ArchiveColumn & { key: keyof StandingsRow })[] = [
  { key: "wins", label: "W", description: "Wins" },
  { key: "losses", label: "L", description: "Losses" },
  { key: "winsIn2Sets", label: "W in 2", description: "Wins in 2 sets" },
  { key: "winsIn3Sets", label: "W in 3", description: "Wins in 3 sets" },
  { key: "tournamentPoints", label: "Tourney Pts", description: "Tournament points", emphasis: true },
  { key: "setDifferential", label: "Sets +/-", description: "Set differential", signed: true },
  { key: "pointDifferential", label: "Pts +/-", description: "Points differential", signed: true },
];

const table = (id: string, title: string, rows: StandingsRow[]): ArchiveStandingsTable => ({
  id,
  title,
  rows: rows.map((r, i) => ({
    rank: i + 1,
    teamId: r.teamId,
    teamName: r.name,
    values: Object.fromEntries(STANDINGS_COLUMNS.map((c) => [c.key, num(r[c.key])])),
  })),
});

export function buildArchive(src: ArchiveSource, opts: ArchiveOptions, now = new Date()): TournamentArchive {
  const { startDate, endDate } = tournamentDates(src);
  const teamName = new Map(src.teams.map((t) => [t.id, String(t.name ?? t.id)]));
  const matches = buildMatches(src);
  const matchById = new Map(matches.map((m) => [m.id, m]));
  const resolved = resolveBracket(src, matchById);
  for (const m of matches) m.stage = resolved.stageByMatch.get(m.id) ?? m.stage;

  const st = standingsFor(src);
  const tables = [table("all", "Overall", st.overall)];
  for (const d of st.divisions) {
    if (d.rows.length) tables.push(table(d.id, d.title, d.rows));
  }

  let champion: TournamentArchive["champion"] = null;
  if (resolved.championId) {
    const final = resolved.bracket?.rounds.flatMap((r) => r.matches).find((m) => m.id === resolved.finalId);
    const fm = final?.matchId ? matchById.get(final.matchId) : undefined;
    const runnerUp = fm && fm.winnerTeamId === resolved.championId ? (fm.teamAId === resolved.championId ? fm.teamBName : fm.teamAName) : null;
    champion = {
      teamId: resolved.championId,
      teamName: teamName.get(resolved.championId) ?? resolved.bracket?.seeds.find((s) => s.teamId === resolved.championId)?.teamName ?? resolved.championId,
      runnerUpName: runnerUp,
    };
  }

  const cfg = src.trackerConfig;
  const columns: ArchiveColumn[] = cfg
    ? [
        ...trackerConfigLeaderboardColumns(cfg).map((c) => ({
          key: c.field,
          label: c.label,
          description: cfg.stats.find((s) => s.aggregateField === c.field)?.label ?? c.label,
          color: safeColor(c.color),
        })),
        { key: "pointsScored", label: "Points", description: "Points scored", color: safeColor(colorForStatCategory(cfg.colors, "positive_points")) },
      ]
    : [];
  const rows = cfg
    ? src.playerStats
        .map((p) => ({ p, points: computeLeaderboardValue(p, cfg) }))
        .filter(({ p }) => playerHasLeaderboardActivity(p, cfg))
        .sort((a, b) => b.points - a.points || (a.p.displayName ?? "").localeCompare(b.p.displayName ?? ""))
        .map(({ p, points }, i) => ({
          rank: i + 1,
          playerId: p.id,
          name: safeName(p.displayName, "Player"),
          teamId: str(p.teamId),
          teamName: teamName.get(p.teamId) ?? null,
          values: Object.fromEntries(columns.map((c) => [c.key, num(Number(p[c.key] ?? 0))])),
          points,
        }))
    : [];

  const statsById = Object.fromEntries(src.playerStats.map((p) => [p.id, p]));
  const fantasy = src.fantasyTeams
    .map((f) => ({
      teamName: safeName(f.teamName, "Fantasy team"),
      ownerName: safeName(f.ownerDisplayName, "Fantasy player"),
      points: cfg ? computeFantasyTeamValue(Array.isArray(f.playerIds) ? f.playerIds : [], statsById, cfg) : 0,
    }))
    .sort((a, b) => b.points - a.points || a.teamName.localeCompare(b.teamName))
    // Positional ids keep account ids out of the archive.
    .map((f, i) => ({ id: `f${i + 1}`, rank: i + 1, ...f }));

  const settings: ArchiveSetting[] = [];
  const add = (group: string, label: string, value: unknown) => {
    if (value !== undefined && value !== null && value !== "") settings.push({ group, label, value: String(value) });
  };
  const pts = st.config.points;
  add("Standings", "Win in 2 sets", pts.winIn2Sets);
  add("Standings", "Win in 3 sets", pts.winIn3Sets);
  add("Standings", "Loss in 3 sets", pts.lossIn3Sets);
  add("Standings", "Loss in 2 sets", pts.lossIn2Sets);
  add("Standings", "Ranking order", st.config.sortCriteria.map((c) => STANDINGS_CRITERION_LABELS[c]).join(", "));
  add("Standings", "Standings order", st.config.manualOrder ? "Set manually by admins" : "Automatic");
  if (resolved.config) {
    add("Playoffs", "Format", "Double elimination");
    add("Playoffs", "Teams", resolved.bracket?.seeds.length);
    add("Playoffs", "Reseeding", resolved.config.reseedEnabled ? "On" : "Off");
  }
  if (cfg) {
    add("Scoring", "Sets to win", cfg.setRules?.setsToWin);
    for (const s of trackerConfigLeaderboardStats(cfg)) add("Fantasy points per stat", s.label, s.points);
  }
  if (fantasy.length && src.fantasyConfig) {
    add("Fantasy", "Team size", src.fantasyConfig.teamSize);
    if (num(src.fantasyConfig.maxBudget) > 0) add("Fantasy", "Budget", src.fantasyConfig.maxBudget);
  }

  return {
    formatVersion: ARCHIVE_FORMAT_VERSION,
    tournamentId: src.id,
    title: opts.title.trim() || src.title,
    sport: src.sportName,
    startDate,
    endDate,
    timeZone: DEFAULT_TOURNAMENT_TIMEZONE,
    notes: opts.notes.trim(),
    createdAt: now.toISOString(),
    labels: {
      period: src.container?.periodLabel ?? "Set",
      periodsWon: src.container?.periodsWonLabel ?? "Sets",
      leaderboardPoints: "Fantasy Pts",
    },
    champion,
    divisions: src.divisions.map((d) => ({ id: d.id, name: String(d.name ?? d.id), color: safeColor(d.color) })),
    teams: src.teams
      .map((t) => ({ id: t.id, name: String(t.name ?? t.id), color: safeColor(t.color), divisionId: str(t.divisionId) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    players: buildPlayers(src, opts, startDate ?? now.toISOString()),
    matches,
    standings: { columns: STANDINGS_COLUMNS, tables: st.overall.length ? tables : [] },
    bracket: resolved.bracket,
    leaderboard: { columns, rows },
    fantasy,
    settings,
  };
}

const side = (v: any) => (v === "A" || v === "B" ? v : null);

function backupPlay(p: SourceDoc): ArchiveBackupPlay {
  return {
    id: p.id,
    seq: num(p.seq),
    side: side(p.teamKey),
    period: typeof p.setNumber === "number" ? p.setNumber : null,
    entries: (Array.isArray(p.entries) ? p.entries : []).map((e: any) => ({ playerId: str(e?.playerId), statKey: String(e?.statKey ?? "") })),
    pointTo: side(p.pointTo),
    kind: str(p.kind),
    delta: typeof p.delta === "number" ? p.delta : null,
    deleted: p.deleted === true,
    simulated: p.simulated === true,
    createdAt: iso(p.createdAt),
  };
}

/** Full export. Built from allowlists only, so private fields cannot slip in. */
export function buildBackup(src: ArchiveSource, results: TournamentArchive): TournamentArchiveBackup {
  const cfg = src.trackerConfig;
  const rr = src.tournament.roundRobinScheduleConfig;
  const schedule = rr && typeof rr === "object"
    ? Object.fromEntries(
        ["numberOfCourts", "timePerMatchMinutes", "scheduleDate", "startTime", "lunchStart", "lunchEnd", "gamesPerTeam"]
          .filter((k) => typeof rr[k] === "number" || typeof rr[k] === "string")
          .map((k) => [k, rr[k]])
      )
    : null;
  return {
    formatVersion: ARCHIVE_FORMAT_VERSION,
    results,
    raw: {
      settings: {
        statTrackerId: str(src.tournament.statTrackerId),
        standings: resolveStandingsConfig(src.tournament.standingsConfig),
        playoffs: src.tournament.playoffConfig ? resolvePlayoffConfig(src.tournament.playoffConfig) : null,
        schedule,
        tracker: cfg ? { sport: cfg.sport, stats: cfg.stats, colors: cfg.colors, setRules: cfg.setRules } : null,
        fantasy: src.fantasyConfig
          ? { teamSize: num(src.fantasyConfig.teamSize) || null, maxBudget: num(src.fantasyConfig.maxBudget) || null }
          : null,
      },
      teamStats: src.teamStats.map((s) => ({ teamId: s.id, values: numbersOnly(s) })),
      playerStats: src.playerStats.map((s) => ({ playerId: s.id, teamId: str(s.teamId), values: numbersOnly(s) })),
      matches: results.matches.map((m) => ({
        matchId: m.id,
        plays: (src.plays[m.id] ?? []).map(backupPlay).sort((a, b) => a.seq - b.seq),
      })),
    },
  };
}

function statMismatches(src: ArchiveSource): string[] {
  const out: string[] = [];
  const allPlays = Object.values(src.plays).flat();
  const stats = src.rawTrackerStats;
  if (stats.length && allPlays.length) {
    const byKey = new Map(stats.map((s) => [s.key, s]));
    const label = new Map<string, string>([...stats.map((s) => [s.aggregateField, s.label] as [string, string]), ["pointsScored", "Points"]]);
    const totals = aggregatePlayerStatsFromPlays(allPlays as any[], byKey, new Map());
    const stored = new Map(src.playerStats.map((p) => [p.id, p]));
    for (const p of src.players) {
      const expected = totals.get(p.id) ?? {};
      const actual = stored.get(p.id) ?? ({} as SourceDoc);
      const diffs = [...label].filter(([f]) => num(expected[f]) !== num(actual[f])).map(([f, l]) => `${l} ${num(actual[f])} (history ${num(expected[f])})`);
      if (diffs.length) out.push(`${safeName(p.displayName, "Player")}: ${diffs.join(", ")}`);
    }
  }

  const teams = new Map(src.teams.map((t) => [t.id, { wins: 0, losses: 0, setsWon: 0, setsLost: 0, pointsFor: 0, pointsAgainst: 0 }]));
  for (const m of src.matches) {
    const a = teams.get(m.teamAId);
    const b = teams.get(m.teamBId);
    if (!a || !b || m.status === "UPCOMING" || !m.status) continue;
    const sets: any[] = Array.isArray(m.setScores) ? m.setScores : [];
    const upTo = m.status === "COMPLETED" ? sets.length : Math.min((m.currentSet ?? 1) - 1, sets.length);
    for (const s of sets.slice(0, upTo)) {
      if (num(s?.a) > num(s?.b)) { a.setsWon++; b.setsLost++; }
      else if (num(s?.b) > num(s?.a)) { b.setsWon++; a.setsLost++; }
    }
    if (m.status === "COMPLETED" && (m.winnerTeamId === m.teamAId || m.winnerTeamId === m.teamBId)) {
      const [w, l] = m.winnerTeamId === m.teamAId ? [a, b] : [b, a];
      w.wins++;
      l.losses++;
    }
    for (const p of src.plays[m.id] ?? []) {
      if (p.deleted || !side(p.pointTo)) continue;
      const delta = typeof p.delta === "number" ? p.delta : 1;
      const [f, g] = p.pointTo === "A" ? [a, b] : [b, a];
      f.pointsFor += delta;
      g.pointsAgainst += delta;
    }
  }
  const stored = new Map(src.teamStats.map((s) => [s.id, s]));
  const names: Record<string, string> = { wins: "Wins", losses: "Losses", setsWon: "Sets won", setsLost: "Sets lost", pointsFor: "Points for", pointsAgainst: "Points against" };
  for (const t of src.teams) {
    const expected = teams.get(t.id)!;
    const actual = stored.get(t.id) ?? ({} as SourceDoc);
    const diffs = Object.entries(expected).filter(([k, v]) => num(actual[k]) !== v).map(([k, v]) => `${names[k]} ${num(actual[k])} (history ${v})`);
    if (diffs.length) out.push(`${t.name ?? t.id}: ${diffs.join(", ")}`);
  }
  return out;
}

export function reviewArchive(src: ArchiveSource, now = Date.now()): ArchiveReview {
  const matches = buildMatches(src);
  const byId = new Map(matches.map((m) => [m.id, m]));
  const name = (id: string) => {
    const m = byId.get(id);
    return m ? `${m.teamAName} vs ${m.teamBName}` : "Deleted match";
  };
  const resolved = resolveBracket(src, byId);
  const flags: ArchiveReview["flags"] = [];
  const flag = (id: string, message: string, details: string[] = []) => flags.push({ id, message, details });
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  const unfinished = matches.filter((m) => !m.completed);
  if (unfinished.length) flag("unfinished", `${plural(unfinished.length, "match is", "matches are")} unfinished.`, unfinished.map((m) => `${name(m.id)} (${m.status})`));
  const open = src.locks.filter((l) => !l.releasedAt && (toMillis(l.expiresAt) ?? 0) > now);
  if (open.length) flag("locks", `${plural(open.length, "tablet session is", "tablet sessions are")} still open.`, open.map((l) => name(l.matchId)));
  const simulated = Object.entries(src.plays).filter(([, ps]) => ps.some((p) => p.simulated === true && !p.deleted));
  if (simulated.length) flag("simulated", `${plural(simulated.length, "match has", "matches have")} simulated results.`, simulated.map(([id]) => name(id)));
  if (!resolved.championId) flag("champion", "No champion has been recorded.");
  if (resolved.mismatches.length) flag("bracket", "Some recorded playoff matches differ from the saved bracket. The recorded teams will be used.", resolved.mismatches);
  if (!src.trackerConfig && src.playerStats.length) flag("config", "Tracker settings are missing, so the leaderboard will be empty.");
  const diffs = statMismatches(src);
  if (diffs.length) flag("stats", `${plural(diffs.length, "stat record doesn't", "stat records don't")} match the play history. The recorded numbers will be kept.`, diffs);

  return {
    title: src.title,
    flags,
    extraFields: availableExtraFields(src),
    counts: {
      teams: src.teams.length,
      players: src.players.length,
      matches: src.matches.length,
      plays: Object.values(src.plays).reduce((n, p) => n + p.length, 0),
    },
  };
}
