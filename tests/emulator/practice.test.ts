import { beforeAll, describe, expect, it } from "vitest";
import { call, db, resetData, seedTournament, seedTracker, signInAll } from "./harness";

let tokens: Awaited<ReturnType<typeof signInAll>>;

beforeAll(async () => {
  await resetData();
  tokens = await signInAll();
  await seedTracker();
  await seedTournament("source");
  await db.doc("tournaments/source/matches/m1").update({
    status: "COMPLETED",
    scoreA: 2,
    scoreB: 0,
    playSeq: 4,
  });
  await db.doc("tournaments/source/matches/m1/plays/p1").set({ seq: 1, simulated: true });
});

describe.skipIf(!!process.env.BSC_SOURCE_ROOT)("practice tournaments", () => {
  it("starts empty or clones the unplayed schedule and stays hidden", async () => {
    const empty = await call("web", "POST", "tournaments", {
      token: tokens.web,
      body: { name: "Empty practice", statTrackerId: "volleyball.v1", practice: true, status: "ACTIVE" },
    });
    expect(empty.status).toBe(200);
    const emptyDoc = (await db.doc(`tournaments/${empty.body.id}`).get()).data()!;
    expect(emptyDoc).toMatchObject({ practice: true, publicLiveEnabled: false, ownPasscode: true });

    const cloned = await call("web", "POST", "tournaments", {
      token: tokens.web,
      body: { name: "Cloned practice", practice: true, cloneFrom: "source", status: "ACTIVE" },
    });
    expect(cloned.status).toBe(200);
    const cloneId = cloned.body.id as string;
    expect((await db.doc(`tournaments/${cloneId}/teams/ta`).get()).exists).toBe(true);
    expect((await db.doc(`tournaments/${cloneId}/players/p01`).get()).exists).toBe(true);
    expect((await db.doc(`tournaments/${cloneId}/matches/m1`).get()).data()).toMatchObject({
      status: "UPCOMING",
      scoreA: 0,
      scoreB: 0,
      playSeq: 0,
    });
    expect((await db.collection(`tournaments/${cloneId}/matches/m1/plays`).get()).empty).toBe(true);
    expect((await db.doc(`tournaments/${cloneId}/private/security`).get()).exists).toBe(false);

    const publicList = await call("web", "GET", "tournaments");
    expect(publicList.body.tournaments.some((t: { id: string }) => t.id === cloneId || t.id === empty.body.id)).toBe(false);
    expect((await call("web", "GET", "tournaments/[tournamentId]", { params: { tournamentId: cloneId } })).status).toBe(404);
    expect((await call("fantasy", "GET", "tournaments", { token: tokens.fantasy })).body.tournaments.some((t: { id: string }) => t.id === cloneId)).toBe(false);
    expect((await call("fantasy", "GET", "tournaments/[tournamentId]/fantasy/config", { token: tokens.fantasy, params: { tournamentId: cloneId } })).status).toBe(404);
    expect((await call("web", "PATCH", "tournaments/[tournamentId]", { token: tokens.web, params: { tournamentId: cloneId }, body: { publicLiveEnabled: true } })).status).toBe(409);
    expect((await call("web", "PATCH", "tournaments/[tournamentId]", { token: tokens.web, params: { tournamentId: cloneId }, body: { practice: false } })).status).toBe(400);
    expect((await call("tracker", "POST", "tournaments/[tournamentId]/matches/simulate-all", {
      token: tokens.tracker,
      params: { tournamentId: "source" },
    })).status).toBe(409);
    expect((await call("tracker", "POST", "tournaments/[tournamentId]/matches/[matchId]/simulate", {
      token: tokens.tracker,
      params: { tournamentId: cloneId, matchId: "m2" },
    })).status).toBe(200);

    await db.doc(`tournaments/${cloneId}`).update({ status: "COMPLETED" });
    expect((await call("web", "POST", "admin/archives/[tournamentId]/seal", {
      token: tokens.web,
      params: { tournamentId: cloneId },
      body: { action: "freeze", options: { title: "Practice" } },
    })).status).toBe(409);
  });

  it("refuses cloning onto a real tournament", async () => {
    const res = await call("web", "POST", "tournaments", {
      token: tokens.web,
      body: { name: "Not practice", statTrackerId: "volleyball.v1", cloneFrom: "source" },
    });
    expect(res.status).toBe(400);
  });

  it("stores derived age when birth date is private on convert", async () => {
    await db.doc("registrationForms/prac").set({
      fields: [
        { id: "firstName", label: "First", enabled: true },
        { id: "dateOfBirth", label: "Date of birth", type: "date", enabled: true },
        { id: "email", label: "Email", type: "email", enabled: true },
      ],
    });
    await db.doc("events/prac-ev").set({ title: "Practice convert", registrationFormId: "prac" });
    await db.doc("events/prac-ev/event_registrations/r1").set({
      firstName: "Sam",
      dateOfBirth: "01/15/1995",
      email: "sam@example.com",
      status: "CONFIRMED",
    });
    const res = await call("web", "POST", "admin/tournaments/convert", {
      token: tokens.web,
      body: {
        eventId: "prac-ev",
        statTrackerId: "volleyball.v1",
        playerProfile: {
          nameFieldIds: ["firstName"],
          fields: [
            { id: "dateOfBirth", visibility: "private" },
            { id: "email", visibility: "private" },
          ],
        },
      },
    });
    expect(res.status).toBeLessThan(300);
    const player = (await db.doc(`tournaments/${res.body.tournamentId}/players/r1`).get()).data()!;
    expect(player.age).toBeGreaterThan(20);
    expect(player.dateOfBirth).toBeUndefined();
    expect(player.profile).toEqual([]);
    const priv = (await db.doc(`tournaments/${res.body.tournamentId}/playersPrivate/r1`).get()).data()!;
    expect(priv.profile.map((line: { id: string }) => line.id).sort()).toEqual(["dateOfBirth", "email"]);
  });
});
