export type LineupSide = "A" | "B";

export type LineupMatch = {
  status?: string | null;
  startedAt?: unknown;
  teamAId?: string | null;
  teamBId?: string | null;
  absentAIds?: unknown;
  absentBIds?: unknown;
};

export type LineupPlayer = {
  id: string;
  teamId?: string | null;
};

export function absentIdsForSide(match: LineupMatch, side: LineupSide): string[] {
  const raw = side === "A" ? match.absentAIds : match.absentBIds;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

export function isPlayerAbsent(match: LineupMatch, side: LineupSide, playerId: string): boolean {
  return absentIdsForSide(match, side).includes(playerId);
}

export function sideForTeam(match: LineupMatch, teamId: string | null | undefined): LineupSide | null {
  if (!teamId) return null;
  if (teamId === match.teamAId) return "A";
  if (teamId === match.teamBId) return "B";
  return null;
}

export function matchCountsParticipation(match: LineupMatch): boolean {
  if (match.status !== "COMPLETED") return false;
  return !!match.startedAt;
}

export function playerCountsAsPlayed(
  match: LineupMatch,
  player: LineupPlayer
): boolean {
  if (!matchCountsParticipation(match)) return false;
  const side = sideForTeam(match, player.teamId);
  if (!side) return false;
  return !isPlayerAbsent(match, side, player.id);
}

export function nextAbsentIds(
  match: LineupMatch,
  side: LineupSide,
  playerId: string,
  absent: boolean
): string[] {
  const current = new Set(absentIdsForSide(match, side));
  if (absent) current.add(playerId);
  else current.delete(playerId);
  return [...current];
}
