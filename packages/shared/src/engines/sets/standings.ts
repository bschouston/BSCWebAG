import { z } from "zod";
import { readManualOrder, type StandingsConfig, type StandingsPoints } from "../../standings-config";
import type { EngineMatch, EngineStandings, StandingsCriterion, StandingsRow } from "../types";

const CRITERION_IDS = ["winsLosses", "tournamentPoints", "headToHead", "setDifferential", "pointDifferential"] as const;

const PointsSchema = z.object({
  winIn2Sets: z.number().finite(),
  winIn3Sets: z.number().finite(),
  lossIn2Sets: z.number().finite(),
  lossIn3Sets: z.number().finite(),
});

const DEFAULT_POINTS: StandingsPoints = { winIn2Sets: 3, winIn3Sets: 2, lossIn3Sets: 1, lossIn2Sets: 0 };

const configSchema = z.object({
  points: PointsSchema,
  sortCriteria: z
    .array(z.enum(CRITERION_IDS))
    .length(CRITERION_IDS.length)
    .refine((arr) => CRITERION_IDS.every((id) => arr.includes(id)) && new Set(arr).size === arr.length, {
      message: "sortCriteria must include each criterion exactly once",
    }),
  manualOrder: z.array(z.string().min(1)).nullable(),
}) as unknown as z.ZodType<StandingsConfig>;

const defaultConfig = (): StandingsConfig => ({
  points: { ...DEFAULT_POINTS },
  sortCriteria: [...CRITERION_IDS],
  manualOrder: null,
});

function finiteOr(raw: unknown, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function resolveConfig(raw: unknown): StandingsConfig {
  if (!raw || typeof raw !== "object") return defaultConfig();
  const obj = raw as Record<string, unknown>;
  const p = (obj.points as Record<string, unknown> | undefined) ?? {};
  // Older docs had a single `loss` value.
  const legacyLoss = Number.isFinite(Number(p.loss)) ? Number(p.loss) : undefined;
  const known = Array.isArray(obj.sortCriteria)
    ? [...new Set(obj.sortCriteria.filter((id): id is string => (CRITERION_IDS as readonly unknown[]).includes(id)))]
    : [];
  return {
    points: {
      winIn2Sets: finiteOr(p.winIn2Sets, DEFAULT_POINTS.winIn2Sets),
      winIn3Sets: finiteOr(p.winIn3Sets, DEFAULT_POINTS.winIn3Sets),
      lossIn2Sets: finiteOr(p.lossIn2Sets, legacyLoss ?? DEFAULT_POINTS.lossIn2Sets),
      lossIn3Sets: finiteOr(p.lossIn3Sets, DEFAULT_POINTS.lossIn3Sets),
    },
    sortCriteria: [...known, ...CRITERION_IDS.filter((id) => !known.includes(id))],
    manualOrder: readManualOrder(obj.manualOrder),
  };
}

const n = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Sets taken by the loser. A tied recorded score counts as a straight-sets result. */
function loserSets(m: EngineMatch): number {
  const a = n(m.scoreA);
  const b = n(m.scoreB);
  return a === b ? 0 : Math.min(a, b);
}

function matchPoints(m: EngineMatch, teamId: string, points: StandingsPoints): number {
  if (m.status !== "COMPLETED" || !m.winnerTeamId) return 0;
  if (m.teamAId !== teamId && m.teamBId !== teamId) return 0;
  const sweep = loserSets(m) === 0;
  if (m.winnerTeamId === teamId) return sweep ? points.winIn2Sets : points.winIn3Sets;
  return sweep ? points.lossIn2Sets : points.lossIn3Sets;
}

const by = (key: string) => (a: StandingsRow, b: StandingsRow) => b.values[key] - a.values[key];

const headToHead: StandingsCriterion["compare"] = (a, b, { group, matches, points }) => {
  const ids = [...new Set(group.map((r) => r.teamId))];
  if (ids.length < 2) return 0;
  const covered = new Set<string>();
  const mini = new Map(ids.map((id) => [id, { pts: 0, wins: 0 }]));
  for (const m of matches) {
    if (m.status !== "COMPLETED") continue;
    const x = m.teamAId ?? "";
    const y = m.teamBId ?? "";
    const mx = mini.get(x);
    const my = mini.get(y);
    if (!mx || !my || x === y) continue;
    covered.add(x < y ? `${x}|${y}` : `${y}|${x}`);
    mx.pts += matchPoints(m, x, points);
    my.pts += matchPoints(m, y, points);
    if (m.winnerTeamId === x) mx.wins += 1;
    else if (m.winnerTeamId === y) my.wins += 1;
  }
  // Inconclusive unless every pair in the tied group has met.
  if (covered.size < (ids.length * (ids.length - 1)) / 2) return 0;
  const A = mini.get(a.teamId)!;
  const B = mini.get(b.teamId)!;
  return B.pts - A.pts || B.wins - A.wins;
};

const signed = (v: number) => `${v > 0 ? "+" : ""}${v}`;
const HINT_2 = "Wins in 2 sets (e.g. 2–0)";
const HINT_3 = "Wins in 3 sets (e.g. 2–1)";
const plain = (key: string, label: string, hint?: string) => ({
  key,
  label,
  hint,
  format: (r: StandingsRow) => String(r.values[key]),
});

export const setsStandings: EngineStandings = {
  pointsHelp: "Points awarded from completed matches (no ties). Win/loss in 2 sets is a 2–0 result; win/loss in 3 sets is 2–1.",
  pointFields: [
    { key: "winIn2Sets", label: "Win in 2 sets" },
    { key: "winIn3Sets", label: "Win in 3 sets" },
    { key: "lossIn3Sets", label: "Loss in 3 sets" },
    { key: "lossIn2Sets", label: "Loss in 2 sets" },
  ],
  criteria: [
    { id: "winsLosses", label: "Wins & Losses", compare: (a, b) => b.values.wins - a.values.wins || a.values.losses - b.values.losses },
    { id: "tournamentPoints", label: "Tournament Points", compare: by("tournamentPoints") },
    { id: "headToHead", label: "Head-to-Head", compare: headToHead },
    { id: "setDifferential", label: "Set Differential", compare: by("setDifferential") },
    { id: "pointDifferential", label: "Points Differential", compare: by("pointDifferential") },
  ],
  columns: [
    { key: "wins", label: "W", description: "Wins" },
    { key: "losses", label: "L", description: "Losses" },
    { key: "winsIn2Sets", label: "W in 2", description: "Wins in 2 sets", hint: HINT_2 },
    { key: "winsIn3Sets", label: "W in 3", description: "Wins in 3 sets", hint: HINT_3 },
    { key: "tournamentPoints", label: "Tourney Pts", description: "Tournament points", emphasis: true },
    { key: "setDifferential", label: "Sets +/-", description: "Set differential", signed: true },
    { key: "pointDifferential", label: "Pts +/-", description: "Points differential", signed: true },
  ],
  publicColumns: [
    plain("wins", "W"),
    plain("losses", "L"),
    plain("winsIn2Sets", "W in 2", HINT_2),
    plain("winsIn3Sets", "W in 3", HINT_3),
    { ...plain("tournamentPoints", "Tourney Pts"), emphasis: true },
    { key: "sets", label: "Sets", format: (r) => `${r.values.setsWon}–${r.values.setsLost}` },
    { key: "pointDifferential", label: "Pts +/-", format: (r) => signed(r.values.pointDifferential) },
  ],
  configSchema,
  defaultConfig,
  resolveConfig,
  buildRow(team, t, matches, points) {
    let winsIn2Sets = 0;
    let winsIn3Sets = 0;
    let tournamentPoints = 0;
    for (const m of matches) {
      tournamentPoints += matchPoints(m, team.id, points);
      if (m.status === "COMPLETED" && m.winnerTeamId === team.id) {
        if (loserSets(m) === 0) winsIn2Sets += 1;
        else winsIn3Sets += 1;
      }
    }
    return {
      teamId: team.id,
      name: team.name,
      values: {
        wins: t.wins,
        losses: t.losses,
        winsIn2Sets,
        winsIn3Sets,
        setsWon: t.setsWon,
        setsLost: t.setsLost,
        setDifferential: t.setsWon - t.setsLost,
        pointsFor: t.pointsFor,
        pointsAgainst: t.pointsAgainst,
        pointDifferential: t.pointsFor - t.pointsAgainst,
        tournamentPoints,
      },
    };
  },
};
