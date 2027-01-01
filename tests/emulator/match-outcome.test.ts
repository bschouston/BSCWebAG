import { beforeAll, expect, it } from "vitest";
import { call, resetData, seedTournament, seedTracker, signInAll } from "./harness";

let tokens: Awaited<ReturnType<typeof signInAll>>;

beforeAll(async () => {
  await resetData();
  tokens = await signInAll();
  await seedTracker();
});

it("lets an admin forfeit a match and keeps the result out of tracker writes", async () => {
  const { id, ref } = await seedTournament("outcome");
  expect(
    (
      await call("web", "POST", "tournaments/[tournamentId]/matches/[matchId]/outcome", {
        token: tokens.tracker,
        params: { tournamentId: id, matchId: "m1" },
        body: { action: "forfeit", teamId: "tb", reason: "no show" },
      })
    ).status
  ).toBe(403);

  const forfeit = await call("web", "POST", "tournaments/[tournamentId]/matches/[matchId]/outcome", {
    token: tokens.web,
    params: { tournamentId: id, matchId: "m1" },
    body: { action: "forfeit", teamId: "tb", reason: "no show" },
  });
  expect(forfeit.status).toBe(200);
  const match = (await ref.collection("matches").doc("m1").get()).data();
  expect(match).toMatchObject({
    status: "COMPLETED",
    winnerTeamId: "ta",
    outcome: "FORFEIT",
    outcomeTeamId: "tb",
    scoreA: 2,
    scoreB: 0,
  });

  const cancel = await call("web", "POST", "tournaments/[tournamentId]/matches/[matchId]/outcome", {
    token: tokens.web,
    params: { tournamentId: id, matchId: "m2" },
    body: { action: "cancel", reason: "weather" },
  });
  expect(cancel.status).toBe(200);
  expect((await ref.collection("matches").doc("m2").get()).data()).toMatchObject({
    status: "CANCELLED",
    winnerTeamId: null,
    outcome: "CANCELLED",
  });

  await ref.collection("matches").doc("m3").update({
    status: "COMPLETED",
    scoreA: 2,
    scoreB: 0,
    winnerTeamId: "ta",
    setScores: [
      { a: 25, b: 10 },
      { a: 25, b: 12 },
    ],
    currentSet: 2,
  });
  const edited = await call("web", "POST", "tournaments/[tournamentId]/matches/[matchId]/result", {
    token: tokens.web,
    params: { tournamentId: id, matchId: "m3" },
    body: {
      setScores: [
        { a: 20, b: 25 },
        { a: 18, b: 25 },
      ],
    },
  });
  expect(edited.status).toBe(200);
  expect((await ref.collection("matches").doc("m3").get()).data()).toMatchObject({
    winnerTeamId: "tc",
    scoreA: 0,
    scoreB: 2,
  });
});
