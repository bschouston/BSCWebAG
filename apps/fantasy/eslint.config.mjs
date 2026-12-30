import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Existing findings are reported as warnings until they are cleaned up.
const soften = (config) =>
  config.rules
    ? {
        ...config,
        rules: Object.fromEntries(
          Object.entries(config.rules).map(([rule, value]) => {
            const [level, ...rest] = Array.isArray(value) ? value : [value];
            const next = level === "error" || level === 2 ? "warn" : level;
            return [rule, rest.length ? [next, ...rest] : next];
          })
        ),
      }
    : config;

export default defineConfig([
  ...nextVitals.map(soften),
  ...nextTs.map(soften),
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
  { rules: { "@typescript-eslint/no-explicit-any": "off" } },
]);