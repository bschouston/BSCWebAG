import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export const ROOT = resolve(__dirname, "..");

export const GUARDED_ROOTS = [
  "apps/web/src/app/api/tournaments/[tournamentId]",
  "apps/web/src/app/api/admin/tournaments/[tournamentId]",
  "apps/tracker/src/app/api/tournaments",
  "apps/tracker/src/app/api/locks",
  "apps/fantasy/src/app/api/tournaments",
];

export function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
  );
}

export const rel = (file: string) => relative(ROOT, file).replace(/\\/g, "/");

export type WriteHandler = { file: string; app: string; method: string; body: string };

/** Every mutating handler in the tournament route folders. */
export function writeHandlers(): WriteHandler[] {
  return GUARDED_ROOTS.flatMap((r) => walk(join(ROOT, r)))
    .filter((f) => /route\.tsx?$/.test(f))
    .flatMap((f) => {
      const src = readFileSync(f, "utf8");
      return src
        .split(/^(?=export )/m)
        .flatMap((body) => {
          const m = /^export (?:async )?(?:function|const) (POST|PUT|PATCH|DELETE)\b/.exec(body);
          return m ? [{ file: rel(f), app: rel(f).split("/")[1], method: m[1], body }] : [];
        });
    });
}
