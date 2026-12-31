import { findRegisteredTrackerBySport, loadTrackerConfig, trackerConfigRef } from "@bsc/shared/server";
import { getAdminDb } from "./firebase/admin";

export function configRef(sport: string) {
  return trackerConfigRef(getAdminDb(), sport);
}

export async function isKnownSport(sport: string): Promise<boolean> {
  return !!(await findRegisteredTrackerBySport(getAdminDb(), sport));
}

export function loadSettings(sport: string) {
  return loadTrackerConfig(getAdminDb(), sport);
}

export async function getTrackerConfig(sport: string) {
  return (await loadSettings(sport)).config;
}
