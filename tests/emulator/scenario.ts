import { load, call, db, dump, seedTournament, settle, TEAMS, type Result, type signInAll } from "./harness";

type Tokens = Awaited<ReturnType<typeof signInAll>>;
export type Step = { name: string; result: Result; expectOk: boolean };

const schedule = { numberOfCourts: 2, timePerMatchMinutes: 25, scheduleDate: "2027-03-06", startTime: "09:00", lunchStart: "12:30", lunchEnd: "13:30", gamesPerTeam: 3 };

/** Runs the main tournament lifecycle and records each response and the stored data. */
export async function runLifecycle(tokens: Tokens, status: string) {
  const shared = await load("packages/shared/src/index.ts");
  const steps: Step[] = [];
  const snapshots: Record<string, unknown> = {};
  const { id, eventId, ref } = await seedTournament(`cup-${status.toLowerCase()}`, status);

  const step = async (app: "web" | "tracker" | "fantasy", method: string, route: string, params: Record<string, string> = {}, body?: unknown, expectOk = true) => {
    const result = await call(app, method, route, { token: tokens[app], params: { tournamentId: id, ...params }, body });
    steps.push({ name: `${method} ${app}/${route} ${body ? JSON.stringify(body).slice(0, 60) : ""}`, result, expectOk });
    return result.body;
  };
  const T = "tournaments/[tournamentId]";
  const M = `${T}/matches/[matchId]`;
  const web = (m: string, r: string, p?: Record<string, string>, b?: unknown, ok?: boolean) => step("web", m, T + r, p, b, ok);
  const trk = (r: string, matchId: string, b?: unknown, ok?: boolean) => step("tracker", "POST", M + r, { matchId }, b, ok);
  const lock = (a: string, matchId: string, teamKey = "A") => step("tracker", "POST", `locks/${a}`, {}, { tournamentId: id, matchId, teamKey });
  const fan = (m: string, r: string, p?: Record<string, string>, b?: unknown) => step("fantasy", m, `${T}/fantasy${r}`, p, b);
  const snap = async (name: string) => { await settle(); snapshots[name] = await dump(); };

  // Setup
  await web("GET", "");
  await web("PATCH", "", {}, { publicLiveEnabled: true, enableStatTrackingTeams: true });
  await web("PATCH", "", {}, { status: "NOPE" }, false);
  const div = await web("POST", "/divisions", {}, { name: "Temp" });
  await web("PATCH", "/divisions/[divisionId]", { divisionId: div.id }, { name: "Temp 2" });
  await web("DELETE", "/divisions/[divisionId]", { divisionId: div.id });
  const team = await web("POST", "/teams", {}, { name: "Temp team" });
  await web("PATCH", "/teams/[teamId]", { teamId: team.id }, { name: "Temp team 2", divisionId: "d2" });
  const player = await web("POST", "/players", {}, { displayName: "Temp Player", teamId: team.id });
  await web("PATCH", "/players/[playerId]", { playerId: player.id }, { number: 9 });
  await web("DELETE", "/players/[playerId]", { playerId: player.id });
  await web("DELETE", "/teams/[teamId]", { teamId: team.id });
  const match = await web("POST", "/matches", {}, { teamAId: "tb", teamBId: "td", scheduledAt: "2027-03-06T15:00:00.000Z" });
  await web("PATCH", "/matches/[matchId]", { matchId: match.id }, { courtNumber: 2 });
  await web("DELETE", "/matches/[matchId]", { matchId: match.id });
  for (const r of ["/teams", "/players", "/divisions", "/matches"]) await web("GET", r);

  // Public roster and fantasy reads (cache writes)
  await web("GET", "/public-rosters", {}, undefined, status === "ACTIVE");
  await web("GET", "/teams/[teamId]/public-roster", { teamId: "ta" }, undefined, status === "ACTIVE");
  await fan("GET", "/players/[playerId]", { playerId: "p01" });
  await fan("POST", "/enrich-players");
  await snap("setup");

  // Scoring
  await lock("acquire", "m1");
  await lock("heartbeat", "m1");
  await trk("/status", "m1", { action: "start" });
  const play = () => trk("/plays", "m1", { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }] });
  const first = await play();
  const second = await play();
  await trk("/plays/delete-last", "m1", { teamKey: "A", playId: second.playId });
  await trk("/score", "m1", { teamKey: "A", delta: 1 });
  await web("PATCH", "/matches/[matchId]/plays/[playId]", { matchId: "m1", playId: first.playId }, { action: "delete" });
  await web("PATCH", "/matches/[matchId]/plays/[playId]", { matchId: "m1", playId: first.playId }, { action: "undelete" });
  await trk("/status", "m1", { action: "end_set" });
  await trk("/score", "m1", { teamKey: "A", delta: 1 });
  await trk("/status", "m1", { action: "complete" });
  await trk("/unlock", "m1", { scope: "match", adminBypass: true });
  await trk("/unlock", "m1", { action: "relock" });
  await lock("release", "m1");
  await lock("acquire", "m2");
  await web("POST", "/matches/[matchId]/release-locks", { matchId: "m2" });
  await web("POST", "/stats/rebuild");
  await snap("scored");

  // Fantasy
  await fan("PUT", "/config", {}, { teamSize: 2, eligibleTeamIds: TEAMS, maxBudget: 100, playerValues: { p01: 10 } });
  await fan("GET", "/config");
  await fan("PUT", "/team", {}, { teamName: "Dream", playerIds: ["p01", "p11"] });
  await fan("GET", "/team");
  await fan("PATCH", "/teams/[ownerUid]", { ownerUid: "fan" }, { locked: true });
  await fan("PATCH", "/teams", {}, { locked: true });
  await fan("GET", "/teams");
  await snap("fantasy");
  await fan("DELETE", "/teams/[ownerUid]", { ownerUid: "fan" });

  // Registration sync
  const reg = { eventId, registrationId: "p01" };
  await step("web", "PATCH", "admin/events/[eventId]/registrations/[registrationId]", reg, { updates: { firstName: "Renamed" } });
  await db.doc(`events/${eventId}/event_registrations/late`).set({ firstName: "Late", lastName: "Joiner", email: "late@example.com", status: "PENDING_PAYMENT" });
  await step("web", "PATCH", "admin/events/[eventId]/registrations/[registrationId]", { eventId, registrationId: "late" }, { status: "CONFIRMED" });
  await step("web", "POST", "admin/tournaments/[tournamentId]/sync-registrations");
  await snap("synced");
  await step("web", "PATCH", "admin/events/[eventId]/registrations/[registrationId]", { eventId, registrationId: "late" }, { status: "CANCELLED" });

  // Real tournaments cannot be simulated; finish the remaining matches for later steps.
  await step("tracker", "POST", `${T}/matches/simulate-all`, {}, undefined, false);
  for (const mid of ["m1", "m2", "m3"]) {
    await ref.collection("matches").doc(mid).update({
      status: "COMPLETED", scoreA: 2, scoreB: 0, currentSet: 2,
      setScores: [{ a: 25, b: 20 }, { a: 25, b: 20 }],
      winnerTeamId: mid === "m2" ? "tc" : "ta", playSeq: 1,
    });
  }
  await snap("simulated");

  // Playoffs
  const seeds = TEAMS.map((teamId, i) => ({ teamId, seed: i + 1, name: `Team ${teamId}` }));
  const structure = shared.generateDoubleEliminationBracket({ teams: seeds.map(({ teamId, name }) => ({ teamId, name })) });
  await web("PATCH", "", {}, {
    playoffConfig: { ...shared.DEFAULT_PLAYOFF_CONFIG, playoffTeams: 4, scheduleDate: "2027-03-07" },
    playoffBracket: { generatedAt: "2027-03-06T20:00:00.000Z", seeds, structure },
  });
  const ready = shared.listAllBracketMatches(structure).filter((m: any) => m.teamA.type === "team" && m.teamB.type === "team").map((m: any) => m.id);
  await web("POST", "/playoffs/generate-next", {}, { matchIds: ready });
  await snap("playoffs");
  await web("POST", "/playoffs/clear");

  // Reset and schedule
  await web("POST", "/matches/[matchId]/reset", { matchId: "m1" });
  await web("POST", "/matches/reset-all");
  await web("POST", "/matches/delete-all");
  await web("POST", "/schedule/generate", {}, { action: "preview", config: schedule });
  await web("POST", "/schedule/generate", {}, { action: "apply", config: schedule });
  await snap("scheduled");
  if (process.env.BSC_SOURCE_ROOT) await web("PATCH", "", {}, { status: "ARCHIVED" });
  else {
    const life = "admin/tournaments/[tournamentId]/lifecycle";
    if (status === "DRAFT") await step("web", "POST", life, {}, { action: "activate" });
    await step("web", "POST", life, {}, { action: "complete" });
  }
  snapshots.final = (await ref.get()).data();

  // Convert and undo
  await db.doc("registrationForms/f1").set({ fields: [{ id: "firstName", label: "First" }, { id: "lastName", label: "Last" }, { id: "email", label: "Email" }] });
  await db.doc(`events/conv-${id}`).set({ title: "Convert me", registrationFormId: "f1" });
  await db.doc(`events/conv-${id}/event_registrations/r1`).set({ firstName: "A", lastName: "B", email: "r1@example.com", status: "CONFIRMED" });
  const conv = await step("web", "POST", "admin/tournaments/convert", {}, {
    eventId: `conv-${id}`, statTrackerId: "volleyball.v1", status,
    playerProfile: { nameFieldIds: ["firstName", "lastName"], fields: [{ id: "email", visibility: "private" }] },
  });
  snapshots.converted = await dump(`tournaments/${conv.tournamentId}`);
  await step("web", "POST", "admin/tournaments/[tournamentId]/sync-registrations", { tournamentId: conv.tournamentId });
  await step("web", "POST", "admin/tournaments/[tournamentId]/unpromote", { tournamentId: conv.tournamentId }, { confirmEventId: `conv-${id}` });
  await snap("end");
  return { steps, snapshots };
}
