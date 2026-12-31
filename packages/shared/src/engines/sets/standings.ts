import { z } from "zod";
import { readManualOrder, type StandingsConfig, type StandingsPoints } from "../../standings-config";
import type { SetRules } from "../../tracker-config";
import type { EngineMatch, EngineStandings, StandingsCriterion, StandingsRow, TeamTotals } from "../types";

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
const plain = (key: string, label: string, hint?: string) => ({
  key,
  label,
  hint,
  format: (r: StandingsRow) => String(r.values[key]),
});

/** Labels follow the pool format: a sweep takes `setsToWin` sets, and a full match takes `totalSets`. */
export function setsStandingsFor(rules?: SetRules | null): EngineStandings {
  const setsToWin = rules?.setsToWin ?? 2;
  const totalSets = rules?.totalSets ?? 3;
  const sweepHint = `Wins in ${setsToWin} sets (e.g. ${setsToWin}–0)`;
  const distanceHint = `Wins in ${totalSets} sets (e.g. ${setsToWin}–${Math.max(0, totalSets - setsToWin)})`;
  return {
    pointsHelp: `Points awarded from completed matches (no ties). Win/loss in ${setsToWin} sets is a ${setsToWin}–0 result; win/loss in ${totalSets} sets goes the distance.`,
    pointFields: [
      { key: "winIn2Sets", label: `Win in ${setsToWin} sets` },
      { key: "winIn3Sets", label: `Win in ${totalSets} sets` },
      { key: "lossIn3Sets", label: `Loss in ${totalSets} sets` },
      { key: "lossIn2Sets", label: `Loss in ${setsToWin} sets` },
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
      { key: "winsIn2Sets", label: `W in ${setsToWin}`, description: `Wins in ${setsToWin} sets`, hint: sweepHint },
      { key: "winsIn3Sets", label: `W in ${totalSets}`, description: `Wins in ${totalSets} sets`, hint: distanceHint },
      { key: "tournamentPoints", label: "Tourney Pts", description: "Tournament points", emphasis: true },
      { key: "setDifferential", label: "Sets +/-", description: "Set differential", signed: true },
      { key: "pointDifferential", label: "Pts +/-", description: "Points differential", signed: true },
    ],
    publicColumns: [
      plain("wins", "W"),
      plain("losses", "L"),
      plain("winsIn2Sets", `W in ${setsToWin}`, sweepHint),
      plain("winsIn3Sets", `W in ${totalSets}`, distanceHint),
      { ...plain("tournamentPoints", "Tourney Pts"), emphasis: true },
      { key: "sets", label: "Sets", format: (r) => `${r.values.setsWon}–${r.values.setsLost}` },
      { key: "pointDifferential", label: "Pts +/-", format: (r) => signed(r.values.pointDifferential) },
    ],
    configSchema,
    defaultConfig,
    resolveConfig,
    buildRow,
  };
}

function buildRow(
  team: { id: string; name: string },
  t: TeamTotals,
  matches: EngineMatch[],
  points: StandingsPoints
) {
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
}

export const setsStandings: EngineStandings = setsStandingsFor({
  totalSets: 3,
  setsToWin: 2,
  pointsToWinSet: 25,
  pointsToWinDecidingSet: 15,
  winBy: 2,
});
