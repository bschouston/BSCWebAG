import { gunzipSync } from "node:zlib";
import { Timestamp } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it } from "vitest";
import { call, db, dump, load, resetData, seedTournament, seedTracker, signIn, signInAll } from "./harness";

let tokens: Awaited<ReturnType<typeof signInAll>>;
let admin: string;
let member: string;
let seal: any;
let storage: any;

const params = { tournamentId: "cup" };
const LIFE = "admin/tournaments/[tournamentId]/lifecycle";
const A = "admin/archives/[tournamentId]";
const life = (action: string, token = admin, p = params) => call("web", "POST", LIFE, { token, params: p, body: { action } });
const step = (body: object, token = tokens.web) => call("web", "POST", `${A}/seal`, { token, params, body });
const status = async () => (await call("web", "GET", `${A}/seal`, { token: tokens.web, params })).body;
const manage = (body: object, token = tokens.web) => call("web", "POST", A, { token, params, body });
const read = (token = tokens.web) => call("web", "GET", A, { token, params });
const tour = async () => (await db.doc("tournaments/cup").get()).data()!;
const arch = async () => (await db.doc("tournamentArchives/cup").get()).data();
const files = async () => (await getStorage().bucket().getFiles({ prefix: "tournament-archives/" }))[0].map((f) => f.name);
const freeze = () => step({ action: "freeze", options: { title: "Summer Cup", notes: "Sets to 15" } });

async function download(query: string, token = admin) {
  const mod = await load(`apps/web/src/app/api/${A}/download/route.ts`);
  const res: Response = await mod.GET(new NextRequest(`http://localhost/x?${query}`, { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve(params) });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, text: query.includes("backup") && res.ok ? gunzipSync(buf).toString() : buf.toString() };
}

describe.skipIf(!!process.env.BSC_SOURCE_ROOT)("lifecycle and archive", () => {
  beforeAll(async () => {
    await resetData();
    await getStorage().bucket().deleteFiles({ prefix: "tournament-archives/" });
    tokens = await signInAll();
    admin = await signIn("staff", { role: "ADMIN" });
    member = await signIn("member", { role: "MEMBER" });
    seal = await load("apps/web/src/lib/archive/seal.ts");
    storage = await load("apps/web/src/lib/archive/storage.ts");
    await seedTracker();
    const { ref } = await seedTournament("cup", "DRAFT");
    await ref.update({ publicLiveEnabled: false, startDate: "2027-01-15T14:00:00.000Z" });
    await ref.collection("players").doc("p01").update({ email: "p01@example.com", dateOfBirth: "01/15/1995", photoUrl: "https://img.test/a.jpg" });
    await db.doc("events/ev-cup/event_registrations/p01").update({ playerPhotoUrl: "https://img.test/a.jpg" });
    await ref.collection("fantasyTeams").doc("fan").set({ teamName: "Dream", ownerDisplayName: "Fan Owner", ownerEmail: "fan@example.com", playerIds: ["p01"] });
  });

  it("moves through the lifecycle", async () => {
    expect((await life("activate", member)).status).toBe(403);
    expect((await life("complete")).status).toBe(409);
    expect((await life("archive")).status).toBe(400);
    expect((await call("web", "PATCH", "tournaments/[tournamentId]", { token: admin, params, body: { status: "ARCHIVED" } })).status).toBe(400);
    expect((await life("activate")).status).toBe(200);
    expect(await tour()).toMatchObject({ status: "ACTIVE", publicLiveEnabled: true });
    expect((await call("tracker", "POST", "tournaments/[tournamentId]/matches/simulate-all", { token: tokens.tracker, params })).status).toBe(409);
    for (const mid of ["m1", "m2", "m3"]) {
      const winner = mid === "m2" ? "tc" : "ta";
      await db.doc(`tournaments/cup/matches/${mid}`).update({
        status: "COMPLETED", scoreA: 2, scoreB: 0, currentSet: 2,
        setScores: [{ a: 25, b: 20 }, { a: 25, b: 20 }],
        winnerTeamId: winner, playSeq: 1,
      });
      await db.doc(`tournaments/cup/matches/${mid}/plays/s1`).set({
        seq: 1, teamKey: "A", setNumber: 1, entries: [{ playerId: "p01", statKey: "serve_ace" }],
        pointTo: "A", deleted: false,
      });
    }
    expect((await life("complete")).status).toBe(200);
    expect(await tour()).toMatchObject({ status: "COMPLETED", publicLiveEnabled: false });
    expect((await life("reopen")).status).toBe(200);
    expect(await tour()).toMatchObject({ status: "ACTIVE", publicLiveEnabled: true });
    await db.doc("tournaments/cup").update({ publicLiveEnabled: false });
    await life("complete");
    await life("reopen");
    expect((await tour()).publicLiveEnabled).toBe(false);
    expect((await life("complete")).status).toBe(200);
  });

  it("starts converted events as drafts", async () => {
    await db.doc("registrationForms/f1").set({ fields: [{ id: "firstName", label: "First" }] });
    await db.doc("events/conv").set({ title: "Convert me", registrationFormId: "f1" });
    const res = await call("web", "POST", "admin/tournaments/convert", { token: admin, body: { eventId: "conv", statTrackerId: "volleyball.v1", playerProfile: { nameFieldIds: ["firstName"], fields: [] } } });
    expect(res.status).toBeLessThan(300);
    expect((await db.doc(`tournaments/${res.body.tournamentId}`).get()).data()).toMatchObject({ status: "DRAFT", publicLiveEnabled: false });
    expect((await db.doc(`tournaments/${res.body.tournamentId}/settings/tracker`).get()).exists).toBe(true);
  });

  it("allows only admin corrections when completed", async () => {
    expect((await call("tracker", "POST", "locks/acquire", { token: tokens.tracker, body: { ...params, matchId: "m1", teamKey: "A" } })).status).toBe(409);
    expect((await call("fantasy", "PATCH", "tournaments/[tournamentId]/fantasy/teams", { token: tokens.fantasy, params, body: { locked: true } })).status).toBe(409);
    expect((await call("web", "POST", "admin/tournaments/[tournamentId]/sync-registrations", { token: admin, params })).status).toBe(409);
    expect((await call("web", "PATCH", "tournaments/[tournamentId]/teams/[teamId]", { token: admin, params: { ...params, teamId: "ta" }, body: { name: "Team Alpha" } })).status).toBe(200);
    expect((await call("web", "POST", "tournaments/[tournamentId]/stats/rebuild", { token: admin, params })).status).toBe(200);
    await db.doc("tournaments/cup/matchRecovery/r1").set({ kind: "reset" });
    await db.doc("tournaments/cup/matchRecovery/r1/chunks/c1").set({ plays: [] });
  });

  it("restricts sealing to super admins", async () => {
    expect((await call("web", "GET", `${A}/seal`, { token: admin, params })).status).toBe(403);
    expect((await step({ action: "freeze", options: { title: "x" } }, admin)).status).toBe(403);
    const s = await status();
    expect(s.state).toBe("review");
    expect(s.review.flags.map((f: any) => f.id)).toEqual(["champion"]);
  });

  it("freezes, previews, and cancels", async () => {
    const before = await dump("tournaments/cup");
    expect((await freeze()).status).toBe(200);
    expect((await freeze()).status).toBe(409);
    expect((await life("reopen")).status).toBe(409);
    const s = await status();
    expect(s.preview.title).toBe("Summer Cup");
    expect(s.preview.players.find((p: any) => p.id === "p01").age).toBe(32);
    expect((await read()).status).toBe(404);
    expect((await step({ action: "cancel" })).status).toBe(200);
    expect(await dump("tournaments/cup")).toEqual(before);
    expect(await dump("tournamentArchives/cup")).toEqual({});
    expect(await files()).toEqual([]);
  });

  it("resumes a failed seal", async () => {
    const { checksum } = (await freeze()).body;
    expect((await step({ action: "seal", confirmTitle: "wrong", checksum })).status).toBe(400);
    expect((await step({ action: "seal", confirmTitle: "Summer Cup", checksum: "old" })).status).toBe(409);
    const doc = (await arch())!;
    const finalPath = storage.backupPath("cup", doc.attemptId);
    await storage.writeBackup(finalPath, Buffer.from("conflicting"));
    expect((await step({ action: "seal", confirmTitle: "Summer Cup", checksum })).status).toBe(500);
    expect((await tour()).status).toBe("COMPLETED");
    expect(await status()).toMatchObject({ state: "frozen", sealAttempted: true, busy: false });
    // Simulate a crash after the final backup was written.
    await storage.deleteBackup(finalPath);
    await storage.writeBackup(finalPath, await storage.readBackupBytes(doc.version.backup));
    await db.doc("tournamentArchives/cup").update({ lease: { token: "dead", until: Date.now() + 60_000 } });
    expect((await step({ action: "cancel" })).status).toBe(409);
    await db.doc("tournamentArchives/cup").update({ lease: { token: "dead", until: Date.now() - 1 } });
    const res = await step({ action: "seal", confirmTitle: "Summer Cup", checksum });
    expect(res.body.cleanup.status).toBe("done");
    expect(await tour()).toMatchObject({ status: "ARCHIVED", archivedTitle: "Summer Cup", publicLiveEnabled: false });
    expect(await files()).toEqual([finalPath]);
    expect((await step({ action: "cancel" })).status).toBe(409);
    expect((await life("reopen")).status).toBe(409);
  });

  it("cleans up player copies and can retry", async () => {
    expect(await dump("tournaments/cup/matchRecovery/r1")).toEqual({});
    const p = (await db.doc("tournaments/cup/players/p01").get()).data()!;
    expect(p.email ?? p.dateOfBirth ?? p.photoUrl).toBeUndefined();
    expect((await db.doc("tournaments/cup/playersPrivate/p01").get()).data()).toMatchObject({ email: "p01@example.com", dateOfBirth: "01/15/1995" });
    expect((await db.doc("events/ev-cup/event_registrations/p01").get()).data()!.playerPhotoUrl).toBeTruthy();
    await db.doc("tournamentArchives/cup").update({ cleanup: { status: "failed" } });
    expect((await manage({ action: "cleanup" })).body.cleanup.status).toBe("done");
  });

  it("serves clean downloads to admins only", async () => {
    expect((await read(member)).status).toBe(403);
    expect((await download("format=json", member)).status).toBe(403);
    const view = await read(admin);
    expect(view.status).toBe(200);
    const outputs = [JSON.stringify(view.body.results)];
    for (const q of ["format=json", "format=backup", ...["standings", "matches", "players", "leaderboard", "fantasy"].map((s) => `format=csv&section=${s}`)]) {
      const d = await download(q);
      expect(d.status, q).toBe(200);
      outputs.push(d.text);
    }
    for (const o of outputs) expect(o).not.toMatch(/@example|img\.test|1995|photo|recordedBy|"tablet"/i);
    expect(JSON.parse(outputs[2]).raw.matches[0].plays.length).toBeGreaterThan(0);
  });

  it("publishes only when a super admin chooses", async () => {
    expect(await seal.getPublicArchive(db, "cup")).toBeNull();
    expect((await call("web", "GET", "results")).body).toEqual({ available: false });
    expect((await manage({ action: "visibility", isPublic: true }, admin)).status).toBe(403);
    expect((await manage({ action: "visibility", isPublic: true })).status).toBe(200);
    expect((await call("web", "GET", "results")).body).toEqual({ available: true });
    expect((await seal.listPublicArchives(db)).map((a: any) => a.title)).toEqual(["Summer Cup"]);
    expect((await seal.getPublicArchive(db, "cup")).fantasy).toEqual([]);
    await manage({ action: "visibility", isPublic: false });
    expect(await seal.getPublicArchive(db, "cup")).toBeNull();
  });

  it("shows fantasy history to fantasy users", async () => {
    expect((await call("fantasy", "GET", "history")).status).toBe(401);
    expect((await call("fantasy", "GET", "history", { token: member })).status).toBe(403);
    const res = await call("fantasy", "GET", "history", { token: tokens.fantasy });
    expect(res.body.history[0].teams[0]).toMatchObject({ rank: 1, teamName: "Dream", ownerName: "Fan Owner" });
  });

  it("detects tampering", async () => {
    const { version } = (await arch())!;
    const chunk = (await db.collection("tournamentArchives/cup/chunks").get()).docs[0];
    const original = chunk.data().data;
    await chunk.ref.update({ data: Buffer.from(original.toString().replace("Summer", "Winter")) });
    expect((await read()).status).toBe(500);
    expect((await call("fantasy", "GET", "history", { token: tokens.fantasy })).body.history).toEqual([]);
    await chunk.ref.update({ data: original });
    const file = getStorage().bucket().file(version.backup.path);
    const [bytes] = await file.download();
    await expect(storage.writeBackup(version.backup.path, Buffer.from("other"))).rejects.toThrow(/checksum/);
    await file.save(Buffer.from("tampered"));
    expect((await download("format=backup")).status).toBe(500);
    await file.save(bytes);
    expect((await download("format=backup")).status).toBe(200);
  });

  it("removes a person everywhere and logs it", async () => {
    const before = (await read()).body.results;
    const oldFiles = await files();
    expect((await manage({ action: "remove", kind: "player", id: "p01" }, admin)).status).toBe(403);
    expect((await manage({ action: "remove", kind: "player", id: "p01" })).body).toEqual({ purged: true });
    expect((await manage({ action: "remove", kind: "player", id: "p01" })).status).toBe(409);
    const after = (await read()).body;
    expect(after.results.matches).toEqual(before.matches);
    expect(after.results.standings).toEqual(before.standings);
    expect(after.results.leaderboard.rows.map((r: any) => [r.rank, r.points])).toEqual(before.leaderboard.rows.map((r: any) => [r.rank, r.points]));
    for (const q of ["format=json", "format=backup", "format=csv&section=players"]) expect((await download(q)).text).not.toContain("Firstp01");
    const now = await files();
    expect(now).toHaveLength(1);
    expect(now).not.toEqual(oldFiles);
    expect((await db.collection("tournamentArchives/cup/chunks").get()).size).toBe(1);
    expect(after.log[0]).toMatchObject({ action: "removed", by: { uid: "admin" } });
    expect(JSON.stringify(after.log)).not.toContain("Firstp01");
    expect((await read(admin)).body.log).toEqual([]);
  });

  it("seals a legacy archived tournament", async () => {
    await seedTournament("legacy", "ARCHIVED");
    await db.doc("tournaments/legacy/divisions/d1").update({ createdAt: Timestamp.now() });
    const p = { tournamentId: "legacy" };
    const go = (body: object) => call("web", "POST", `${A}/seal`, { token: tokens.web, params: p, body });
    const { checksum } = (await go({ action: "freeze", options: { title: "Legacy" } })).body;
    expect((await go({ action: "seal", confirmTitle: "Legacy", checksum })).status).toBe(200);
  });
});
