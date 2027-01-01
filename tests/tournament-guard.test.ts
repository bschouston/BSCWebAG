import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertTournamentWritable,
  canSealTournament,
  canWriteTournament,
  tournamentWriteBlock,
  type TournamentWriteCapability,
  guardTournamentWrite,
  isTournamentReadOnlyError,
} from "../packages/shared/src/tournament-guard";
import { ROOT, rel, walk, writeHandlers } from "./route-inventory";

const fakeDb = (data?: { status?: unknown }) => ({
  collection: () => ({ doc: () => ({ get: async () => ({ exists: !!data, data: () => data }) }) }),
});

const CAPS: TournamentWriteCapability[] = ["admin", "capture", "fantasy", "sync", "rebuild", "maintenance"];

describe("write policy", () => {
  it("allows only admin corrections once completed", () => {
    for (const c of CAPS) expect(canWriteTournament("COMPLETED", c)).toBe(c === "admin" || c === "rebuild");
  });
  it("blocks everything while frozen", () => {
    for (const c of CAPS) expect(tournamentWriteBlock({ status: "COMPLETED", archiveFreeze: { attemptId: "a" } }, c)).toMatch(/frozen/);
  });
  it("seals only finished, unsealed tournaments", () => {
    expect(canSealTournament({ status: "COMPLETED" })).toBe(true);
    expect(canSealTournament({ status: "ARCHIVED" })).toBe(true);
    expect(canSealTournament({ status: "ACTIVE" })).toBe(false);
    expect(canSealTournament({ status: "DRAFT" })).toBe(false);
    expect(canSealTournament({ status: "ARCHIVED", archiveSealedAt: "x" })).toBe(false);
  });
  it("blocks only archived tournaments", async () => {
    expect(canWriteTournament("ARCHIVED", "admin")).toBe(false);
    for (const s of ["DRAFT", "ACTIVE", undefined]) expect(canWriteTournament(s, "capture")).toBe(true);
    expect(await guardTournamentWrite(fakeDb(), "x", "admin")).toBeNull();
    expect((await guardTournamentWrite(fakeDb({ status: "ARCHIVED" }), "x", "admin"))?.status).toBe(409);
    const err = await assertTournamentWritable(fakeDb({ status: "ARCHIVED" }), "x", "rebuild").catch((e) => e);
    expect(isTournamentReadOnlyError(err)).toBe(true);
  });
});

describe("guard coverage", () => {
  const handlers = writeHandlers();
  it("finds the tournament write handlers", () => expect(handlers.length).toBeGreaterThanOrEqual(40));
  it.each(handlers.map((h) => [`${h.method} ${h.file}`, h] as const))("%s checks tournament state", (_, h) => {
    expect(h.body).toMatch(/(guardTournamentWrite|assertTournamentWritable|isTournamentWritable|canWriteTournament|tournamentWriteBlock)\(/);
  });

  it("knows every file that touches tournament data", () => {
    const known = new Set([
      "apps/web/scripts/export-tournament-backup.ts",
      "apps/web/src/app/(marketing)/page.tsx",
      "apps/web/src/app/(marketing)/live/page.tsx",
      "apps/web/src/app/(marketing)/tournament/[tournamentId]/page.tsx",
      "apps/web/src/app/api/tournaments/route.ts",
      "apps/web/src/app/api/admin/tournaments/convert/route.ts",
      "apps/web/src/lib/tournament-delete-context.ts",
      "apps/web/src/lib/admin-match-outcome.ts",
      "apps/tracker/src/lib/tracker-audit.ts",
      "apps/web/src/app/(dashboard)/admin/tournaments/[tournamentId]/layout.tsx",
      "apps/web/src/lib/archive/source.ts",
      "apps/web/src/lib/practice-tournament.ts",
      "apps/fantasy/src/lib/practice.ts",
    ]);
    const guarded = new Set(handlers.map((h) => h.file));
    const files = ["web", "tracker", "fantasy"].flatMap((app) =>
      ["src", "scripts"].flatMap((d) => {
        try { return walk(join(ROOT, "apps", app, d)); } catch { return []; }
      })
    );
    const unknown = files
      .filter((f) => /\.(ts|tsx|js|mjs|cjs)$/.test(f))
      .filter((f) => {
        const src = readFileSync(f, "utf8");
        if (!/(collection|doc)\(\s*["'`]tournaments/.test(src)) return false;
        const r = rel(f);
        if (known.has(r) || guarded.has(r) || src.includes("@bsc/shared/tournament-guard") || src.includes("STAT_PURGE_DISABLED")) return false;
        const readOnlyRoute = /route\.ts$/.test(r) && !/export (async )?(function|const) (POST|PUT|PATCH|DELETE)/.test(src);
        return !readOnlyRoute;
      })
      .map(rel);
    expect(unknown).toEqual([]);
  });
});
