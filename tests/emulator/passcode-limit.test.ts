import { beforeAll, expect, it } from "vitest";
import { call, db, resetData, seedTournament, seedTracker, signInAll } from "./harness";

let tokens: Awaited<ReturnType<typeof signInAll>>;

beforeAll(async () => {
  await resetData();
  tokens = await signInAll();
  await seedTracker();
});

it("locks passcode unlock for 15 minutes after 5 wrong tries", async () => {
  const { id, ref } = await seedTournament("pass-limit");
  expect(
    (
      await call("tracker", "POST", "tournaments/[tournamentId]/passcode", {
        token: tokens.tracker,
        params: { tournamentId: id },
        body: { newPasscode: "2468" },
      })
    ).status
  ).toBe(200);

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
  await ref.collection("matches").doc("m1").update({ status: "COMPLETED" });

  const unlock = (passcode: string) =>
    call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/unlock", {
      token: tokens.tracker,
      params: { tournamentId: id, matchId: "m1" },
      body: { passcode, scope: "match" },
    });

  for (let i = 0; i < 4; i += 1) {
    const wrong = await unlock("1111");
    expect(wrong.status).toBe(403);
    expect(wrong.body.error).toBe("Incorrect passcode");
  }

  const fifth = await unlock("1111");
  expect(fifth.status).toBe(403);

  const locked = await unlock("2468");
  expect(locked.status).toBe(429);
  expect(String(locked.body.error)).toMatch(/Too many attempts/);

  const security = (await ref.collection("private").doc("security").get()).data() as {
    lockUntil?: number;
    failedAttempts?: number;
  };
  expect(security.failedAttempts).toBe(0);
  expect((security.lockUntil ?? 0) - Date.now()).toBeGreaterThan(14 * 60 * 1000);
  expect((security.lockUntil ?? 0) - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000 + 5_000);

  await ref.collection("private").doc("security").update({ lockUntil: Date.now() - 1_000 });
  expect((await unlock("2468")).status).toBe(200);
});
