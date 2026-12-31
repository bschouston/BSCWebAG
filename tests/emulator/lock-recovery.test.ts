import { beforeAll, expect, it } from "vitest";
import { Timestamp } from "firebase-admin/firestore";
import { LOCK_HIDE_GRACE_MS, LOCK_TTL_MS } from "../../packages/shared/src/lock-lease";
import { call, db, resetData, seedTournament, seedTracker, signInAll } from "./harness";

let tokens: Awaited<ReturnType<typeof signInAll>>;

beforeAll(async () => {
  await resetData();
  tokens = await signInAll();
  await seedTracker();
});

const lockBody = (tournamentId: string, extra: Record<string, unknown> = {}) => ({
  tournamentId,
  matchId: "m1",
  teamKey: "A",
  ...extra,
});

it("lets the same login resume a lock and blocks a different tablet until the hide grace ends", async () => {
  const { id, ref } = await seedTournament("lock-grace");
  const lockRef = ref.collection("locks").doc("m1_A");

  expect((await call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: lockBody(id) })).status).toBe(200);
  expect((await call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: lockBody(id) })).status).toBe(200);
  expect((await call("tracker", "POST", "locks/acquire", { token: tokens.tracker2, body: lockBody(id) })).status).toBe(409);

  const beforeGrace = (await lockRef.get()).data()?.expiresAt as Timestamp;
  expect(
    (await call("tracker", "POST", "locks/release", { token: tokens.tracker, body: lockBody(id, { grace: true }) })).status
  ).toBe(200);
  const afterGrace = (await lockRef.get()).data() as { expiresAt: Timestamp; releasedAt?: unknown; ownerUid?: string };
  expect(afterGrace.releasedAt ?? null).toBeNull();
  expect(afterGrace.ownerUid).toBe("tablet");
  expect(afterGrace.expiresAt.toMillis() - Date.now()).toBeLessThanOrEqual(LOCK_HIDE_GRACE_MS + 2_000);
  expect(afterGrace.expiresAt.toMillis()).toBeLessThan(beforeGrace.toMillis());
  expect((await call("tracker", "POST", "locks/acquire", { token: tokens.tracker2, body: lockBody(id) })).status).toBe(409);

  expect((await call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: lockBody(id) })).status).toBe(200);
  const restored = (await lockRef.get()).data()?.expiresAt as Timestamp;
  expect(restored.toMillis() - Date.now()).toBeGreaterThan(LOCK_TTL_MS - 10_000);

  await lockRef.update({ expiresAt: Timestamp.fromMillis(Date.now() - 1_000) });
  expect((await call("tracker", "POST", "locks/acquire", { token: tokens.tracker2, body: lockBody(id) })).status).toBe(200);
  expect((await lockRef.get()).data()?.ownerUid).toBe("tablet2");
  expect((await call("tracker", "POST", "locks/heartbeat", { token: tokens.tracker, body: lockBody(id) })).status).toBe(409);
});

it("renews the lock on a capture write and requires tracker auth on acquire and release", async () => {
  const { id, ref } = await seedTournament("lock-renew");
  const lockRef = ref.collection("locks").doc("m1_A");

  expect((await call("tracker", "POST", "locks/acquire", { body: lockBody(id) })).status).toBe(401);
  expect((await call("tracker", "POST", "locks/release", { body: lockBody(id) })).status).toBe(401);

  expect((await call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: lockBody(id) })).status).toBe(200);
  expect(
    (
      await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/status", {
        token: tokens.tracker,
        params: { tournamentId: id, matchId: "m1" },
        body: { action: "start" },
      })
    ).status
  ).toBe(200);

  await lockRef.update({ expiresAt: Timestamp.fromMillis(Date.now() + 20_000) });
  const beforeWrite = (await lockRef.get()).data()?.expiresAt as Timestamp;
  const play = await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/plays", {
    token: tokens.tracker,
    params: { tournamentId: id, matchId: "m1" },
    body: { teamKey: "A", entries: [{ playerId: "p01", statKey: "serve_ace" }], setNumber: 1 },
  });
  expect(play.status).toBe(200);
  const afterWrite = (await lockRef.get()).data()?.expiresAt as Timestamp;
  expect(afterWrite.toMillis()).toBeGreaterThan(beforeWrite.toMillis() + 60_000);
  expect(afterWrite.toMillis() - Date.now()).toBeGreaterThan(LOCK_TTL_MS - 10_000);

  expect((await call("tracker", "POST", "locks/heartbeat", { token: tokens.tracker, body: lockBody(id) })).status).toBe(200);
  expect((await call("tracker", "POST", "locks/release", { token: tokens.tracker2, body: lockBody(id) })).status).toBe(403);
  expect((await call("tracker", "POST", "locks/release", { token: tokens.tracker, body: lockBody(id) })).status).toBe(200);
  expect((await lockRef.get()).data()?.releasedAt).toBeTruthy();
  expect((await db.doc(`tournaments/${id}/locks/m1_A`).get()).data()?.ownerUid).toBe("tablet");
});
