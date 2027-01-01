/** Server-only helpers shared by the apps. Never import from client code. */
export * from "./server/trackers";
export * from "./server/scoring";
export * from "./server/recovery";
export * from "./server/tracker-settings-write";
export * from "./server/tracker-settings-lock";
export * from "./server/passcode";
export * from "./server/capture-action";
export * from "./server/match-lineup";
import { RecoveryError } from "./server/recovery";
import { scoringErrorResponse } from "./server/trackers";

/** A response for expected refusals from any shared helper, or null. */
export function tournamentErrorResponse(err: unknown): Response | null {
  if (err instanceof RecoveryError) return Response.json({ error: err.message }, { status: err.status });
  return scoringErrorResponse(err);
}

