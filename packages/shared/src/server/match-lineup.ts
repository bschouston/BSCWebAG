import { FieldValue, type DocumentReference, type Firestore } from "firebase-admin/firestore";
import {
  isPlayerAbsent,
  nextAbsentIds,
  playerCountsAsPlayed,
  type LineupSide,
} from "../match-lineup";
import { getActiveUnlock, type EditUnlock } from "../match-edit";
import { rebuildTournamentAggregates } from "./scoring";

export async function playerHasRecordedPlay(
  matchRef: DocumentReference,
  playerId: string
): Promise<boolean> {
  const plays = await matchRef.collection("plays").get();
  return plays.docs.some((doc) => {
    const data = doc.data() as { deleted?: boolean; entries?: { playerId?: string | null }[] };
    if (data.deleted) return false;
    return (data.entries ?? []).some((entry) => entry.playerId === playerId);
  });
}

export async function incrementMatchesPlayedForMatch(
  db: Firestore,
  tournamentId: string,
  match: {
    status?: string;
    startedAt?: unknown;
    teamAId?: string | null;
    teamBId?: string | null;
    absentAIds?: unknown;
    absentBIds?: unknown;
  }
) {
  const tournamentRef = db.collection("tournaments").doc(tournamentId);
  const teamIds = [match.teamAId, match.teamBId].filter((id): id is string => !!id);
  if (teamIds.length === 0) return;
  const playersSnap = await tournamentRef.collection("players").where("teamId", "in", teamIds).get();
  let batch = db.batch();
  let ops = 0;
  for (const doc of playersSnap.docs) {
    const player = { id: doc.id, teamId: (doc.data() as { teamId?: string | null }).teamId ?? null };
    if (!playerCountsAsPlayed({ ...match, status: "COMPLETED" }, player)) {
      continue;
    }
    batch.set(
      tournamentRef.collection("playerStats").doc(doc.id),
      {
        playerId: doc.id,
        teamId: player.teamId,
        displayName: (doc.data() as { displayName?: string | null }).displayName ?? null,
        matchesPlayed: FieldValue.increment(1),
      },
      { merge: true }
    );
    ops += 1;
    if (ops >= 450) {
      await batch.commit();
      batch = db.batch();
      ops = 0;
    }
  }
  if (ops > 0) await batch.commit();
}

export async function applyMatchLineupChange(opts: {
  db: Firestore;
  tournamentId: string;
  matchId: string;
  teamKey: LineupSide;
  playerId: string;
  absent: boolean;
  requireUnlock?: boolean;
}): Promise<{ ok: true } | { error: string; status: number }> {
  const tournamentRef = opts.db.collection("tournaments").doc(opts.tournamentId);
  const matchRef = tournamentRef.collection("matches").doc(opts.matchId);
  const [matchSnap, playerSnap] = await Promise.all([
    matchRef.get(),
    tournamentRef.collection("players").doc(opts.playerId).get(),
  ]);
  if (!matchSnap.exists) return { error: "Match not found", status: 404 };
  if (!playerSnap.exists) return { error: "Player not found", status: 404 };

  const match = matchSnap.data() as Record<string, unknown>;
  if (match.status === "CANCELLED") return { error: "Cancelled matches have no lineup", status: 409 };

  if (opts.requireUnlock && match.status === "COMPLETED" && !getActiveUnlock(match as { editUnlock?: EditUnlock | null })) {
    return { error: "Match locked. Enter the passcode to unlock editing.", status: 423 };
  }

  const teamId = opts.teamKey === "A" ? match.teamAId : match.teamBId;
  const player = playerSnap.data() as { teamId?: string | null };
  if (!teamId || player.teamId !== teamId) {
    return { error: "Player is not on that team", status: 400 };
  }

  if (opts.absent && (await playerHasRecordedPlay(matchRef, opts.playerId))) {
    return { error: "Remove this player's plays before marking them absent", status: 409 };
  }

  if (isPlayerAbsent(match, opts.teamKey, opts.playerId) === opts.absent) {
    return { ok: true };
  }

  const field = opts.teamKey === "A" ? "absentAIds" : "absentBIds";
  await matchRef.update({
    [field]: nextAbsentIds(match, opts.teamKey, opts.playerId, opts.absent),
  });

  if (match.status === "COMPLETED") {
    await rebuildTournamentAggregates(opts.db, opts.tournamentId);
  }
  return { ok: true };
}
