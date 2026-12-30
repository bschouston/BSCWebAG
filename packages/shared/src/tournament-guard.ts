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
const READ_ONLY_CODE = "TOURNAMENT_READ_ONLY";

/** Only archived tournaments are locked; every other status behaves as before. */
export function canWriteTournament(
  status: unknown,
  _capability: TournamentWriteCapability
): boolean {
  return status !== "ARCHIVED";
}

type GuardSnapshot = { exists: boolean; data(): { status?: unknown } | undefined };
type GuardRef = { get(): Promise<GuardSnapshot> };
type GuardDb<R extends GuardRef> = { collection(path: string): { doc(id: string): R } };
type GuardTx<R extends GuardRef> = { get(ref: R): Promise<GuardSnapshot> };

export class TournamentReadOnlyError extends Error {
  readonly code = READ_ONLY_CODE;
  constructor() {
    super(TOURNAMENT_READ_ONLY_MESSAGE);
    this.name = "TournamentReadOnlyError";
  }
}

export function isTournamentReadOnlyError(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === READ_ONLY_CODE;
}

export function tournamentReadOnlyResponse(): Response {
  return Response.json({ error: TOURNAMENT_READ_ONLY_MESSAGE }, { status: 409 });
}

/** Missing tournaments pass so callers keep their existing not-found handling. */
export function snapshotAllowsWrite(
  snap: GuardSnapshot,
  capability: TournamentWriteCapability
): boolean {
  return !snap.exists || canWriteTournament(snap.data()?.status, capability);
}

export function assertSnapshotWritable(
  snap: GuardSnapshot,
  capability: TournamentWriteCapability
): void {
  if (!snapshotAllowsWrite(snap, capability)) throw new TournamentReadOnlyError();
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
  if (!(await isTournamentWritable(db, tournamentId, capability, tx))) {
    throw new TournamentReadOnlyError();
  }
}

/** Route helper: a 409 response when locked, otherwise null. */
export async function guardTournamentWrite<R extends GuardRef>(
  db: GuardDb<R>,
  tournamentId: string,
  capability: TournamentWriteCapability
): Promise<Response | null> {
  return (await isTournamentWritable(db, tournamentId, capability))
    ? null
    : tournamentReadOnlyResponse();
}
