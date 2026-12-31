import { NextResponse } from "next/server";
import { isPracticeTournament } from "@bsc/shared";
import { getAdminDb } from "@/lib/firebase/admin";

/** Fantasy never serves practice tournaments. */
export async function refusePracticeTournament(tournamentId: string) {
  const snap = await getAdminDb().collection("tournaments").doc(tournamentId).get();
  if (!snap.exists || isPracticeTournament(snap.data())) {
    return NextResponse.json({ error: "Tournament not found" }, { status: 404 });
  }
  return null;
}
