export type HistoryPlay = {
  id: string;
  seq: number;
  setNumber: number;
};

/** Newest play in a set. History lists are already newest-first, but seq is the source of truth. */
export function lastPlayInSet<T extends HistoryPlay>(plays: T[], setNumber: number): T | null {
  let last: T | null = null;
  for (const play of plays) {
    if (play.setNumber !== setNumber) continue;
    if (!last || play.seq > last.seq) last = play;
  }
  return last;
}
