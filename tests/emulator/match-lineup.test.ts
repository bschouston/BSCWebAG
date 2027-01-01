import { beforeAll, expect, it } from "vitest";
import { call, resetData, seedTournament, seedTracker, signInAll } from "./harness";

let tokens: Awaited<ReturnType<typeof signInAll>>;

beforeAll(async () => {
  await resetData();
  tokens = await signInAll();
  await seedTracker();
});

it("marks absences, blocks those taps, and counts only present players", async () => {
  const { id, ref } = await seedTournament("lineup");
  expect(
    (
      await call("tracker", "POST", "locks/acquire", {
        token: tokens.tracker,
        body: { tournamentId: id, matchId: "m1", teamKey: "A" },
      })
    ).status
  ).toBe(200);
  expect(
    (
      await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/status", {
        token: tokens.tracker,
        params: { tournamentId: id, matchId: "m1" },
        body: { action: "start" },
      })
    ).status
  ).toBe(200);

  const marked = await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/lineup", {
    token: tokens.tracker,
    params: { tournamentId: id, matchId: "m1" },
    body: { teamKey: "A", playerId: "p02", absent: true },
  });
  expect(marked.status).toBe(200);
  expect((await ref.collection("matches").doc("m1").get()).data()?.absentAIds).toEqual(["p02"]);

  const blocked = await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/plays", {
    token: tokens.tracker,
    params: { tournamentId: id, matchId: "m1" },
    body: { teamKey: "A", entries: [{ playerId: "p02", statKey: "serve_ace" }], setNumber: 1 },
  });
  expect(blocked.status).toBe(409);

  expect(
    (
      await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/plays", {
        token: tokens.tracker,
        params: { tournamentId: id, matchId: "m1" },
        body: { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }], setNumber: 1 },
      })
    ).status
  ).toBe(200);

  const refuseAbsent = await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/lineup", {
    token: tokens.tracker,
    params: { tournamentId: id, matchId: "m1" },
    body: { teamKey: "A", playerId: "p01", absent: true },
  });
  expect(refuseAbsent.status).toBe(409);

  await ref.collection("matches").doc("m1").update({
    status: "COMPLETED",
    scoreA: 2,
    scoreB: 0,
    winnerTeamId: "ta",
    startedAt: new Date(),
  });
  // Use the real complete path on a fresh match so matchesPlayed is applied.
  expect(
    (
      await call("tracker", "POST", "locks/acquire", {
        token: tokens.tracker,
        body: { tournamentId: id, matchId: "m2", teamKey: "A" },
      })
    ).status
  ).toBe(200);
  expect(
    (
      await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/status", {
        token: tokens.tracker,
        params: { tournamentId: id, matchId: "m2" },
        body: { action: "start" },
      })
    ).status
  ).toBe(200);
  expect(
    (
      await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/lineup", {
        token: tokens.tracker,
        params: { tournamentId: id, matchId: "m2" },
        body: { teamKey: "A", playerId: "p22", absent: true },
      })
    ).status
  ).toBe(200);
  await ref.collection("matches").doc("m2").update({
    setScores: [
      { a: 25, b: 10 },
      { a: 25, b: 12 },
    ],
    scoreA: 2,
    scoreB: 0,
    currentSet: 2,
  });
  expect(
    (
      await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/status", {
        token: tokens.tracker,
        params: { tournamentId: id, matchId: "m2" },
        body: { action: "complete" },
      })
    ).status
  ).toBe(200);

  expect((await ref.collection("playerStats").doc("p21").get()).data()?.matchesPlayed).toBe(1);
  expect((await ref.collection("playerStats").doc("p22").get()).data()?.matchesPlayed ?? 0).toBe(0);
  expect((await ref.collection("playerStats").doc("p31").get()).data()?.matchesPlayed).toBe(1);

  const locked = await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/lineup", {
    token: tokens.tracker,
    params: { tournamentId: id, matchId: "m2" },
    body: { teamKey: "A", playerId: "p22", absent: false },
  });
  expect(locked.status).toBe(423);

  const adminFix = await call("web", "POST", "tournaments/[tournamentId]/matches/[matchId]/lineup", {
    token: tokens.web,
    params: { tournamentId: id, matchId: "m2" },
    body: { teamKey: "A", playerId: "p22", absent: false },
  });
  expect(adminFix.status).toBe(200);
  expect((await ref.collection("playerStats").doc("p22").get()).data()?.matchesPlayed).toBe(1);

  const unstarted = await call("web", "POST", "tournaments/[tournamentId]/matches/[matchId]/outcome", {
    token: tokens.web,
    params: { tournamentId: id, matchId: "m3" },
    body: { action: "forfeit", teamId: "tc", reason: "no show" },
  });
  expect(unstarted.status).toBe(200);
  expect((await ref.collection("matches").doc("m3").get()).data()?.startedAt ?? null).toBeNull();
  expect((await ref.collection("playerStats").doc("p01").get()).data()?.matchesPlayed).toBe(1);
  expect((await ref.collection("playerStats").doc("p21").get()).data()?.matchesPlayed).toBe(1);

  expect(
    (
      await call("web", "POST", "tournaments/[tournamentId]/matches/[matchId]/release-locks", {
        token: tokens.web,
        params: { tournamentId: id, matchId: "m2" },
      })
    ).status
  ).toBe(200);
  expect(
    (
      await call("web", "POST", "tournaments/[tournamentId]/matches/[matchId]/reset", {
        token: tokens.web,
        params: { tournamentId: id, matchId: "m2" },
      })
    ).status
  ).toBe(200);
  const reset = (await ref.collection("matches").doc("m2").get()).data();
  expect(reset?.absentAIds).toBeUndefined();
  expect((await ref.collection("playerStats").doc("p21").get()).data()?.matchesPlayed ?? 0).toBe(0);
});
