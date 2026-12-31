import { assertSnapshotWritable } from "@bsc/shared/tournament-guard";
import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { configForMatch, isTrackerStatVisible, setRulesForMatch, type SetRules } from "@bsc/shared";
import { loadScoringContext, rebuildTournamentAggregates, scoringContextFor } from "@bsc/shared/server";

export type SimulateSkip = { matchId: string; reason: string };

export type SimulateMatchResult = {
  matchId: string;
  playsWritten: number;
  scoreA: number;
  scoreB: number;
  winnerTeamId: string;
};

async function deleteLocksForMatch(
  adminDb: Firestore,
  tournamentId: string,
  matchId: string
): Promise<void> {
  const locks = adminDb.collection("tournaments").doc(tournamentId).collection("locks");
  for (const teamKey of ["A", "B"] as const) {
    const ref = locks.doc(`${matchId}_${teamKey}`);
    const snap = await ref.get();
    if (snap.exists) await ref.delete();
  }
}

/**
 * Simulate one UPCOMING match to COMPLETED with random plays + legal set scores.
 * Does not rebuild aggregates unless `rebuild` is true.
 */
export async function simulateTournamentMatch(
  adminDb: Firestore,
  tournamentId: string,
  matchId: string,
  options?: { rebuild?: boolean; recordedBy?: string }
): Promise<SimulateMatchResult> {
  const tournamentRef = adminDb.collection("tournaments").doc(tournamentId);
  const matchRef = tournamentRef.collection("matches").doc(matchId);

  const [tournamentSnap, matchSnap] = await Promise.all([
    tournamentRef.get(),
    matchRef.get(),
  ]);
  if (!tournamentSnap.exists) throw new Error("Tournament not found");
  assertSnapshotWritable(tournamentSnap, "capture");
  if (!matchSnap.exists) throw new Error("Match not found");

  const tournament = tournamentSnap.data();
  const match = matchSnap.data() as {
    status?: string;
    teamAId?: string;
    teamBId?: string;
    phase?: string;
    setRules?: SetRules | null;
  };
  const status = String(match.status ?? "UPCOMING");
  if (status !== "UPCOMING") {
    throw new Error(
      status === "IN_PROGRESS"
        ? "Match is in progress"
        : status === "COMPLETED"
          ? "Match is already completed"
          : `Cannot simulate match with status ${status}`
    );
  }

  const teamAId = String(match.teamAId ?? "");
  const teamBId = String(match.teamBId ?? "");
  if (!teamAId || !teamBId) {
    throw new Error("Match is missing team assignments");
  }

  const playersSnap = await tournamentRef.collection("players").get();
  const playersA: string[] = [];
  const playersB: string[] = [];
  for (const doc of playersSnap.docs) {
    const data = doc.data() as { teamId?: string | null };
    if (data.teamId === teamAId) playersA.push(doc.id);
    if (data.teamId === teamBId) playersB.push(doc.id);
  }
  if (!playersA.length) throw new Error("Team A has no rostered players");
  if (!playersB.length) throw new Error("Team B has no rostered players");

  const { engine, config } = await scoringContextFor(adminDb, tournamentId, tournament);
  const visibleStats = config.stats.filter(
    (s) => isTrackerStatVisible(s) && s.requiresPlayer
  );
  if (!visibleStats.length) {
    throw new Error("No visible player stats available for simulation");
  }

  await deleteLocksForMatch(adminDb, tournamentId, matchId);

  const existingPlays = await matchRef.collection("plays").get();
  if (!existingPlays.empty) {
    let batch = adminDb.batch();
    let ops = 0;
    for (const d of existingPlays.docs) {
      batch.delete(d.ref);
      ops += 1;
      if (ops >= 450) {
        await batch.commit();
        batch = adminDb.batch();
        ops = 0;
      }
    }
    if (ops > 0) await batch.commit();
  }

  const now = Timestamp.now();
  const recordedBy = options?.recordedBy ?? "simulate";

  const matchConfig = configForMatch(config, match);
  const sim = engine.simulate(matchConfig, {
    rosterA: playersA,
    rosterB: playersB,
    statKeys: visibleStats.map((s) => s.key),
    teamAId,
    teamBId,
    // Called from this file so tests can seed the simulator alone.
    random: () => Math.random(),
  });
  const { scoreA, scoreB, winnerTeamId } = sim;
  const playsWritten = sim.plays.length;

  let batch = adminDb.batch();
  let ops = 0;
  for (const play of sim.plays) {
    const playRef = matchRef.collection("plays").doc();
    batch.set(playRef, {
      ...play,
      pointTo: play.pointTo ?? null,
      recordedBy,
      createdAt: now,
      deleted: false,
      simulated: true,
    });
    ops += 1;
    if (ops >= 450) {
      await batch.commit();
      batch = adminDb.batch();
      ops = 0;
    }
  }

  batch.update(matchRef, {
    status: "COMPLETED",
    startedAt: now,
    completedAt: now,
    ...sim.match,
    setRules: setRulesForMatch(config, match),
    lastPlayAt: now,
    editUnlock: null,
  });
  ops += 1;
  await batch.commit();

  if (options?.rebuild !== false) {
    await rebuildTournamentAggregates(adminDb, tournamentId);
  }

  return { matchId, playsWritten, scoreA, scoreB, winnerTeamId };
}

export async function simulateAllUpcomingMatches(
  adminDb: Firestore,
  tournamentId: string,
  options?: { recordedBy?: string }
): Promise<{
  simulated: SimulateMatchResult[];
  skipped: SimulateSkip[];
}> {
  const tournamentRef = adminDb.collection("tournaments").doc(tournamentId);
  const tournamentSnap = await tournamentRef.get();
  if (!tournamentSnap.exists) throw new Error("Tournament not found");
  assertSnapshotWritable(tournamentSnap, "capture");
  await loadScoringContext(adminDb, tournamentId);

  const matchesSnap = await tournamentRef.collection("matches").get();
  const simulated: SimulateMatchResult[] = [];
  const skipped: SimulateSkip[] = [];

  for (const doc of matchesSnap.docs) {
    const data = doc.data() as {
      status?: string;
      teamAId?: string;
      teamBId?: string;
    };
    const status = String(data.status ?? "UPCOMING");
    if (status !== "UPCOMING") {
      skipped.push({
        matchId: doc.id,
        reason:
          status === "IN_PROGRESS"
            ? "Match is in progress"
            : "Match is already completed",
      });
      continue;
    }
    try {
      const result = await simulateTournamentMatch(adminDb, tournamentId, doc.id, {
        rebuild: false,
        recordedBy: options?.recordedBy,
      });
      simulated.push(result);
    } catch (err) {
      skipped.push({
        matchId: doc.id,
        reason: err instanceof Error ? err.message : "Simulation failed",
      });
    }
  }

  if (simulated.length > 0) {
    await rebuildTournamentAggregates(adminDb, tournamentId);
  }

  return { simulated, skipped };
}
