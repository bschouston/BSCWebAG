import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ARCHIVE_CSV_SECTIONS, archiveToCsv, parseArchive, removePersonFromArchive, toPublicArchive,
} from "../packages/shared/src/archive";
import { engineRefOf, generateDoubleEliminationBracket, listAllBracketMatches, parseTrackerConfig, requireEngine } from "../packages/shared/src/index";
import { defaultVolleyballTrackerConfig, volleyballContainer } from "../packages/shared/src/sport-containers/volleyball";
import { buildArchive, buildBackup, reviewArchive, type ArchiveOptions, type ArchiveSource } from "../apps/web/src/lib/archive/build";
import { ageOn, isBlockedProfileField } from "../apps/web/src/lib/archive/privacy";
import { isPracticeTournament } from "../packages/shared/src/practice";
import { buildTournamentPlayer } from "../apps/web/src/lib/tournament-player-profile";
import { splitChunks } from "../apps/web/src/lib/archive/storage";
import { ROOT, rel, walk } from "./route-inventory";

const engine = engineRefOf(volleyballContainer.engine);
const config = parseTrackerConfig(defaultVolleyballTrackerConfig(), requireEngine(engine), volleyballContainer).config;
const opts: ArchiveOptions = { title: "Summer Cup", notes: "MVP: Alice Archer", extraFieldIds: [] };
const NOW = new Date("2026-08-01T00:00:00Z");

function source(over: Partial<ArchiveSource> = {}): ArchiveSource {
  const teams = ["ta", "tb", "tc", "td"].map((id, i) => ({ id, name: `Team ${id}`, color: "#123456", divisionId: i < 2 ? "d1" : "d2" }));
  return {
    id: "cup", title: "Cup", sportName: "Volleyball", trackerConfig: config, rawTrackerStats: config.stats,
    tournament: { engine, startDate: "2026-07-25T13:00:00.000Z", endDate: "2026-07-26T23:00:00.000Z", createdBy: "secret-uid", standingsConfig: { manualOrder: ["tb", "ta", "tc", "td"] } },
    teams,
    divisions: [{ id: "d1", name: "A" }, { id: "d2", name: "B" }],
    players: [
      { id: "p1", displayName: "Alice Archer", teamId: "ta", number: 7, email: "alice@example.com", phone: "713-555-0100", dateOfBirth: "07/26/1996", height: `5'10"`, photoUrl: "https://img.test/a.jpg", skills: [{ key: "serving", label: "Serving", rating: 4 }] },
      { id: "p2", displayName: "bob@example.com", teamId: "tb", number: 3 },
    ],
    playersPrivate: [{ id: "p1", email: "alice@example.com" }],
    registrations: [], formFieldTypes: {},
    matches: [{ id: "m1", teamAId: "ta", teamBId: "tb", status: "COMPLETED", scheduledAt: "2026-07-25T14:00:00Z", scoreA: 2, scoreB: 0, setScores: [{ a: 2, b: 0 }, { a: 1, b: 0 }], winnerTeamId: "ta", courtNumber: 1 }],
    teamStats: [{ id: "ta", wins: 1, setsWon: 2, pointsFor: 3 }, { id: "tb", losses: 1, setsLost: 2, pointsAgainst: 3 }],
    playerStats: [
      { id: "p1", displayName: "Alice Archer", teamId: "ta", aces: 1, pointsScored: 1 },
      { id: "p2", displayName: "bob@example.com", teamId: "tb", aces: 2, pointsScored: 2 },
    ],
    locks: [],
    plays: { m1: [
      { id: "x1", seq: 1, teamKey: "A", setNumber: 1, entries: [{ playerId: "p1", statKey: "serve_ace" }], pointTo: "A", recordedBy: "secret-uid" },
      { id: "x2", seq: 2, teamKey: "B", setNumber: 1, entries: [{ playerId: "p2", statKey: "serve_ace" }, { playerId: "p2", statKey: "serve_ace" }], pointTo: "A" },
      { id: "x3", seq: 3, teamKey: "A", setNumber: 2, entries: [], pointTo: "A", kind: "score_adjust", delta: 1 },
    ] },
    fantasyTeams: [{ id: "secret-uid", teamName: "Dream", ownerDisplayName: "Olivia Owner", ownerEmail: "o@example.com", photoUrl: "https://img.test/f.png", playerIds: ["p1"] }],
    fantasyConfig: { teamSize: 5, updatedBy: "secret-uid" },
    ...over,
  };
}

const PRIVATE = /@example|555-0100|1996|https?:|img\.test|secret-uid|photo|portrait|email|dateOfBirth/i;

describe("archive builder", () => {
  it("keeps private data out of every output", () => {
    const src = source();
    const a = buildArchive(src, opts, NOW);
    const outputs = [JSON.stringify(a), JSON.stringify(buildBackup(src, a)), JSON.stringify(toPublicArchive(a)), ...ARCHIVE_CSV_SECTIONS.map((s) => archiveToCsv(a, s))];
    for (const o of outputs) expect(o).not.toMatch(PRIVATE);
    expect(Object.keys(a.fantasy[0]).sort()).toEqual(["id", "ownerName", "points", "rank", "teamName"]);
  });

  it("stores ranks, both point columns, and age on the day", () => {
    const a = buildArchive(source(), opts, NOW);
    expect(a.players.find((p) => p.id === "p1")).toMatchObject({ age: 29, height: `5'10"`, skills: [{ label: "Serving", rating: 4 }] });
    expect(a.leaderboard.rows.map((r) => [r.rank, r.playerId, r.values.pointsScored])).toEqual([[1, "p2", 2], [2, "p1", 1]]);
    expect(a.leaderboard.rows[0].points).toBe(a.leaderboard.rows[1].points * 2);
    expect(a.standings.tables[0].rows[0].teamId).toBe("tb");
    expect(parseArchive(JSON.stringify(a))).toEqual(a);
    expect(() => parseArchive('{"formatVersion":99}')).toThrow();
  });

  it("uses an active custom order in every division, otherwise automatic ranking", () => {
    const src = source();
    const division = () => buildArchive(src, opts, NOW).standings.tables[1].rows.map((r) => r.teamId);
    expect(division()).toEqual(["tb", "ta"]);
    src.tournament.standingsConfig = { manualOrder: null };
    expect(division()).toEqual(["ta", "tb"]);
  });

  it("records the engine in backups and refuses a missing one", () => {
    const src = source();
    expect((buildBackup(src, buildArchive(src, opts, NOW)) as any).raw.settings.engine).toEqual(engine);
    delete src.tournament.engine;
    expect(() => buildArchive(src, opts, NOW)).toThrow(/no scoring engine/);
    expect(() => reviewArchive(src)).toThrow(/no scoring engine/);
  });

  it("flags problems for review", () => {
    const src = source();
    expect(reviewArchive(src).flags.map((f) => f.id)).toEqual(["champion"]);
    src.matches.push({ id: "m2", teamAId: "tc", teamBId: "td", status: "UPCOMING" });
    src.locks.push({ id: "l", matchId: "m2", expiresAt: Date.now() + 60_000 });
    src.plays.m1[0].simulated = true;
    src.playerStats[0].aces = 5;
    expect(reviewArchive(src).flags.map((f) => f.id)).toEqual(["unfinished", "locks", "simulated", "champion", "stats"]);
  });

  it("resolves the saved bracket and champion", () => {
    const src = source();
    const structure = generateDoubleEliminationBracket({ teams: src.teams.map((t) => ({ teamId: t.id, name: t.name })) });
    src.tournament.playoffBracket = { generatedAt: "", seeds: src.teams.map((t, i) => ({ teamId: t.id, seed: i + 1, name: t.name })), structure };
    const results = new Map<string, [string, string]>();
    const all = listAllBracketMatches(structure);
    const get = (r: any): string | undefined => (r.type === "team" ? r.teamId : results.get(r.matchId)?.[r.type === "winner" ? 0 : 1]);
    for (let pass = 0; pass < 10; pass++) for (const m of all) {
      const [a, b] = [get(m.teamA), get(m.teamB)];
      if (results.has(m.id) || !a || !b) continue;
      results.set(m.id, [a, b]);
      src.matches.push({ id: `po-${m.id}`, phase: "PLAYOFF", bracketMatchId: m.id, teamAId: a, teamBId: b, status: "COMPLETED", scoreA: 2, scoreB: 1, winnerTeamId: a });
    }
    const a = buildArchive(src, opts, NOW);
    const slots = a.bracket!.rounds.flatMap((r) => r.matches.flatMap((m) => m.slots));
    expect(slots.every((s) => s.teamId)).toBe(true);
    expect(a.champion?.teamId).toBe(results.get(structure.finals[0].id)![0]);
    expect(a.champion?.runnerUpName).toBeTruthy();
  });

  it("keeps only chosen, safe extra fields and hides them publicly", () => {
    const fields = [["pos", "Position"], ["f2", "Contact number"], ["f3", "Born"], ["f4", "Nickname"], ["f5", "City"], ["f6", "Secret"]].map(([id, label]) => ({ id, label, visibility: id === "f6" ? "private" : "public" }));
    const src = source({
      tournament: { engine, playerProfile: { nameFieldIds: ["n"], portraitFieldId: "pic", fields } },
      formFieldTypes: { f3: "date" },
      players: [{ id: "p1", displayName: "Alice Archer", teamId: "ta", portraitUrl: "https://img.test/p.jpg", profile: [
        { id: "pos", label: "Position", value: "Setter" }, { id: "f2", label: "Contact number", value: "x" }, { id: "f3", label: "Born", value: "x" },
        { id: "f4", label: "Nickname", value: "alice@example.com" }, { id: "f5", label: "City", value: "Houston" }, { id: "f6", label: "Secret", value: "hidden" },
      ] }],
    });
    expect(reviewArchive(src).extraFields.map((f) => f.id)).toEqual(["pos", "f5"]);
    const a = buildArchive(src, { ...opts, extraFieldIds: ["pos", "f2", "f3", "f4", "f6"] }, NOW);
    expect(a.players[0].extra).toEqual([{ id: "pos", label: "Position", value: "Setter" }]);
    expect(JSON.stringify(a)).not.toMatch(PRIVATE);
    const pub = toPublicArchive(a);
    expect(pub.fantasy).toEqual([]);
    expect(pub.players[0].extra).toEqual([]);
    expect(toPublicArchive({ ...a, players: [{ ...a.players[0], teamId: null }] }).players).toEqual([]);
  });

  it("recognizes blocked fields and computes ages", () => {
    for (const f of ["email", "whatsappNumber", "dateOfBirth", "playerPhotoUrl", "its", "icePhone", "waiverSignature"]) expect(isBlockedProfileField(f, f), f).toBe(true);
    for (const f of ["strongestPosition", "priorExperience", "playFrequency", "isCaptain"]) expect(isBlockedProfileField(f, f), f).toBe(false);
    expect(ageOn("2000-07-25", "2026-07-25T13:00:00Z", "America/Chicago")).toBe(26);
    expect(ageOn("02/31/2000", "2026-07-25T13:00:00Z", "UTC")).toBeNull();
    expect(isPracticeTournament({ practice: true })).toBe(true);
    expect(isPracticeTournament({ practice: false })).toBe(false);
    const built = buildTournamentPlayer(
      { firstName: "Ada", dateOfBirth: "01/15/1995", playerPhotoUrl: "javascript:alert(1)" },
      {
        nameFieldIds: ["firstName"],
        portraitFieldId: "playerPhotoUrl",
        fields: [{ id: "dateOfBirth", label: "Date of birth", visibility: "private" }],
      }
    );
    expect(built.portraitUrl).toBeNull();
    expect(built.publicAge).toBeGreaterThan(20);
    expect(built.publicProfile).toEqual([]);
    expect(built.privateProfile[0]?.id).toBe("dateOfBirth");
  });
});

describe("archive outputs", () => {
  it("removes a person without changing results", () => {
    const a = buildArchive(source(), opts, NOW);
    const b = removePersonFromArchive(removePersonFromArchive(a, { kind: "player", id: "p1" }), { kind: "fantasy", id: "f1" });
    expect(JSON.stringify(b)).not.toMatch(/Alice|Olivia|Serving|Dream/);
    expect(b.leaderboard.rows.map(({ name: _n, ...r }) => r)).toEqual(a.leaderboard.rows.map(({ name: _n, ...r }) => r));
    expect(b.fantasy[0].points).toBe(a.fantasy[0].points);
    expect(b.standings).toEqual(a.standings);
    expect(b.matches).toEqual(a.matches);
    expect(() => removePersonFromArchive(a, { kind: "player", id: "nope" })).toThrow();
  });

  it("neutralizes spreadsheet formulas", () => {
    const a = buildArchive(source(), opts, NOW);
    a.fantasy[0].teamName = "=HYPERLINK(1)";
    expect(archiveToCsv(a, "fantasy")).toContain("'=HYPERLINK(1)");
  });

  it("splits results into chunks under 1 MB", () => {
    const data = Buffer.alloc(2_300_000, 7);
    const chunks = splitChunks(data);
    expect(chunks.every((c) => c.length < 1_000_000)).toBe(true);
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
  });
});

describe("viewer independence", () => {
  const imports = (file: string) => [...readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
  const find = (base: string) => [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((f) => existsSync(f) && statSync(f).isFile());

  it("the archive format imports nothing", () => {
    expect(imports(join(ROOT, "packages/shared/src/archive.ts"))).toEqual([]);
  });

  it("the viewer never reaches scoring code", () => {
    const src = join(ROOT, "apps/web/src");
    const queue = walk(join(src, "components/archive"));
    const seen = new Set<string>();
    const external = new Set<string>();
    while (queue.length) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      for (const i of imports(f)) {
        const target = i.startsWith("@/") ? find(join(src, i.slice(2))) : i.startsWith(".") ? find(resolve(dirname(f), i)) : undefined;
        if (target) queue.push(target);
        else external.add(i);
      }
    }
    expect([...external].filter((i) => i.startsWith("@bsc/") && i !== "@bsc/shared/archive")).toEqual([]);
    expect([...seen].map(rel).filter((f) => /lib\/archive|components\/tournament|lib\/(public|registration)/.test(f))).toEqual([]);
  });
});
