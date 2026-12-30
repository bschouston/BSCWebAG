/**
 * Single policy for whether tournament data may be changed. Uses structural
 * Firestore types so this package stays free of firebase-admin.
 */

export type TournamentWriteCapability =
  | "admin"
  | "capture"
  | "fantasy"
  | "sync"
  | "rebuild"
  | "maintenance";

export const TOURNAMENT_READ_ONLY_MESSAGE = "This tournament is archived and read-only.";
export const TOURNAMENT_COMPLETED_MESSAGE =
  "This tournament is completed. An admin must reopen it before this can change.";
export const TOURNAMENT_FROZEN_MESSAGE =
  "This tournament is frozen for archiving. Finish or cancel sealing first.";
const READ_ONLY_CODE = "TOURNAMENT_READ_ONLY";

export type TournamentGuardState = { status?: unknown; archiveFreeze?: unknown };

/** Why a write is refused, or null when allowed. */
export function tournamentWriteBlock(
  state: TournamentGuardState | undefined,
  capability: TournamentWriteCapability
): string | null {
  if (state?.status === "ARCHIVED") return TOURNAMENT_READ_ONLY_MESSAGE;
  if (state?.archiveFreeze) return TOURNAMENT_FROZEN_MESSAGE;
  // Completed tournaments stay open to admin corrections only.
  if (state?.status === "COMPLETED" && capability !== "admin" && capability !== "rebuild") {
    return TOURNAMENT_COMPLETED_MESSAGE;
  }
  return null;
}

export function canWriteTournament(status: unknown, capability: TournamentWriteCapability): boolean {
  return tournamentWriteBlock({ status }, capability) === null;
}

export type LifecycleAction = "activate" | "complete" | "reopen";

export const LIFECYCLE_TRANSITIONS: Record<LifecycleAction, { from: string; to: string }> = {
  activate: { from: "DRAFT", to: "ACTIVE" },
  complete: { from: "ACTIVE", to: "COMPLETED" },
  reopen: { from: "COMPLETED", to: "ACTIVE" },
};

/** Legacy archived tournaments that were never sealed can still be sealed. */
export function canSealTournament(state: TournamentGuardState & { archiveSealedAt?: unknown }): boolean {
  return !state.archiveSealedAt && (state.status === "COMPLETED" || state.status === "ARCHIVED");
}

type GuardSnapshot = { exists: boolean; data(): TournamentGuardState | undefined };
type GuardRef = { get(): Promise<GuardSnapshot> };
type GuardDb<R extends GuardRef> = { collection(path: string): { doc(id: string): R } };
type GuardTx<R extends GuardRef> = { get(ref: R): Promise<GuardSnapshot> };

export class TournamentReadOnlyError extends Error {
  readonly code = READ_ONLY_CODE;
  constructor(message: string = TOURNAMENT_READ_ONLY_MESSAGE) {
    super(message);
    this.name = "TournamentReadOnlyError";
  }
}

export function isTournamentReadOnlyError(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === READ_ONLY_CODE;
}

export function tournamentReadOnlyResponse(err?: unknown): Response {
  const error = isTournamentReadOnlyError(err) ? (err as Error).message : TOURNAMENT_READ_ONLY_MESSAGE;
  return Response.json({ error }, { status: 409 });
}

/** Missing tournaments pass so callers keep their existing not-found handling. */
function snapshotBlock(snap: GuardSnapshot, capability: TournamentWriteCapability) {
  return snap.exists ? tournamentWriteBlock(snap.data(), capability) : null;
}

export function snapshotAllowsWrite(snap: GuardSnapshot, capability: TournamentWriteCapability): boolean {
  return snapshotBlock(snap, capability) === null;
}

export function assertSnapshotWritable(snap: GuardSnapshot, capability: TournamentWriteCapability): void {
  const block = snapshotBlock(snap, capability);
  if (block) throw new TournamentReadOnlyError(block);
}

export async function isTournamentWritable<R extends GuardRef>(
  db: GuardDb<R>,
  tournamentId: string,
  capability: TournamentWriteCapability,
  tx?: GuardTx<R>
): Promise<boolean> {
  const ref = db.collection("tournaments").doc(tournamentId);
  return snapshotAllowsWrite(await (tx ? tx.get(ref) : ref.get()), capability);
}

/** Inside a transaction, call this before any write. */
export async function assertTournamentWritable<R extends GuardRef>(
  db: GuardDb<R>,
  tournamentId: string,
  capability: TournamentWriteCapability,
  tx?: GuardTx<R>
): Promise<void> {
  const ref = db.collection("tournaments").doc(tournamentId);
  assertSnapshotWritable(await (tx ? tx.get(ref) : ref.get()), capability);
}

/** Route helper: a 409 response when locked, otherwise null. */
export async function guardTournamentWrite<R extends GuardRef>(
  db: GuardDb<R>,
  tournamentId: string,
  capability: TournamentWriteCapability
): Promise<Response | null> {
  const block = snapshotBlock(await db.collection("tournaments").doc(tournamentId).get(), capability);
  return block ? Response.json({ error: block }, { status: 409 }) : null;
}
