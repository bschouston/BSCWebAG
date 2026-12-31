/** Pins how the tracker scores, ends, and corrects matches. */
import { beforeAll, expect, it } from "vitest";
import { call, db, load, resetData, seedTournament, seedTracker, signInAll } from "./harness";

const M = "tournaments/[tournamentId]/matches/[matchId]";
let tokens: Awaited<ReturnType<typeof signInAll>>;

beforeAll(async () => {
  await resetData();
  tokens = await signInAll();
  await seedTracker();
});

const FIELDS = ["wins", "losses", "setsWon", "setsLost", "pointsFor", "pointsAgainst"];

it("keeps tracker scoring behavior", async () => {
  const { id, ref } = await seedTournament("flow");
  const log: string[] = [];
  const show = (r: { status: number; body: any }) =>
    r.status === 200 ? `200 ${JSON.stringify({ ...r.body, playId: undefined, deletedPlayId: undefined })}` : `${r.status} ${r.body.error}`;
  const totals = async () => {
    const out: string[] = [];
    for (const t of ["ta", "tb", "tc", "td"]) {
      const d = (await ref.collection("teamStats").doc(t).get()).data() ?? {};
      out.push(`${t}=${FIELDS.map((f) => d[f] ?? 0).join("/")}`);
    }
    return out.join(" ");
  };
  const post = async (matchId: string, route: string, body: any) => {
    const r = await call("tracker", "POST", `${M}/${route}`, { token: tokens.tracker, params: { tournamentId: id, matchId }, body });
    log.push(`${matchId} ${route} ${JSON.stringify({ ...body, playId: undefined })} -> ${show(r)}`);
    return r.body;
  };
  const lock = (matchId: string) => call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: { tournamentId: id, matchId, teamKey: "A" } });
  const status = (m: string, action: string) => post(m, "status", { action });
  const score = (m: string, delta: number, setNumber?: number) => post(m, "score", { teamKey: "A", delta, ...(setNumber ? { setNumber } : {}) });
  const undo = (m: string, playId: string) => post(m, "plays/delete-last", { teamKey: "A", playId });
  const unlock = (m: string) => call("tracker", "POST", `${M}/unlock`, { token: tokens.tracker, params: { tournamentId: id, matchId: m }, body: { scope: "match", adminBypass: true } });
  const setLive = async (m: string, idx: number, a: number, b: number) => {
    // Seed points for side B directly; side A then drives the flow.
    const doc = ref.collection("matches").doc(m);
    const d = (await doc.get()).data()!;
    const prev = d.setScores[idx];
    d.setScores[idx] = { a, b };
    await doc.update({ setScores: d.setScores });
    for (const [t, f, g] of [[d.teamAId, a - prev.a, b - prev.b], [d.teamBId, b - prev.b, a - prev.a]] as const) {
      const s = ref.collection("teamStats").doc(t);
      const cur = (await s.get()).data() ?? {};
      await s.set({ pointsFor: (cur.pointsFor ?? 0) + f, pointsAgainst: (cur.pointsAgainst ?? 0) + g }, { merge: true });
    }
  };

  // Three-set match finished from a live deciding set.
  await score("m1", 1);
  await lock("m1");
  await score("m1", 1);
  await status("m1", "end_set");
  await status("m1", "start");
  await status("m1", "start");
  await score("m1", -1);
  await status("m1", "end_set");
  await status("m1", "complete");
  await post("m1", "plays", { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }] });
  await score("m1", 1);
  const minus = await score("m1", -1);
  await undo("m1", minus.playId);
  await undo("m1", minus.playId);
  await status("m1", "end_set");
  await status("m1", "complete");
  await score("m1", 1, 1);
  await setLive("m1", 1, 0, 2);
  await status("m1", "end_set");
  await score("m1", 1);
  await status("m1", "end_set");
  log.push(await totals());
  await status("m1", "complete");
  await status("m1", "start");
  await status("m1", "complete");
  log.push(await totals());

  // Corrections on a finished match flip the winner.
  await score("m1", -1, 3);
  expect((await unlock("m1")).status).toBe(200);
  await score("m1", 1, 9);
  await score("m1", -1, 3);
  log.push(await totals());
  await score("m1", -1, 1);
  await score("m1", -1, 1);
  const extra = await score("m1", 1, 3);
  await undo("m1", extra.playId);
  log.push(await totals());

  // Straight sets: the deciding set is awarded before completion.
  await lock("m2");
  await status("m2", "start");
  await score("m2", 1);
  await status("m2", "end_set");
  await score("m2", 1);
  await status("m2", "end_set");
  await status("m2", "end_set");
  log.push(await totals());
  await status("m2", "complete");
  log.push(await totals());

  const m1 = (await ref.collection("matches").doc("m1").get()).data()!;
  log.push(JSON.stringify([m1.status, m1.scoreA, m1.scoreB, m1.winnerTeamId, m1.setScores, m1.playSeq]));
  const p = (await ref.collection("playerStats").doc("p01").get()).data()!;
  log.push(`p01 ${p.matchesPlayed} ${p.pointsScored ?? 0}`);
  expect(log).toMatchSnapshot();
});
