import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertTournamentWritable,
  canWriteTournament,
  guardTournamentWrite,
  isTournamentReadOnlyError,
} from "../packages/shared/src/tournament-guard";
import { ROOT, rel, walk, writeHandlers } from "./route-inventory";

const fakeDb = (data?: { status?: unknown }) => ({
  collection: () => ({ doc: () => ({ get: async () => ({ exists: !!data, data: () => data }) }) }),
});

describe("write policy", () => {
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
    expect(h.body).toMatch(/(guardTournamentWrite|assertTournamentWritable|isTournamentWritable|canWriteTournament)\(/);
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
      "apps/tracker/src/lib/tracker-audit.ts",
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
