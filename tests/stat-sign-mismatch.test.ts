import { describe, expect, it } from "vitest";
import {
  applyGenericFaultTemplateDefault,
  listSportContainers,
  statHasSignMismatch,
  statSignMismatchMessages,
  type TrackerConfig,
} from "../packages/shared/src/index";

const volleyballDefault = () =>
  listSportContainers().find((m) => m.sport === "volleyball")!.defaultConfig();

describe("stat sign mismatch", () => {
  it("flags negative stats with positive points and positive stats with negative points", () => {
    expect(statHasSignMismatch({ category: "negative", points: 1 })).toBe(true);
    expect(statHasSignMismatch({ category: "negative_scoring", points: 0.5 })).toBe(true);
    expect(statHasSignMismatch({ category: "positive", points: -1 })).toBe(true);
    expect(statHasSignMismatch({ category: "positive_points", points: -2 })).toBe(true);
    expect(statHasSignMismatch({ category: "positive_scoring", points: -1 })).toBe(true);
  });

  it("allows matching signs and zero points", () => {
    expect(statHasSignMismatch({ category: "negative", points: -1 })).toBe(false);
    expect(statHasSignMismatch({ category: "positive", points: 1 })).toBe(false);
    expect(statHasSignMismatch({ category: "positive_points", points: 2 })).toBe(false);
    expect(statHasSignMismatch({ category: "negative", points: 0 })).toBe(false);
    expect(statHasSignMismatch({ category: "positive", points: 0 })).toBe(false);
    expect(statHasSignMismatch({ category: "negative", points: Number.NaN })).toBe(false);
  });

  it("lists readable warnings and still treats the config as savable", () => {
    const messages = statSignMismatchMessages([
      { label: "Generic Fault", category: "negative", points: 1 },
      { label: "Kill", category: "positive_points", points: 2 },
      { label: "Dig", category: "positive", points: 0 },
    ]);
    expect(messages).toEqual([
      "Generic Fault is a negative stat with 1 Fantasy point. Saving is still allowed.",
    ]);
  });
});

describe("Generic Fault template default", () => {
  it("sets Generic Fault to -1 on a volleyball template without changing other stats", () => {
    const base = volleyballDefault();
    const config: TrackerConfig = {
      ...base,
      stats: [
        ...base.stats,
        {
          key: "generic_fault",
          label: "Generic Fault",
          shortLabel: "Fault",
          category: "negative",
          points: 1,
          showInTracker: true,
          showInLeaderboard: true,
          countInFantasy: true,
          requiresPlayer: true,
          aggregateField: "genericFaults",
          enabled: true,
          order: base.stats.length,
        },
      ],
    };

    const result = applyGenericFaultTemplateDefault(config);
    expect(result.changed).toBe(true);
    expect(result.config.stats.find((s) => s.key === "generic_fault")?.points).toBe(-1);
    expect(result.config.stats.find((s) => s.key === "attack_error")?.points).toBe(-1);
    expect(base.stats.every((s, i) => result.config.stats[i]?.points === s.points)).toBe(true);
  });

  it("does not rewrite a non-volleyball config or an already-correct Generic Fault", () => {
    const config = volleyballDefault();
    const withFault: TrackerConfig = {
      ...config,
      stats: [
        ...config.stats,
        {
          key: "custom_fault",
          label: "Generic Fault",
          shortLabel: "Fault",
          category: "negative",
          points: -1,
          showInTracker: true,
          showInLeaderboard: true,
          requiresPlayer: true,
          aggregateField: "customFaults",
          enabled: true,
          order: config.stats.length,
        },
      ],
    };
    expect(applyGenericFaultTemplateDefault(withFault).changed).toBe(false);
    expect(
      applyGenericFaultTemplateDefault({ ...withFault, sport: "basketball" }).changed
    ).toBe(false);
  });
});
