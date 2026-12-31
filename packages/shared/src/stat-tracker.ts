import { z } from "zod";

export const StatTrackerIdSchema = z.string().min(1);
export type StatTrackerId = z.infer<typeof StatTrackerIdSchema>;
