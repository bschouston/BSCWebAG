import { Timestamp, type Firestore } from "firebase-admin/firestore";
import {
  cancelledResult,
  fillAwardedResult,
  playoffWinnerChangeWarning,
  setRulesForMatch,
  validateCompletedSetScores,
  type OutcomeMatch,
} from "@bsc/shared";
import { incrementMatchesPlayedForMatch, loadScoringContext } from "@bsc/shared/server";

export async function loadMatchForAdmin(db: Firestore, tournamentId: string, matchId: string) {
  const tournamentRef = db.collection("tournaments").doc(tournamentId);
  const matchRef = tournamentRef.collection("matches").doc(matchId);
  const [matchSnap, ctx] = await Promise.all([
    matchRef.get(),
    loadScoringContext(db, tournamentId, "admin"),
  ]);
  if (!matchSnap.exists) return { error: "Match not found", status: 404 as const };
  const match = { id: matchSnap.id, ...(matchSnap.data() as Record<string, unknown>) } as OutcomeMatch & {
    id: string;
    setRules?: import("@bsc/shared").SetRules | null;
  };
  return { tournamentRef, matchRef, match, config: ctx.config };
}

export async function laterPlayoffMatches(
  db: Firestore,
  tournamentId: string,
  matchId: string
): Promise<OutcomeMatch[]> {
  const snap = await db
    .collection("tournaments")
    .doc(tournamentId)
    .collection("matches")
    .where("phase", "==", "PLAYOFF")
    .get();
  return snap.docs
    .filter((doc) => doc.id !== matchId)
    .map((doc) => doc.data() as OutcomeMatch);
}

export async function releaseMatchLocks(db: Firestore, tournamentId: string, matchId: string, uid: string) {
  const now = Timestamp.now();
  const locksRef = db.collection("tournaments").doc(tournamentId).collection("locks");
  const batch = db.batch();
  let released = 0;
  for (const teamKey of ["A", "B"] as const) {
    const lockRef = locksRef.doc(`${matchId}_${teamKey}`);
    const snap = await lockRef.get();
    if (snap.exists && !(snap.data() as { releasedAt?: unknown })?.releasedAt) {
      batch.update(lockRef, { releasedAt: now, releasedBy: uid, forced: true });
      released += 1;
    }
  }
  if (released > 0) await batch.commit();
}

export function parseReason(value: unknown) {
  const reason = String(value ?? "").trim();
  if (reason.length < 3) return { error: "Enter a reason of at least 3 characters" };
  return { reason };
}

export async function applyAdminOutcome(opts: {
  db: Firestore;
  tournamentId: string;
  matchId: string;
  uid: string;
  action: "forfeit" | "retirement" | "cancel";
  teamId?: string;
  reason: string;
  confirmPlayoffWarning?: boolean;
}) {
  const loaded = await loadMatchForAdmin(opts.db, opts.tournamentId, opts.matchId);
  if ("error" in loaded) return loaded;
  const { match, matchRef, config } = loaded;
  if (match.status === "COMPLETED" || match.status === "CANCELLED") {
    return { error: "This match already has a final outcome", status: 409 as const };
  }

  if (opts.action === "cancel") {
    const warning = playoffWinnerChangeWarning(match, null, await laterPlayoffMatches(opts.db, opts.tournamentId, opts.matchId));
    if (warning && !opts.confirmPlayoffWarning) {
      return { error: warning, warning, needsConfirm: true, status: 409 as const };
    }
    await matchRef.update({
      ...cancelledResult(opts.reason),
      completedAt: Timestamp.now(),
      editUnlock: null,
    });
    await releaseMatchLocks(opts.db, opts.tournamentId, opts.matchId, opts.uid);
    return { ok: true as const, warning: warning ?? null };
  }

  const hadStarted = match.status === "IN_PROGRESS" || !!match.startedAt;
  const teamId = String(opts.teamId ?? "");
  const side = teamId === match.teamAId ? "A" : teamId === match.teamBId ? "B" : null;
  if (!side) return { error: "Choose which team forfeited or retired", status: 400 as const };
  const filled = fillAwardedResult(
    match,
    side,
    setRulesForMatch(config, match),
    opts.action === "forfeit" ? "FORFEIT" : "RETIREMENT",
    opts.reason
  );
  if ("error" in filled) return { error: filled.error, status: 400 as const };
  const warning = playoffWinnerChangeWarning(
    match,
    filled.winnerTeamId,
    await laterPlayoffMatches(opts.db, opts.tournamentId, opts.matchId)
  );
  if (warning && !opts.confirmPlayoffWarning) {
    return { error: warning, warning, needsConfirm: true, status: 409 as const };
  }
  const startedAt = match.startedAt ?? (hadStarted ? Timestamp.now() : null);
  await matchRef.update({
    ...filled,
    completedAt: Timestamp.now(),
    ...(hadStarted && !match.startedAt ? { startedAt } : {}),
    editUnlock: null,
  });
  if (hadStarted) {
    await incrementMatchesPlayedForMatch(opts.db, opts.tournamentId, {
      ...match,
      status: "COMPLETED",
      startedAt,
    });
  }
  await releaseMatchLocks(opts.db, opts.tournamentId, opts.matchId, opts.uid);
  return { ok: true as const, warning: warning ?? null, result: filled };
}

export async function applyAdminResult(opts: {
  db: Firestore;
  tournamentId: string;
  matchId: string;
  uid: string;
  setScores: { a?: number; b?: number }[];
  confirmPlayoffWarning?: boolean;
}) {
  const loaded = await loadMatchForAdmin(opts.db, opts.tournamentId, opts.matchId);
  if ("error" in loaded) return loaded;
  const { match, matchRef, config } = loaded;
  if (match.status !== "COMPLETED") {
    return { error: "Only a completed match can be edited here", status: 409 as const };
  }
  const checked = validateCompletedSetScores(opts.setScores, setRulesForMatch(config, match));
  if ("error" in checked) return { error: checked.error, status: 400 as const };
  const winnerTeamId = checked.winnerSide === "A" ? match.teamAId : match.teamBId;
  const warning = playoffWinnerChangeWarning(
    match,
    winnerTeamId ?? null,
    await laterPlayoffMatches(opts.db, opts.tournamentId, opts.matchId)
  );
  if (warning && !opts.confirmPlayoffWarning) {
    return { error: warning, warning, needsConfirm: true, status: 409 as const };
  }
  await matchRef.update({
    setScores: opts.setScores.map((s) => ({ a: Number(s.a ?? 0), b: Number(s.b ?? 0) })),
    scoreA: checked.scoreA,
    scoreB: checked.scoreB,
    currentSet: opts.setScores.length,
    winnerTeamId,
    outcome: null,
    outcomeTeamId: null,
  });
  return { ok: true as const, warning: warning ?? null };
}
