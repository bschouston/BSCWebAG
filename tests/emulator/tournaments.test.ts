import { writeFileSync } from "node:fs";
import { FieldValue } from "firebase-admin/firestore";
import { beforeAll, describe, expect, it } from "vitest";
import { writeHandlers } from "../route-inventory";
import { call, db, dump, load, resetData, seedTournament, settle, signInAll } from "./harness";
import { runLifecycle } from "./scenario";

const recordTo = process.env.BSC_RECORD_TO;
const recorded: Record<string, unknown> = {};
let tokens: Awaited<ReturnType<typeof signInAll>>;
const READ_ONLY = { status: 409, body: { error: "This tournament is archived and read-only." } };
const M = "tournaments/[tournamentId]/matches/[matchId]";

beforeAll(async () => {
  await resetData();
  tokens = await signInAll();
  const config = (await load("packages/shared/src/index.ts")).defaultVolleyballTrackerConfig();
  await db.doc("trackerConfigs/volleyball").set(config);
});

describe("open tournaments", () => {
  it.each(["ACTIVE", "DRAFT"])("runs the full lifecycle when %s", async (status) => {
    const run = await runLifecycle(tokens, status);
    recorded[status] = run;
    if (recordTo) writeFileSync(recordTo, JSON.stringify(recorded));
    expect(run.steps.filter((s) => s.expectOk && s.result.status >= 300)).toEqual([]);
  });

  it("keeps every point when two tablets score at once", async () => {
    const { id, ref } = await seedTournament("busy");
    const params = { tournamentId: id, matchId: "m1" };
    const sides = [["A", tokens.tracker, "p01"], ["B", tokens.tracker2, "p11"]];
    for (const [teamKey, token] of sides) await call("tracker", "POST", "locks/acquire", { token, body: { ...params, teamKey } });
    await call("tracker", "POST", `${M}/status`, { token: tokens.tracker, params, body: { action: "start" } });
    // Each tablet taps in sequence while both run at the same time.
    const results = await Promise.all(
      sides.map(async ([teamKey, token, playerId]) => {
        const codes: number[] = [];
        for (let i = 0; i < 4; i++) {
          codes.push((await call("tracker", "POST", `${M}/plays`, { token, params, body: { teamKey, entries: [{ playerId, statKey: "serve_ace" }] } })).status);
          codes.push((await call("tracker", "POST", `${M}/score`, { token, params, body: { teamKey, delta: 1 } })).status);
        }
        return codes;
      })
    );
    expect(results.flat()).toEqual(Array(16).fill(200));
    const match = (await ref.collection("matches").doc("m1").get()).data()!;
    expect(match.setScores[0]).toEqual({ a: 4, b: 4 });
    expect((await ref.collection("matches").doc("m1").collection("plays").get()).size).toBeGreaterThanOrEqual(8);
  });
});

describe.skipIf(!!process.env.BSC_SOURCE_ROOT)("archived tournaments", () => {
  const params = { tournamentId: "old", matchId: "m1", teamId: "ta", playerId: "p01", divisionId: "d1", playId: "", ownerUid: "fan" };
  let before: Record<string, any>;
  const state = async () => { await settle(500); return dump(undefined, true); };

  beforeAll(async () => {
    const { ref } = await seedTournament("old");
    const token = tokens.tracker;
    await call("tracker", "POST", "locks/acquire", { token, body: { tournamentId: "old", matchId: "m1", teamKey: "A" } });
    await call("tracker", "POST", `${M}/status`, { token, params, body: { action: "start" } });
    params.playId = (await call("tracker", "POST", `${M}/plays`, { token, params, body: { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }] } })).body.playId;
    await call("fantasy", "PUT", "tournaments/[tournamentId]/fantasy/team", { token: tokens.fantasy, params, body: { teamName: "Old", playerIds: ["p01"] } });
    await ref.update({ status: "ARCHIVED" });
    before = await state();
  });

  const bodies: [RegExp, unknown][] = [
    [/locks\//, { tournamentId: "old", matchId: "m1", teamKey: "A" }],
    [/delete-last/, () => ({ teamKey: "A", playId: params.playId })],
    [/plays\/route/, { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }] }],
    [/score/, { teamKey: "A", delta: 1 }],
    [/status/, { action: "end_set" }],
    [/\[playId\]/, { action: "delete" }],
    [/\[tournamentId\]\/route/, { status: "ACTIVE" }],
    [/lifecycle/, { action: "reopen" }],
  ];

  it.each(writeHandlers().map((h) => [`${h.method} ${h.file}`, h] as const))("%s does not write", async (_, h) => {
    const route = h.file.replace(/^apps\/\w+\/src\/app\/api\//, "").replace(/\/route\.ts$/, "");
    const found = bodies.find(([re]) => re.test(h.file))?.[1];
    const body = typeof found === "function" ? found() : found;
    const res = await call(h.app, h.method, route, { token: tokens[h.app as "web"], params, body });
    if (route === "locks/release") expect(res).toEqual({ status: 200, body: { ok: true } });
    else if (route.endsWith("enrich-players")) expect(res.body).toMatchObject({ enriched: 0, reason: "read_only" });
    else expect(res).toEqual(READ_ONLY);
  });

  it("still requires login first", async () => {
    expect((await call("web", "PATCH", "tournaments/[tournamentId]", { params, body: { status: "ACTIVE" } })).status).toBe(401);
  });

  it("blocks helpers and skips background writes", async () => {
    const ref = db.doc("tournaments/old");
    const web = await load("apps/web/src/lib/tournament-stats-rebuild.ts");
    const tracker = await load("apps/tracker/src/lib/tournament-stats-rebuild.ts");
    const sim = await load("apps/tracker/src/lib/simulate-match.ts");
    const sync = await load("apps/web/src/lib/registration-tournament-sync.ts");
    const roster = await load("apps/web/src/lib/public-roster.ts");
    for (const attempt of [
      () => web.rebuildTournamentAggregates(db, "old"),
      () => web.deleteTournamentMatch(db, "old", "m2"),
      () => web.resetTournamentMatch(db, "old", "m1"),
      () => web.deleteUpcomingMatchesBulk(db, "old", ["m2"]),
      () => tracker.rebuildTournamentAggregates(db, "old"),
      () => tracker.deleteTournamentMatch(db, "old", "m2"),
      () => sim.simulateTournamentMatch(db, "old", "m2"),
      () => sim.simulateAllUpcomingMatches(db, "old"),
      () => sync.syncAllRegistrationsToTournament(db, "ev-old"),
    ]) await expect(attempt()).rejects.toMatchObject({ code: "TOURNAMENT_READ_ONLY" });

    expect(await sync.syncRegistrationToTournament(db, "ev-old", "new", { firstName: "N", status: "CONFIRMED" })).toEqual({ action: "skipped" });
    expect((await roster.buildPublicRosterPlayers({ adminDb: db, tournamentRef: ref, tournament: (await ref.get()).data() })).length).toBe(8);
    expect((await call("fantasy", "GET", "tournaments/[tournamentId]/fantasy/players/[playerId]", { token: tokens.fantasy, params })).status).toBe(200);
    expect((await call("tracker", "POST", "tracker-config/[sport]/stats/[statKey]/purge", { token: tokens.tracker, params: { sport: "volleyball", statKey: "serve_ace" } })).status).toBe(409);
  });

  it("blocks every write while frozen for archiving", async () => {
    const ref = db.doc("tournaments/old");
    await ref.update({ status: "COMPLETED", archiveFreeze: { attemptId: "x" } });
    const frozen = await state();
    for (const h of writeHandlers()) {
      const route = h.file.replace(/^apps\/\w+\/src\/app\/api\//, "").replace(/\/route\.ts$/, "");
      const found = bodies.find(([re]) => re.test(h.file))?.[1];
      const body = typeof found === "function" ? found() : found;
      const res = await call(h.app, h.method, route, { token: tokens[h.app as "web"], params, body });
      if (route === "locks/release" || route.endsWith("enrich-players")) continue;
      expect(res, route).toEqual({ status: 409, body: { error: "This tournament is frozen for archiving. Finish or cancel sealing first." } });
    }
    expect(await state()).toEqual(frozen);
    await ref.update({ status: "ARCHIVED", archiveFreeze: FieldValue.delete() });
    before = await state();
  });

  it("leaves all stored data untouched", async () => {
    expect(await state()).toEqual(before);
  });

  it("accepts registration edits without touching the tournament", async () => {
    const res = await call("web", "PATCH", "admin/events/[eventId]/registrations/[registrationId]", {
      token: tokens.web, params: { eventId: "ev-old", registrationId: "p01" }, body: { updates: { firstName: "Changed" } },
    });
    expect(res.status).toBe(200);
    const after = await state();
    const only = (s: Record<string, any>) => Object.entries(s).filter(([k]) => k.startsWith("tournaments/"));
    expect(only(after)).toEqual(only(before));
  });
});
