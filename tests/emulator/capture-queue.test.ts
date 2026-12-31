import { beforeAll, expect, it } from "vitest";
import { call, db, resetData, seedTournament, seedTracker, signInAll } from "./harness";

let tokens: Awaited<ReturnType<typeof signInAll>>;

beforeAll(async () => {
  await resetData();
  tokens = await signInAll();
  await seedTracker();
});

it("replays the same capture action id without recording the tap twice", async () => {
  const { id, ref } = await seedTournament("queue");
  await call("tracker", "POST", "locks/acquire", {
    token: tokens.tracker,
    body: { tournamentId: id, matchId: "m1", teamKey: "A" },
  });
  expect(
    (
      await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/status", {
        token: tokens.tracker,
        params: { tournamentId: id, matchId: "m1" },
        body: { action: "start" },
      })
    ).status
  ).toBe(200);

  const body = {
    teamKey: "A",
    entries: [{ playerId: "p01", statKey: "serve_ace" }],
    setNumber: 1,
    actionId: "tap-replay-001",
  };
  const first = await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/plays", {
    token: tokens.tracker,
    params: { tournamentId: id, matchId: "m1" },
    body,
  });
  const second = await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/plays", {
    token: tokens.tracker,
    params: { tournamentId: id, matchId: "m1" },
    body,
  });

  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(second.body.playId).toBe(first.body.playId);
  expect((await ref.collection("matches").doc("m1").collection("plays").get()).size).toBe(1);
  expect((await ref.collection("matches").doc("m1").get()).data()?.playSeq).toBe(1);

  await ref.collection("matches").doc("m1").update({ status: "COMPLETED" });
  const afterComplete = await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/plays", {
    token: tokens.tracker,
    params: { tournamentId: id, matchId: "m1" },
    body: { ...body, actionId: "tap-after-complete" },
  });
  expect(afterComplete.status).toBe(423);
  expect((await ref.collection("matches").doc("m1").collection("plays").get()).size).toBe(1);
  expect((await db.doc(`tournaments/${id}/matches/m1`).get()).data()?.status).toBe("COMPLETED");
});
