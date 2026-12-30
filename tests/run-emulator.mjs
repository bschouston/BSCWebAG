import { spawnSync } from "node:child_process";

const run = (cmd, env = process.env) => spawnSync(cmd, { stdio: "inherit", shell: true, env }).status ?? 1;

if (process.argv[2] === "--inside") {
  process.exit(run("npx vitest run", { ...process.env, BSC_EMULATOR_TESTS: "1" }));
}
process.exit(run('firebase emulators:exec --project demo-bsc --only auth,firestore,storage "node tests/run-emulator.mjs --inside"'));
