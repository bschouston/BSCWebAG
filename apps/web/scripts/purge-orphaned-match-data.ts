/**
 * One-off: purge orphaned locks for deleted matches (audit logs are kept),
 * then rebuild player/team aggregates for every tournament.
 *
 * Dry run (default):
 *   npx tsx --env-file=.env.local scripts/purge-orphaned-match-data.ts
 * Apply:
 *   npx tsx --env-file=.env.local scripts/purge-orphaned-match-data.ts --apply
 */
import { readFileSync } from "node:fs";
import { snapshotAllowsWrite } from "@bsc/shared/tournament-guard";
import { initializeApp, getApps, cert, type ServiceAccount } from "firebase-admin/app";
import {
  getFirestore,
  type DocumentReference,
  type Firestore,
} from "firebase-admin/firestore";
import { rebuildTournamentAggregates } from "@bsc/shared/server";

function getDb() {
  if (!getApps().length) {
    const path = process.env.FIREBASE_SERVICE_ACCOUNT_KEY_PATH?.trim();
    const inline = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
    const raw = path ? readFileSync(path, "utf8") : inline;
    if (!raw?.trim()) throw new Error("Missing Firebase Admin credentials in env");
    initializeApp({
      credential: cert(JSON.parse(raw) as ServiceAccount),
      projectId: process.env.FIREBASE_PROJECT_ID,
    });
  }
  return getFirestore();
}

async function deleteRefsInBatches(db: Firestore, refs: DocumentReference[]): Promise<void> {
  let batch = db.batch();
  let ops = 0;
  for (const ref of refs) {
    batch.delete(ref);
    ops += 1;
    if (ops >= 450) {
      await batch.commit();
      batch = db.batch();
      ops = 0;
    }
  }
  if (ops > 0) await batch.commit();
}

function matchIdFromLockDocId(docId: string): string | null {
  // Locks are stored as `{matchId}_A` or `{matchId}_B`
  if (docId.endsWith("_A") || docId.endsWith("_B")) {
    return docId.slice(0, -2);
  }
  return null;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const db = getDb();

  console.log(apply ? "Mode: APPLY (writes enabled)\n" : "Mode: DRY RUN (no writes)\n");

  const tournamentsSnap = await db.collection("tournaments").get();
  const allTournamentIds = tournamentsSnap.docs.map((d) => d.id);
  const tournamentIds = tournamentsSnap.docs
    .filter((d) => snapshotAllowsWrite(d, "maintenance"))
    .map((d) => d.id);
  const readOnlyIds = new Set(allTournamentIds.filter((id) => !tournamentIds.includes(id)));
  if (readOnlyIds.size) console.log(`Skipping archived: ${[...readOnlyIds].join(", ")}`);
  console.log(`Tournaments: ${tournamentIds.length}`);

  /** tournamentId -> set of match ids */
  const matchesByTournament = new Map<string, Set<string>>();

  for (const tid of allTournamentIds) {
    const matchesSnap = await db.collection("tournaments").doc(tid).collection("matches").get();
    const ids = new Set(matchesSnap.docs.map((d) => d.id));
    matchesByTournament.set(tid, ids);
    console.log(`  ${tid}: ${ids.size} match(es)`);
  }

  // --- Orphan locks ---
  const orphanLockRefs: DocumentReference[] = [];
  const lockSamples: string[] = [];

  for (const tid of tournamentIds) {
    const locksSnap = await db.collection("tournaments").doc(tid).collection("locks").get();
    const matchIds = matchesByTournament.get(tid) ?? new Set<string>();
    for (const doc of locksSnap.docs) {
      const data = doc.data() as { matchId?: unknown };
      const fromField = data.matchId != null ? String(data.matchId).trim() : "";
      const fromId = matchIdFromLockDocId(doc.id);
      const matchId = fromField || fromId || "";
      if (!matchId || matchIds.has(matchId)) continue;
      orphanLockRefs.push(doc.ref);
      if (lockSamples.length < 15) {
        lockSamples.push(`${tid}/locks/${doc.id} (matchId=${matchId})`);
      }
    }
  }

  console.log(`\nOrphan locks: ${orphanLockRefs.length}`);
  if (lockSamples.length) {
    console.log("  samples:");
    for (const s of lockSamples) console.log(`    ${s}`);
  }

  if (!apply) {
    console.log(
      `\nDry run complete. Would delete ${orphanLockRefs.length} lock(s), then rebuild aggregates for ${tournamentIds.length} tournament(s).`
    );
    console.log("Re-run with --apply to write changes.");
    return;
  }

  console.log("Deleting orphan locks…");
  await deleteRefsInBatches(db, orphanLockRefs);
  console.log(`  deleted ${orphanLockRefs.length}`);

  console.log("\nRebuilding aggregates…");
  let rebuilt = 0;
  let rebuildErrors = 0;
  for (const tid of tournamentIds) {
    try {
      const result = await rebuildTournamentAggregates(db, tid);
      rebuilt += 1;
      console.log(
        `  ${tid}: players=${result.playersUpdated} teams=${result.teamsUpdated} playsScanned=${result.playsScanned}`
      );
    } catch (err) {
      rebuildErrors += 1;
      console.error(`  ${tid}: FAILED`, err instanceof Error ? err.message : err);
    }
  }

  console.log(
    `\nDone. locksDeleted=${orphanLockRefs.length} tournamentsRebuilt=${rebuilt} rebuildErrors=${rebuildErrors}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
