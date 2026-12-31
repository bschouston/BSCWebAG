/** Point keys and criteria are defined by each scoring engine. */
export type StandingsCriterionId = string;

export type StandingsPoints = Record<string, number>;

export type StandingsConfig = {
  points: StandingsPoints;
  sortCriteria: StandingsCriterionId[];
  manualOrder: string[] | null;
};

export function readManualOrder(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const ids = raw.filter((id): id is string => typeof id === "string" && id.length > 0);
  return ids.length ? ids : null;
}
