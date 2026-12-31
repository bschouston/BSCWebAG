import { Timestamp, type Firestore } from "firebase-admin/firestore";
import { tournamentTrackerSettingsRef } from "@bsc/shared/server";

const RESET_MATCH = {
  status: "UPCOMING",
  scoreA: 0,
  scoreB: 0,
  currentSet: 1,
  setScores: [{ a: 0, b: 0 }],
  playSeq: 0,
  startedAt: null,
  completedAt: null,
  winnerTeamId: null,
  lastPlayAt: null,
  editUnlock: null,
};

const MATCH_KEEP = [
  "teamAId",
  "teamBId",
  "scheduledAt",
  "courtNumber",
  "phase",
  "bracketMatchId",
  "divisionId",
  "round",
] as const;

async function copyCollection(
  db: Firestore,
  fromId: string,
  toId: string,
  name: string,
  mapDoc?: (id: string, data: Record<string, unknown>) => Record<string, unknown> | null
) {
  const snap = await db.collection("tournaments").doc(fromId).collection(name).get();
  let batch = db.batch();
  let ops = 0;
  for (const doc of snap.docs) {
    const mapped = mapDoc ? mapDoc(doc.id, doc.data() as Record<string, unknown>) : (doc.data() as Record<string, unknown>);
    if (!mapped) continue;
    batch.set(db.collection("tournaments").doc(toId).collection(name).doc(doc.id), mapped);
    ops += 1;
    if (ops >= 400) {
      await batch.commit();
      batch = db.batch();
      ops = 0;
    }
  }
  if (ops > 0) await batch.commit();
}

/** Copy teams, divisions, players, and the unplayed schedule onto a new practice tournament. */
export async function cloneTournamentForPractice(
  db: Firestore,
  sourceId: string,
  targetId: string
): Promise<void> {
  const source = db.collection("tournaments").doc(sourceId);
  const settings = await tournamentTrackerSettingsRef(db, sourceId).get();
  if (!settings.exists) {
    throw new Error("That tournament has no saved tracker settings to clone.");
  }
  await tournamentTrackerSettingsRef(db, targetId).set(settings.data()!);

  await copyCollection(db, sourceId, targetId, "divisions");
  await copyCollection(db, sourceId, targetId, "teams");
  await copyCollection(db, sourceId, targetId, "players");
  await copyCollection(db, sourceId, targetId, "playersPrivate");
  await copyCollection(db, sourceId, targetId, "matches", (_id, data) => {
    const next: Record<string, unknown> = { ...RESET_MATCH };
    for (const key of MATCH_KEEP) {
      if (data[key] !== undefined) next[key] = data[key];
    }
    return next;
  });

  const sourceData = (await source.get()).data() ?? {};
  const extras: Record<string, unknown> = {};
  if (sourceData.playoffConfig && typeof sourceData.playoffConfig === "object") {
    extras.playoffConfig = sourceData.playoffConfig;
  }
  if (sourceData.playoffBracket && typeof sourceData.playoffBracket === "object") {
    extras.playoffBracket = sourceData.playoffBracket;
  }
  if (Object.keys(extras).length > 0) {
    await db.collection("tournaments").doc(targetId).update({
      ...extras,
      updatedAt: Timestamp.now(),
    });
  }
}
