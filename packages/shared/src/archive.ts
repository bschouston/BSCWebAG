/**
 * Permanent tournament archive format.
 *
 * This file must stay self-contained: no imports. Everything needed to display
 * an archive (labels, columns, colors, ranks, resolved bracket) is stored as
 * data, so later changes to scoring code never alter a sealed result.
 */

export const ARCHIVE_FORMAT_VERSION = 1;
export const ARCHIVE_COLLECTION = "tournamentArchives";
export const REMOVED_PLAYER_NAME = "Removed player";

export type ArchiveColumn = {
  key: string;
  label: string;
  description?: string;
  color?: string | null;
  /** Show a leading "+" on positive values. */
  signed?: boolean;
  emphasis?: boolean;
};

export type ArchiveValues = Record<string, number | string>;

export type ArchiveTeam = { id: string; name: string; color: string | null; divisionId: string | null };
export type ArchiveDivision = { id: string; name: string; color: string | null };
export type ArchiveProfileField = { id: string; label: string; value: string };

export type ArchivePlayer = {
  id: string;
  name: string;
  number: number | null;
  teamId: string | null;
  height: string | null;
  /** Age on the tournament's first day. */
  age: number | null;
  skills: { label: string; rating: number }[];
  extra: ArchiveProfileField[];
  removed?: boolean;
};

export type ArchiveMatch = {
  id: string;
  stage: string;
  group: string | null;
  scheduledAt: string | null;
  location: string | null;
  status: string;
  completed: boolean;
  teamAId: string | null;
  teamBId: string | null;
  teamAName: string;
  teamBName: string;
  scoreA: number;
  scoreB: number;
  periods: { label: string; a: number; b: number }[];
  winnerTeamId: string | null;
};

export type ArchiveStandingsTable = {
  id: string;
  title: string;
  rows: { rank: number; teamId: string; teamName: string; values: ArchiveValues }[];
};

export type ArchiveBracketSlot = {
  teamId: string | null;
  label: string;
  seed: number | null;
  score: number | null;
  winner: boolean;
};

export type ArchiveBracket = {
  seeds: { seed: number; teamId: string; teamName: string }[];
  rounds: {
    id: string;
    title: string;
    section: string;
    matches: { id: string; matchId: string | null; slots: ArchiveBracketSlot[]; detail: string }[];
  }[];
};

export type ArchiveLeaderboardRow = {
  rank: number;
  playerId: string;
  name: string;
  teamId: string | null;
  teamName: string | null;
  values: ArchiveValues;
  points: number;
};

export type ArchiveFantasyTeam = {
  id: string;
  rank: number;
  teamName: string;
  ownerName: string;
  points: number;
  removed?: boolean;
};

export type ArchiveSetting = { group: string; label: string; value: string };

export type TournamentArchive = {
  formatVersion: number;
  tournamentId: string;
  title: string;
  sport: string;
  startDate: string | null;
  endDate: string | null;
  timeZone: string;
  notes: string;
  createdAt: string;
  labels: { period: string; periodsWon: string; leaderboardPoints: string };
  champion: { teamId: string; teamName: string; runnerUpName: string | null } | null;
  divisions: ArchiveDivision[];
  teams: ArchiveTeam[];
  players: ArchivePlayer[];
  matches: ArchiveMatch[];
  standings: { columns: ArchiveColumn[]; tables: ArchiveStandingsTable[] };
  bracket: ArchiveBracket | null;
  leaderboard: { columns: ArchiveColumn[]; rows: ArchiveLeaderboardRow[] };
  fantasy: ArchiveFantasyTeam[];
  settings: ArchiveSetting[];
};

/** Summary stored on tournamentArchives/{id}. */
export type ArchiveSummary = {
  tournamentId: string;
  formatVersion: number;
  title: string;
  sport: string;
  startDate: string | null;
  endDate: string | null;
  timeZone: string;
  championName: string | null;
  teamCount: number;
  matchCount: number;
  playerCount: number;
  hasFantasy: boolean;
  sealedAt: string;
  isPublic: boolean;
};

export type ArchiveBackupPlay = {
  id: string;
  seq: number;
  side: string | null;
  period: number | null;
  entries: { playerId: string | null; statKey: string }[];
  pointTo: string | null;
  kind: string | null;
  delta: number | null;
  deleted: boolean;
  simulated: boolean;
  createdAt: string | null;
};

export type TournamentArchiveBackup = {
  formatVersion: number;
  results: TournamentArchive;
  raw: {
    settings: Record<string, unknown>;
    teamStats: { teamId: string; values: Record<string, number> }[];
    playerStats: { playerId: string; teamId: string | null; values: Record<string, number> }[];
    matches: { matchId: string; plays: ArchiveBackupPlay[] }[];
  };
};

export function parseArchive(json: string): TournamentArchive {
  const data = JSON.parse(json) as TournamentArchive;
  if (!data || data.formatVersion !== ARCHIVE_FORMAT_VERSION) {
    throw new Error(`Unsupported archive format: ${String(data?.formatVersion)}`);
  }
  return data;
}

export function summarizeArchive(a: TournamentArchive, sealedAt: string): ArchiveSummary {
  return {
    tournamentId: a.tournamentId,
    formatVersion: a.formatVersion,
    title: a.title,
    sport: a.sport,
    startDate: a.startDate,
    endDate: a.endDate,
    timeZone: a.timeZone,
    championName: a.champion?.teamName ?? null,
    teamCount: a.teams.length,
    matchCount: a.matches.length,
    playerCount: a.players.length,
    hasFantasy: a.fantasy.length > 0,
    sealedAt,
    isPublic: false,
  };
}

/** Public pages never include fantasy results, extra profile fields, or players without a team. */
export function toPublicArchive(a: TournamentArchive): TournamentArchive {
  const teams = new Set(a.teams.map((t) => t.id));
  return {
    ...a,
    fantasy: [],
    players: a.players.filter((p) => p.teamId && teams.has(p.teamId)).map((p) => ({ ...p, extra: [] })),
    settings: a.settings.filter((s) => s.group !== "Fantasy" && s.group !== "Archive"),
  };
}

export type ArchiveRemovalTarget = { kind: "player" | "fantasy"; id: string };

function scrubText(text: string, names: string[]): string {
  let out = text;
  for (const name of names) {
    if (name.trim().length < 4) continue;
    const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "gi"), REMOVED_PLAYER_NAME);
  }
  return out;
}

/** Replace one person's identity. Every score, rank, and stat is untouched. */
export function removePersonFromArchive(a: TournamentArchive, target: ArchiveRemovalTarget): TournamentArchive {
  if (target.kind === "fantasy") {
    const team = a.fantasy.find((f) => f.id === target.id);
    if (!team) throw new Error("Person not found in this archive");
    return {
      ...a,
      notes: scrubText(a.notes, [team.ownerName]),
      fantasy: a.fantasy.map((f) =>
        f.id === target.id
          ? { ...f, ownerName: REMOVED_PLAYER_NAME, teamName: "Removed team", removed: true }
          : f
      ),
    };
  }
  const player = a.players.find((p) => p.id === target.id);
  const rows = a.leaderboard.rows.filter((r) => r.playerId === target.id);
  if (!player && !rows.length) throw new Error("Person not found in this archive");
  const names = [...new Set([player?.name ?? "", ...rows.map((r) => r.name)])].filter(Boolean);
  return {
    ...a,
    notes: scrubText(a.notes, names),
    players: a.players.map((p) =>
      p.id === target.id
        ? { id: p.id, name: REMOVED_PLAYER_NAME, number: null, teamId: p.teamId, height: null, age: null, skills: [], extra: [], removed: true }
        : p
    ),
    leaderboard: {
      ...a.leaderboard,
      rows: a.leaderboard.rows.map((r) => (r.playerId === target.id ? { ...r, name: REMOVED_PLAYER_NAME } : r)),
    },
  };
}

export function formatArchiveValue(value: number | string | undefined, column?: ArchiveColumn): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "number" && column?.signed && value > 0) return `+${value}`;
  return String(value);
}

export function formatArchiveDates(start: string | null, end: string | null, timeZone: string): string {
  const fmt = (iso: string | null) => {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: timeZone || "UTC" });
  };
  const a = fmt(start);
  const b = fmt(end);
  return a && b && a !== b ? `${a} – ${b}` : a || b;
}

export const ARCHIVE_CSV_SECTIONS = ["standings", "matches", "players", "leaderboard", "fantasy"] as const;
export type ArchiveCsvSection = (typeof ARCHIVE_CSV_SECTIONS)[number];

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  // Keep spreadsheet apps from running text as a formula.
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function archiveToCsv(a: TournamentArchive, section: ArchiveCsvSection): string {
  const teamName = new Map(a.teams.map((t) => [t.id, t.name]));
  let rows: unknown[][];
  switch (section) {
    case "standings":
      rows = [
        ["Table", "Rank", "Team", ...a.standings.columns.map((c) => c.label)],
        ...a.standings.tables.flatMap((t) =>
          t.rows.map((r) => [t.title, r.rank, r.teamName, ...a.standings.columns.map((c) => r.values[c.key])])
        ),
      ];
      break;
    case "matches":
      rows = [
        ["Stage", "Group", "Scheduled", "Location", "Status", "Team A", "Score A", "Team B", "Score B", a.labels.period, "Winner"],
        ...a.matches.map((m) => [
          m.stage, m.group, m.scheduledAt, m.location, m.status, m.teamAName, m.scoreA, m.teamBName, m.scoreB,
          m.periods.map((p) => `${p.a}-${p.b}`).join(" "), m.winnerTeamId ? teamName.get(m.winnerTeamId) ?? "" : "",
        ]),
      ];
      break;
    case "players": {
      const extra = new Map<string, string>();
      for (const p of a.players) for (const f of p.extra) extra.set(f.id, f.label);
      rows = [
        ["Player", "Number", "Team", "Height", "Age", "Skills", ...extra.values()],
        ...a.players.map((p) => [
          p.name, p.number, p.teamId ? teamName.get(p.teamId) ?? "" : "", p.height, p.age,
          p.skills.map((s) => `${s.label}: ${s.rating}`).join("; "),
          ...[...extra.keys()].map((id) => p.extra.find((f) => f.id === id)?.value ?? ""),
        ]),
      ];
      break;
    }
    case "leaderboard":
      rows = [
        ["Rank", "Player", "Team", ...a.leaderboard.columns.map((c) => c.label), a.labels.leaderboardPoints],
        ...a.leaderboard.rows.map((r) => [r.rank, r.name, r.teamName, ...a.leaderboard.columns.map((c) => r.values[c.key]), r.points]),
      ];
      break;
    case "fantasy":
      rows = [["Rank", "Team", "Owner", "Points"], ...a.fantasy.map((f) => [f.rank, f.teamName, f.ownerName, f.points])];
      break;
  }
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
