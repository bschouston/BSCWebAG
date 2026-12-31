import { z } from "zod";

/** How a stat affects the score for the recording team. */
export const StatOutcomeSchema = z.enum(["point_for", "point_against", "none"]);
export type StatOutcome = z.infer<typeof StatOutcomeSchema>;
