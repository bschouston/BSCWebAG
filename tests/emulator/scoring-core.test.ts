import { FieldValue, Timestamp, type DocumentReference } from "firebase-admin/firestore";
import { beforeAll, describe, expect, it } from "vitest";
import { call, db, dump, load, resetData, seedTournament, seedTracker, signInAll, TEAMS } from "./harness";

const T = "tournaments/[tournamentId]";
const M = `${T}/matches/[matchId]`;
const ENGINE = { id: "sets", version: 1 };
let tokens: Awaited<ReturnType<typeof signInAll>>;
let shared: any;
let server: any;

beforeAll(async () => {
  await resetData();
  tokens = await signInAll();
  await seedTracker();
  shared = await load("packages/shared/src/index.ts");
  server = await load("packages/shared/src/server.ts");
});

async function setup(id: string) {
  const { ref, eventId } = await seedTournament(id);
  const web = (method: string, route: string, params: Record<string, string> = {}, body?: unknown) =>
    call("web", method, T + route, { token: tokens.web, params: { tournamentId: id, ...params }, body });
  const trk = (route: string, matchId: string, body?: unknown) =>
    call("tracker", "POST", `${M}/${route}`, { token: tokens.tracker, params: { tournamentId: id, matchId }, body });
  const lock = (matchId: string) => call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: { tournamentId: id, matchId, teamKey: "A" } });
  const match = (m: string) => ref.collection("matches").doc(m);
  const totals = async () =>
    Object.fromEntries((await ref.collection("teamStats").get()).docs.map((d) => {
      const s = d.data();
      return [d.id, ["wins", "losses", "setsWon", "setsLost", "pointsFor", "pointsAgainst"].map((k) => s[k] ?? 0).join("/")];
    }));
  const finish = async (m: string, extra: Record<string, unknown> = {}) => {
    const d = (await match(m).get()).data()!;
    const player = (await ref.collection("players").where("teamId", "==", d.teamAId).limit(1).get()).docs[0].id;
    await match(m).update({
      status: "COMPLETED", scoreA: 2, scoreB: 0, currentSet: 2, setScores: [{ a: 25, b: 20 }, { a: 25, b: 20 }],
      winnerTeamId: d.teamAId, playSeq: 2, startedAt: Timestamp.now(), completedAt: Timestamp.now(), editUnlock: null, ...extra,
    });
    await match(m).collection("plays").doc("s1").set({ seq: 1, teamKey: "A", setNumber: 1, entries: [{ playerId: player, statKey: "serve_ace" }], pointTo: null, deleted: false });
    await match(m).collection("plays").doc("s2").set({ seq: 2, teamKey: "A", setNumber: 1, entries: [], kind: "score_adjust", delta: -1, pointTo: "A", deleted: false });
  };
  const entries = async () => (await web("GET", "/match-recovery")).body.entries as any[];
  const restore = (entryId: string) => web("POST", "/match-recovery", {}, { entryId });
  const rebuild = () => web("POST", "/stats/rebuild");
  const state = async () => {
    const all = await dump(`tournaments/${id}`);
    return Object.fromEntries(Object.entries(all).filter(([k]) => /\/(matches|teamStats|playerStats)\//.test(k)));
  };
  return { id, ref, eventId, web, trk, lock, match, totals, finish, entries, restore, rebuild, state };
}

async function addPlayoffs(ref: DocumentReference) {
  const seeds = TEAMS.map((teamId, i) => ({ teamId, seed: i + 1, name: `Team ${teamId}` }));
  const structure = shared.generateDoubleEliminationBracket({ teams: seeds.map(({ teamId, name }) => ({ teamId, name })) });
  await ref.update({
    playoffConfig: { ...shared.DEFAULT_PLAYOFF_CONFIG, playoffTeams: 4, scheduleDate: "2027-03-07" },
    playoffBracket: { generatedAt: "2027-03-06T20:00:00.000Z", seeds, structure },
  });
  for (const [mid, teamAId, teamBId] of [["po1", "ta", "td"], ["po2", "tb", "tc"]]) {
    await ref.collection("matches").doc(mid).set({ teamAId, teamBId, phase: "PLAYOFF", bracketMatchId: mid, status: "UPCOMING", playSeq: 0 });
  }
}

describe("required setup", () => {
  it("copies the engine onto new tournaments and refuses unknown trackers", async () => {
    const create = (statTrackerId: string) => call("web", "POST", "tournaments", { token: tokens.web, body: { name: "New", statTrackerId } });
    const made = await create("volleyball.v1");
    const created = (await db.doc(`tournaments/${made.body.id}`).get()).data()!;
    expect(created).toMatchObject({ engine: ENGINE, standingsConfig: { manualOrder: null } });
    expect(created.statPointWeights).toBeUndefined();
    const copied = (await db.doc(`tournaments/${made.body.id}/settings/tracker`).get()).data();
    expect(copied?.stats?.length).toBeGreaterThan(0);
    expect(copied?.setRules).toBeTruthy();
    expect((await create("nope.v1")).status).toBe(400);
    await db.doc("sportTrackers/odd.v1").set({ sport: "odd", name: "Odd", containerType: "nope" });
    expect((await create("odd.v1")).status).toBe(409);
    const list = (await call("web", "GET", "sport-trackers", { token: tokens.web })).body.trackers;
    expect(list.find((t: any) => t.id === "odd.v1").engine).toBeNull();
    expect(list.find((t: any) => t.id === "volleyball.v1").engine).toMatchObject({ ...ENGINE, name: "Sets scoring" });
    await db.doc("sportTrackers/odd.v1").delete();
  });

  it("reads the sport from the registered tracker", async () => {
    const made = await call("tracker", "POST", "sport-trackers", { token: tokens.tracker, body: { containerType: "volleyball", name: "Beach", sport: "beach" } });
    expect(made.status).toBe(201);
    await db.doc("sportTrackers/custom-id").set({ ...made.body.tracker, id: "custom-id" });
    const t = await setup("custom");
    await t.ref.update({ statTrackerId: "custom-id" });
    expect((await server.loadScoringContext(db, "custom")).sport).toBe("beach");
    expect((await t.web("GET", "/stats")).body.trackerSport).toBe("beach");
  });

  const refusesEverything = async (t: Awaited<ReturnType<typeof setup>>, message: RegExp) => {
    const before = await t.state();
    const results = [
      await t.trk("status", "m1", { action: "end_set" }),
      await t.trk("score", "m1", { teamKey: "A", delta: 1 }),
      await t.trk("plays", "m1", { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }] }),
      await t.trk("plays/delete-last", "m1", { teamKey: "A", playId: "x" }),
      await t.trk("simulate", "m3"),
      await call("tracker", "POST", `${T}/matches/simulate-all`, { token: tokens.tracker, params: { tournamentId: t.id } }),
      await t.web("PATCH", "/matches/[matchId]/plays/[playId]", { matchId: "m2", playId: "s1" }, { action: "delete" }),
      await t.rebuild(),
      await t.web("POST", "/matches/[matchId]/reset", { matchId: "m2" }),
    ];
    for (const r of results) {
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.error).toMatch(message);
    }
    expect(await t.state()).toEqual(before);
  };

  const prepared = async (id: string) => {
    const t = await setup(id);
    await t.ref.update({ practice: true, publicLiveEnabled: false });
    await t.lock("m1");
    await t.trk("status", "m1", { action: "start" });
    await t.finish("m2");
    return t;
  };

  it("refuses a missing or unknown engine", async () => {
    const t = await prepared("noengine");
    await t.ref.update({ engine: FieldValue.delete() });
    await refusesEverything(t, /no scoring engine/);
    await t.ref.update({ engine: { id: "nope", version: 1 } });
    await refusesEverything(t, /Unknown scoring engine/);
  });

  it("refuses missing settings and never recreates them", async () => {
    const t = await prepared("nosettings");
    const snap = db.doc(`tournaments/${t.id}/settings/tracker`);
    const saved = (await snap.get()).data()!;
    await snap.delete();
    try {
      await refusesEverything(t, /no saved tracker settings/);
      expect((await snap.get()).exists).toBe(false);
    } finally {
      await snap.set(saved);
    }

    const cfg = db.doc("trackerConfigs/volleyball");
    const template = (await cfg.get()).data()!;
    await cfg.delete();
    try {
      expect((await call("tracker", "GET", "tracker-config/[sport]", { token: tokens.tracker, params: { sport: "volleyball" } })).status).toBe(409);
      expect((await call("web", "GET", "tracker-config/[sport]", { token: tokens.web, params: { sport: "volleyball" } })).status).toBe(409);
      await call("web", "GET", "sport-trackers", { token: tokens.web });
      expect((await cfg.get()).exists).toBe(false);
      expect((await t.web("GET", "/stats")).status).toBe(200);
    } finally {
      await cfg.set(template);
    }
  });

  it("keeps a tournament’s copied settings after the template changes", async () => {
    const made = await call("web", "POST", "tournaments", { token: tokens.web, body: { name: "Snap", statTrackerId: "volleyball.v1" } });
    const id = made.body.id as string;
    const before = (await db.doc(`tournaments/${id}/settings/tracker`).get()).data()!;
    const template = db.doc("trackerConfigs/volleyball");
    const original = (await template.get()).data()!;
    const nextStats = (original.stats as { key: string; points: number }[]).map((s) =>
      s.key === "serve_ace" ? { ...s, points: 99 } : s
    );
    await template.set({ stats: nextStats }, { merge: true });
    try {
      const after = (await db.doc(`tournaments/${id}/settings/tracker`).get()).data()!;
      expect(after.stats).toEqual(before.stats);
      const settings = await call("web", "GET", "tournaments/[tournamentId]/settings", { token: tokens.web, params: { tournamentId: id } });
      expect(settings.status).toBe(200);
      expect(settings.body.config.stats.find((s: { key: string }) => s.key === "serve_ace").points).toBe(
        before.stats.find((s: { key: string }) => s.key === "serve_ace").points
      );
      const edited = settings.body.config.stats.map((s: { key: string; points: number }) =>
        s.key === "serve_ace" ? { ...s, points: 7 } : s
      );
      const saved = await call("web", "PUT", "tournaments/[tournamentId]/settings", {
        token: tokens.web,
        params: { tournamentId: id },
        body: { stats: edited },
      });
      expect(saved.status).toBe(200);
      expect((await template.get()).data()!.stats.find((s: { key: string }) => s.key === "serve_ace").points).toBe(99);
      expect((await call("web", "GET", `tournaments/[tournamentId]/stats`, { token: tokens.web, params: { tournamentId: id } })).body.statPointWeights.serve_ace).toBe(7);
    } finally {
      await template.set(original);
    }
  });

  it("locks stats after play starts, allows color edits, and keeps retired counts", async () => {
    const made = await call("web", "POST", "tournaments", { token: tokens.web, body: { name: "Lock", statTrackerId: "volleyball.v1" } });
    const id = made.body.id as string;
    const ref = db.doc(`tournaments/${id}`);
    await ref.collection("teams").doc("ta").set({ name: "Team A", divisionId: "d1" });
    await ref.collection("teams").doc("tb").set({ name: "Team B", divisionId: "d1" });
    await ref.collection("divisions").doc("d1").set({ name: "Open" });
    await ref.collection("players").doc("p01").set({ displayName: "Player A", teamId: "ta", number: 1 });
    await ref.collection("matches").doc("m1").set({
      teamAId: "ta", teamBId: "tb", status: "UPCOMING", scoreA: 0, scoreB: 0, currentSet: 1,
      setScores: [{ a: 0, b: 0 }], playSeq: 0,
    });
    const settings = () => call("web", "GET", "tournaments/[tournamentId]/settings", { token: tokens.web, params: { tournamentId: id } });
    const save = (body: unknown) => call("web", "PUT", "tournaments/[tournamentId]/settings", { token: tokens.web, params: { tournamentId: id }, body });
    const before = (await settings()).body.config;
    await call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: { tournamentId: id, matchId: "m1", teamKey: "A" } });
    expect((await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/status", {
      token: tokens.tracker, params: { tournamentId: id, matchId: "m1" }, body: { action: "start" },
    })).status).toBe(200);
    expect((await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/plays", {
      token: tokens.tracker, params: { tournamentId: id, matchId: "m1" },
      body: { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }] },
    })).status).toBe(200);

    const locked = await settings();
    expect(locked.body.locked).toBe(true);
    const heavier = before.stats.map((s: { key: string; points: number }) => s.key === "serve_ace" ? { ...s, points: 9 } : s);
    const blocked = await save({ stats: heavier });
    expect(blocked.status).toBe(409);
    expect(blocked.body.preview.statChanges.join(" ")).toMatch(/Fantasy Pts/);

    const colors = { ...before.colors, positive: "#112233" };
    expect((await save({ colors })).status).toBe(200);
    expect((await db.doc(`tournaments/${id}/settings/tracker`).get()).data()!.colors.positive).toBe("#112233");
    expect((await db.doc(`tournaments/${id}/settings/tracker`).get()).data()!.stats.find((s: { key: string }) => s.key === "serve_ace").points).toBe(
      before.stats.find((s: { key: string }) => s.key === "serve_ace").points
    );

    const overridden = await save({ stats: heavier, override: true });
    expect(overridden.status).toBe(200);
    expect((await db.collection("adminAudit").where("action", "==", "tournament.settings_override").get()).size).toBeGreaterThan(0);

    const retired = overridden.body.config.stats.map((s: { key: string; enabled: boolean }) =>
      s.key === "serve_ace" ? { ...s, enabled: false } : s
    );
    expect((await save({ stats: retired, override: true })).status).toBe(200);
    expect((await db.doc(`tournaments/${id}/playerStats/p01`).get()).data()!.aces).toBe(1);
    const refused = await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/plays", {
      token: tokens.tracker, params: { tournamentId: id, matchId: "m1" },
      body: { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }] },
    });
    expect(refused.status).toBe(400);
    const stats = await call("web", "GET", "tournaments/[tournamentId]/stats", { token: tokens.web, params: { tournamentId: id } });
    expect(stats.body.statPointWeights.serve_ace).toBe(9);

    const laterRules = { ...before.setRules, pointsToWinSet: 21 };
    expect((await save({ setRules: laterRules })).status).toBe(200);
    expect((await db.doc(`tournaments/${id}/matches/m1`).get()).data()!.setRules.pointsToWinSet).toBe(before.setRules.pointsToWinSet);
    expect((await db.doc(`tournaments/${id}/settings/tracker`).get()).data()!.setRules.pointsToWinSet).toBe(21);
  });

  it("freezes phase rules at start and applies later edits only to unstarted matches", async () => {
    const made = await call("web", "POST", "tournaments", { token: tokens.web, body: { name: "Format", statTrackerId: "volleyball.v1" } });
    const id = made.body.id as string;
    const ref = db.doc(`tournaments/${id}`);
    await ref.collection("matches").doc("pool").set({
      teamAId: "ta", teamBId: "tb", status: "UPCOMING", scoreA: 0, scoreB: 0, currentSet: 1,
      setScores: [{ a: 0, b: 0 }], playSeq: 0, phase: "POOL",
    });
    await ref.collection("matches").doc("later").set({
      teamAId: "ta", teamBId: "tb", status: "UPCOMING", scoreA: 0, scoreB: 0, currentSet: 1,
      setScores: [{ a: 0, b: 0 }], playSeq: 0, phase: "POOL",
    });
    await ref.collection("matches").doc("po").set({
      teamAId: "ta", teamBId: "tb", status: "UPCOMING", scoreA: 0, scoreB: 0, currentSet: 1,
      setScores: [{ a: 0, b: 0 }], playSeq: 0, phase: "PLAYOFF",
    });
    const settings = (await call("web", "GET", "tournaments/[tournamentId]/settings", { token: tokens.web, params: { tournamentId: id } })).body.config;
    const playoffRules = { ...settings.setRules, totalSets: 5, setsToWin: 3 };
    expect((await call("web", "PUT", "tournaments/[tournamentId]/settings", {
      token: tokens.web, params: { tournamentId: id }, body: { phaseSetRules: { playoff: playoffRules } },
    })).status).toBe(200);

    await call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: { tournamentId: id, matchId: "pool", teamKey: "A" } });
    expect((await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/status", {
      token: tokens.tracker, params: { tournamentId: id, matchId: "pool" }, body: { action: "start" },
    })).status).toBe(200);
    await call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: { tournamentId: id, matchId: "po", teamKey: "A" } });
    expect((await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/status", {
      token: tokens.tracker, params: { tournamentId: id, matchId: "po" }, body: { action: "start" },
    })).status).toBe(200);

    expect((await ref.collection("matches").doc("pool").get()).data()!.setRules).toMatchObject({ totalSets: 3, setsToWin: 2 });
    expect((await ref.collection("matches").doc("po").get()).data()!.setRules).toMatchObject({ totalSets: 5, setsToWin: 3 });

    expect((await call("web", "PUT", "tournaments/[tournamentId]/settings", {
      token: tokens.web, params: { tournamentId: id },
      body: { setRules: { ...settings.setRules, pointsToWinSet: 21 }, phaseSetRules: { playoff: { ...playoffRules, pointsToWinSet: 21 } } },
    })).status).toBe(200);

    expect((await ref.collection("matches").doc("pool").get()).data()!.setRules.pointsToWinSet).toBe(settings.setRules.pointsToWinSet);
    expect((await ref.collection("matches").doc("po").get()).data()!.setRules.pointsToWinSet).toBe(settings.setRules.pointsToWinSet);

    await call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: { tournamentId: id, matchId: "later", teamKey: "A" } });
    expect((await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/status", {
      token: tokens.tracker, params: { tournamentId: id, matchId: "later" }, body: { action: "start" },
    })).status).toBe(200);
    expect((await ref.collection("matches").doc("later").get()).data()!.setRules.pointsToWinSet).toBe(21);
  });
});

describe("totals and corrections", () => {
  it("keeps live totals equal to a rebuild and handles −1 corrections", async () => {
    const t = await setup("live");
    const fix = (playId: string, action: string) => t.web("PATCH", "/matches/[matchId]/plays/[playId]", { matchId: "m1", playId }, { action });
    const score = async (delta: number) => (await t.trk("score", "m1", { teamKey: "A", delta })).body.playId as string;
    const sets = async () => (await t.match("m1").get()).data()!.setScores;
    const sameAfterRebuild = async () => {
      const live = await t.totals();
      await t.rebuild();
      const after = await t.totals();
      expect({ ta: after.ta, tb: after.tb }).toEqual({ ta: live.ta, tb: live.tb });
    };

    await t.lock("m1");
    await t.trk("status", "m1", { action: "start" });
    const plus = await score(1);
    await score(1);
    const minus = await score(-1);
    const stat = (await t.trk("plays", "m1", { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }] })).body.playId;

    expect((await fix(minus, "delete")).body).toEqual({ ok: true, scoreAdjusted: true });
    expect(await sets()).toEqual([{ a: 2, b: 0 }]);
    await fix(minus, "undelete");
    expect(await sets()).toEqual([{ a: 1, b: 0 }]);
    await sameAfterRebuild();

    await t.trk("status", "m1", { action: "end_set" });
    const closed = await fix(plus, "delete");
    expect(closed.body.scoreAdjusted).toBe(false);
    expect(closed.body.note).toMatch(/Player stats updated/);
    await fix(stat, "delete");
    expect((await db.doc("tournaments/live/playerStats/p01").get()).data()!.aces).toBe(0);
    expect((await sets())[0]).toEqual({ a: 1, b: 0 });

    await score(1);
    await t.trk("status", "m1", { action: "end_set" });
    expect((await t.totals()).ta).toBe("0/0/2/0/2/0");
    await sameAfterRebuild();
    await t.trk("status", "m1", { action: "complete" });
    await sameAfterRebuild();
  });

  it("infers missing winners and reports undecidable matches", async () => {
    const t = await setup("winners");
    await t.finish("m1", { winnerTeamId: null });
    await t.finish("m2", { winnerTeamId: null, scoreA: 1, scoreB: 1, setScores: [{ a: 25, b: 20 }, { a: 20, b: 25 }] });
    expect((await t.rebuild()).body.undecidedMatches).toEqual([{ matchId: "m2", label: "Team tc vs Team td" }]);
    expect(await t.totals()).toEqual({ ta: "1/0/2/0/50/40", tb: "0/1/0/2/40/50", tc: "0/0/1/1/45/45", td: "0/0/1/1/45/45" });
  });
});

describe("recovery", () => {
  const played = async (id: string) => {
    const t = await setup(id);
    await t.finish("m1");
    await t.finish("m2");
    await t.rebuild();
    return t;
  };

  it.each([
    ["reset", "POST", "/matches/[matchId]/reset", 1, "match_reset"],
    ["reset_all", "POST", "/matches/reset-all", 2, "match_reset"],
    ["delete", "DELETE", "/matches/[matchId]", 1, "match_delete"],
    ["delete_all", "POST", "/matches/delete-all", 3, "match_delete"],
  ])("restores after %s", async (kind, method, route, count, action) => {
    const t = await played(`r-${kind}`);
    await db.doc(`trackerAuditLogs/${t.id}`).set({ tournamentId: t.id, matchId: "m1", action: "match_end" });
    const before = await t.state();
    expect((await t.web(method, route, { matchId: "m1" })).status).toBe(200);
    expect(await t.state()).not.toEqual(before);
    const list = await t.entries();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind, removedBy: "admin Test" });
    expect(list[0].matches).toHaveLength(count);

    expect((await t.restore(list[0].id)).body).toEqual({ ok: true, restored: count });
    const after = await t.state();
    for (const [k, v] of Object.entries(before)) expect(after[k], k).toEqual(/\/matches\/\w+$/.test(k) ? { ...v, ...(kind === "delete_all" ? { editUnlock: null } : {}) } : v);
    expect(await t.entries()).toEqual([]);
    expect((await t.restore(list[0].id)).status).toBe(404);

    const logs = (await db.collection("trackerAuditLogs").where("tournamentId", "==", t.id).get()).docs.map((d) => d.data().action);
    expect(logs.sort()).toEqual([action, "match_end", "match_restore"].sort());
  });

  it("restores deleted playoffs with their champion", async () => {
    const t = await played("r-playoffs");
    await addPlayoffs(t.ref);
    await t.finish("po1");
    await t.ref.update({ championTeamId: "ta", championBracketMatchId: "po1" });
    await t.rebuild();
    const bracket = (await t.ref.get()).data()!.playoffBracket;

    expect((await t.web("DELETE", "/matches/[matchId]", { matchId: "po2" })).status).toBe(200);
    expect(await t.entries()).toEqual([]);
    expect((await t.web("POST", "/playoffs/clear")).status).toBe(200);
    expect((await t.ref.get()).data()!.championTeamId).toBeUndefined();
    const [entry] = await t.entries();
    expect(entry.kind).toBe("playoffs");

    await t.ref.update({ playoffBracket: bracket });
    expect((await t.restore(entry.id)).body.error).toMatch(/Other playoffs are active/);
    await t.ref.update({ playoffBracket: FieldValue.delete() });

    expect((await t.restore(entry.id)).status).toBe(200);
    expect((await t.ref.get()).data()).toMatchObject({ playoffBracket: bracket, championTeamId: "ta" });
    expect((await t.match("po1").collection("plays").get()).size).toBe(2);
  });

  it("refuses unsafe restores with a reason", async () => {
    const t = await played("r-refuse");
    await t.web("POST", "/matches/[matchId]/reset", { matchId: "m1" });
    const [{ id }] = await t.entries();
    const refused = async (reason: RegExp) => {
      const r = await t.restore(id);
      expect(r.status).toBe(409);
      expect(r.body.error).toMatch(reason);
    };

    await t.match("m1").update({ status: "IN_PROGRESS" });
    await refused(/played again/);
    await t.match("m1").update({ status: "UPCOMING", teamBId: "td" });
    await refused(/teams .* have changed/);
    await t.match("m1").update({ teamBId: "tb" });
    const team = t.ref.collection("teams").doc("tb");
    const saved = (await team.get()).data()!;
    await team.delete();
    await refused(/Team tb no longer exists/);
    await team.set(saved);
    await addPlayoffs(t.ref);
    await refused(/Playoffs are active/);
    await t.web("POST", "/playoffs/clear");
    await t.ref.update({ archiveFreeze: { attemptId: "x" } });
    await refused(/frozen/);
    await t.ref.update({ archiveFreeze: FieldValue.delete(), status: "ARCHIVED" });
    await refused(/archived/);
    await t.ref.update({ status: "ACTIVE" });
    await t.lock("m1");
    await refused(/tablet is tracking/);
    await t.web("POST", "/matches/[matchId]/release-locks", { matchId: "m1" });

    expect((await call("web", "POST", `${T}/match-recovery`, { token: tokens.fantasy, params: { tournamentId: t.id }, body: { entryId: id } })).status).toBe(403);
    expect((await t.restore(id)).status).toBe(200);
  });

  it("keeps no copy when schedule generation replaces unplayed matches", async () => {
    const t = await setup("r-schedule");
    const config = { numberOfCourts: 2, timePerMatchMinutes: 25, scheduleDate: "2027-03-06", startTime: "09:00", lunchStart: "12:30", lunchEnd: "13:30", gamesPerTeam: 3 };
    expect((await t.web("POST", "/schedule/generate", {}, { action: "apply", config })).status).toBe(200);
    expect((await t.match("m1").get()).exists).toBe(false);
    expect(await t.entries()).toEqual([]);
  });

  it("removes copies when a conversion is undone", async () => {
    const t = await setup("r-undo");
    await t.web("POST", "/matches/delete-all");
    const [{ id }] = await t.entries();
    for (const team of TEAMS) await t.ref.collection("teams").doc(team).delete();
    const r = await call("web", "POST", "admin/tournaments/[tournamentId]/unpromote", { token: tokens.web, params: { tournamentId: t.id }, body: { confirmEventId: t.eventId } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await dump(`tournaments/${t.id}/matchRecovery/${id}`)).toEqual({});
  });

  it("copies the sport passcode onto an existing tournament and lets admins reset it", async () => {
    const t = await setup("r-pass");
    const { hashPasscode } = await load("packages/shared/src/server.ts");
    await db.doc("trackerConfigs/volleyball/private/security").set({ ...hashPasscode("2468"), failedAttempts: 0, lockUntil: null });

    const copied = await call("web", "GET", `${T}/passcode`, { token: tokens.web, params: { tournamentId: t.id } });
    expect(copied.status, JSON.stringify(copied.body)).toBe(200);
    expect(copied.body).toMatchObject({ hasPasscode: true, editable: true });
    expect((await t.ref.collection("private").doc("security").get()).data()).toMatchObject({ copiedFromSport: "volleyball" });

    await t.finish("m1");
    expect((await t.trk("unlock", "m1", { passcode: "1111", scope: "match" })).status).toBe(403);
    expect((await t.trk("unlock", "m1", { passcode: "2468", scope: "match" })).status).toBe(200);

    expect((await call("web", "POST", `${T}/passcode`, { token: tokens.web, params: { tournamentId: t.id }, body: { newPasscode: "1357" } })).status).toBe(200);
    expect((await call("tracker", "POST", `${T}/passcode`, { token: tokens.tracker2, params: { tournamentId: t.id }, body: { newPasscode: "9999" } })).status).toBe(403);
    expect((await call("tracker", "POST", `${T}/passcode`, { token: tokens.tracker, params: { tournamentId: t.id }, body: { newPasscode: "8642" } })).status).toBe(200);
    await t.trk("unlock", "m1", { action: "relock" });
    expect((await t.trk("unlock", "m1", { passcode: "2468", scope: "match" })).status).toBe(403);
    expect((await t.trk("unlock", "m1", { passcode: "8642", scope: "match" })).status).toBe(200);

    const created = await call("web", "POST", "tournaments", { token: tokens.web, body: { name: "Blank Pass", status: "DRAFT", statTrackerId: "volleyball.v1" } });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect((await call("web", "GET", `${T}/passcode`, { token: tokens.web, params: { tournamentId: created.body.id } })).body.hasPasscode).toBe(false);

    expect((await call("tracker", "POST", "tracker-config/[sport]/passcode", { token: tokens.tracker, params: { sport: "volleyball" }, body: { newPasscode: "0000" } })).status).toBe(410);

    await t.ref.update({ status: "ARCHIVED", archiveSealedAt: Timestamp.now() });
    const before = await dump(`tournaments/${t.id}/private/security`);
    expect((await call("web", "GET", `${T}/passcode`, { token: tokens.web, params: { tournamentId: t.id } })).body.editable).toBe(false);
    expect((await call("web", "POST", `${T}/passcode`, { token: tokens.web, params: { tournamentId: t.id }, body: { newPasscode: "1122" } })).status).toBe(409);
    expect(await dump(`tournaments/${t.id}/private/security`)).toEqual(before);
  });
});
