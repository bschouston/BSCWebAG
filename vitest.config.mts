import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const root = resolve(process.env.BSC_SOURCE_ROOT || ".");
const emulator = process.env.BSC_EMULATOR_TESTS === "1";

export default defineConfig({
  plugins: [
    {
      // Each app maps "@/..." to its own src folder.
      name: "app-alias",
      enforce: "pre",
      async resolveId(id, importer) {
        if (!id.startsWith("@/") || !importer) return null;
        const src = /^(.*\/apps\/[^/]+\/src)\//.exec(importer.replace(/\\/g, "/"))?.[1];
        return src ? this.resolve(`${src}/${id.slice(2)}`, importer, { skipSelf: true }) : null;
      },
    },
  ],
  resolve: {
    alias: [
      { find: /^server-only$/, replacement: resolve("tests/empty.ts") },
      { find: /^@bsc\/shared$/, replacement: resolve(root, "packages/shared/src/index.ts") },
      { find: /^@bsc\/shared\/(.*)$/, replacement: resolve(root, "packages/shared/src") + "/$1.ts" },
    ],
  },
  test: {
    include: emulator ? ["tests/emulator/**/*.test.ts"] : ["tests/*.test.ts"],
    testTimeout: emulator ? 120_000 : 10_000,
    hookTimeout: 60_000,
    fileParallelism: !emulator,
  },
});
