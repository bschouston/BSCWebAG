import { describe, expect, it } from "vitest";
import {
  interpretTournamentListLoad,
  isSettingsFormDirty,
  stableSettingsSnapshot,
} from "../packages/shared/src/index";

describe("settings snapshot dirty check", () => {
  it("treats equal form snapshots as clean and changed snapshots as dirty", () => {
    const saved = stableSettingsSnapshot({ stats: [{ label: "Kill" }], gridColumns: 3 });
    const same = stableSettingsSnapshot({ stats: [{ label: "Kill" }], gridColumns: 3 });
    const changed = stableSettingsSnapshot({ stats: [{ label: "Ace" }], gridColumns: 3 });

    expect(isSettingsFormDirty(saved, same)).toBe(false);
    expect(isSettingsFormDirty(saved, changed)).toBe(true);
  });

  it("does not warn before a baseline exists, and does warn for extra unsaved fields", () => {
    const current = stableSettingsSnapshot({ stats: [] });
    expect(isSettingsFormDirty(null, current)).toBe(false);
    expect(isSettingsFormDirty(null, current, true)).toBe(true);
    expect(isSettingsFormDirty(current, current, true)).toBe(true);
  });
});

describe("tournament list load", () => {
  it("keeps a successful empty list separate from a failed load", () => {
    expect(interpretTournamentListLoad(true, { tournaments: [] })).toEqual({
      ok: true,
      tournaments: [],
    });
    expect(interpretTournamentListLoad(false, { error: "Unauthorized" })).toEqual({
      ok: false,
      error: "Unauthorized",
    });
    expect(interpretTournamentListLoad(false, {})).toEqual({
      ok: false,
      error: "Failed to load tournaments",
    });
  });
});
