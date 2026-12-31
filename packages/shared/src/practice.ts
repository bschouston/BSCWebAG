/** Practice tournaments stay off public pages, Fantasy, and archives. */
export function isPracticeTournament(data: { practice?: unknown } | null | undefined): boolean {
  return data?.practice === true;
}

export const PRACTICE_LIVE_MESSAGE = "Practice tournaments stay hidden from the public live page.";
export const PRACTICE_ARCHIVE_MESSAGE = "Practice tournaments cannot be archived.";
export const PRACTICE_SIMULATE_MESSAGE = "Simulation is only available on practice tournaments.";
