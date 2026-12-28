import { addChicagoDateKeyDays, chicagoDateKey } from "@/lib/chicago-time";
import {
  LEGACY_TOKEN_USD,
  attributeEventTokenUsage,
  buildWeeklyEventEconomicsRows,
  economicsTxFromRaw,
  groupWeeklyEconomicsRows,
  parseEconomicsSnapshot,
  totalValueUsd,
  type WeeklyEconomicsGroupBy,
  type WeeklyEventEconomicsInput,
  type WeeklyEventEconomicsRow,
} from "@/lib/token-economics";
import { chicagoWeekStart, type TokenReportGroupBy } from "@/lib/token-report-query";

type WeeklyEconomicsGroup = ReturnType<typeof groupWeeklyEconomicsRows>[number];

export type WeeklyEconomicsEventRow = WeeklyEventEconomicsRow & {
  /** Chicago Monday YYYY-MM-DD of the event's week, or "unknown". */
  weekKey: string;
};

export type WeeklyEconomicsWeek = WeeklyEconomicsGroup & {
  events: WeeklyEconomicsEventRow[];
};

export type WeeklyEconomicsReport = {
  legacyTokenUsd: number;
  totals: {
    tokensNet: number;
    tokensLegacy: number;
    tokensPurchased: number;
    tokensFree: number;
    valueUsd: number;
    valueLegacyUsd: number;
    valuePurchasedUsd: number;
    valueFreeUsd: number;
    actualCostUsd: number;
    profitUsd: number | null;
    eventsWithCost: number;
    eventsMissingCost: number;
    eventsFromSnapshot: number;
    eventCount: number;
  };
  supplyHint: {
    legacyMintedTokens: number;
    legacyValuedUsd: number;
    purchasedMintedTokens: number;
    purchasedMintedUsd: number;
    freeMintedTokens: number;
  };
  rows: WeeklyEconomicsEventRow[];
  groups: WeeklyEconomicsGroup[];
  /** Always grouped by Chicago week, newest first, with each week's events. */
  weeks: WeeklyEconomicsWeek[];
  groupBy: WeeklyEconomicsGroupBy;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function weekKeyFromIso(iso: string | null): string {
  if (!iso) return "unknown";
  return chicagoWeekStart(chicagoDateKey(new Date(iso)));
}

/** Readable Monday–Sunday range, e.g. "Dec 21–27, 2026". */
export function formatWeekLabel(weekKey: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekKey)) return "Unknown week";
  const [sy, sm, sd] = weekKey.split("-").map(Number);
  const [ey, em, ed] = addChicagoDateKeyDays(weekKey, 6).split("-").map(Number);
  const start = `${MONTHS[sm - 1]} ${sd}`;
  if (sy !== ey) return `${start}, ${sy} – ${MONTHS[em - 1]} ${ed}, ${ey}`;
  if (sm !== em) return `${start} – ${MONTHS[em - 1]} ${ed}, ${ey}`;
  return `${start}–${ed}, ${ey}`;
}

function formatMonthLabel(monthKey: string): string {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) return "Unknown month";
  const [y, m] = monthKey.split("-").map(Number);
  return `${MONTHS_LONG[m - 1]} ${y}`;
}

function toDate(value: unknown): Date | null {
  if (
    value &&
    typeof value === "object" &&
    "toDate" in value &&
    typeof (value as { toDate: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function weeklyEventFromDoc(
  id: string,
  data: Record<string, unknown>
): WeeklyEventEconomicsInput | null {
  if (data.category !== "WEEKLY_SPORTS") return null;
  const cost =
    typeof data.actualCostUsd === "number" && Number.isFinite(data.actualCostUsd)
      ? data.actualCostUsd
      : null;
  return {
    id,
    title: typeof data.title === "string" ? data.title : id,
    sportId: typeof data.sportId === "string" ? data.sportId : "",
    seriesId: typeof data.seriesId === "string" && data.seriesId ? data.seriesId : null,
    startTime: toDate(data.startTime),
    status: typeof data.status === "string" ? data.status : "",
    actualCostUsd: cost,
    economicsSnapshot: parseEconomicsSnapshot(data.economicsSnapshot),
  };
}

function resolveGroupBy(groupBy: TokenReportGroupBy): WeeklyEconomicsGroupBy {
  if (
    groupBy === "event" ||
    groupBy === "week" ||
    groupBy === "month" ||
    groupBy === "sport" ||
    groupBy === "series"
  ) {
    return groupBy;
  }
  return "week";
}

export function buildWeeklyEconomicsReport(opts: {
  events: WeeklyEventEconomicsInput[];
  ledgerRaw: Array<{ id: string; data: Record<string, unknown> }>;
  groupBy: TokenReportGroupBy;
  sportLabels: Map<string, string>;
  seriesLabels: Map<string, string>;
}): WeeklyEconomicsReport {
  const economicsTxs = opts.ledgerRaw.map((r) => economicsTxFromRaw(r.id, r.data));
  const attributed = attributeEventTokenUsage(economicsTxs);
  // Only finalized weeks: DRAFT / PUBLISHED / CANCELLED (etc.) must not affect cost or P&L.
  const completedEvents = opts.events.filter((e) => e.status === "COMPLETED");
  const rows: WeeklyEconomicsEventRow[] = buildWeeklyEventEconomicsRows(
    completedEvents,
    attributed.byEvent
  )
    .sort((a, b) => {
      const ta = a.startIso ? new Date(a.startIso).getTime() : 0;
      const tb = b.startIso ? new Date(b.startIso).getTime() : 0;
      return tb - ta;
    })
    .map((r) => ({ ...r, weekKey: weekKeyFromIso(r.startIso) }));

  const groupBy = resolveGroupBy(opts.groupBy);
  const labels = {
    sportLabel: (id: string) => opts.sportLabels.get(id) || id || "Unknown sport",
    seriesLabel: (id: string) => opts.seriesLabels.get(id) || id || "Unknown series",
    weekKey: weekKeyFromIso,
    weekLabel: formatWeekLabel,
    monthKey: (iso: string | null) => {
      if (!iso) return "unknown";
      return chicagoDateKey(new Date(iso)).slice(0, 7);
    },
    monthLabel: formatMonthLabel,
  };
  const groups = groupWeeklyEconomicsRows(rows, groupBy, labels);
  const weekGroups = groupBy === "week" ? groups : groupWeeklyEconomicsRows(rows, "week", labels);
  const eventsByWeek = new Map<string, WeeklyEconomicsEventRow[]>();
  for (const r of rows) {
    const list = eventsByWeek.get(r.weekKey) ?? [];
    list.push(r);
    eventsByWeek.set(r.weekKey, list);
  }
  const weeks: WeeklyEconomicsWeek[] = weekGroups.map((g) => ({
    ...g,
    events: [...(eventsByWeek.get(g.key) ?? [])].reverse(),
  }));

  let tokensNet = 0;
  let tokensLegacy = 0;
  let tokensPurchased = 0;
  let tokensFree = 0;
  let valueUsd = 0;
  let valueLegacyUsd = 0;
  let valuePurchasedUsd = 0;
  let valueFreeUsd = 0;
  let actualCostUsd = 0;
  let eventsWithCost = 0;
  let eventsMissingCost = 0;
  let eventsFromSnapshot = 0;

  for (const r of rows) {
    tokensNet += r.tokensNet;
    tokensLegacy += r.tokensLegacy;
    tokensPurchased += r.tokensPurchased;
    tokensFree += r.tokensFree;
    valueUsd += r.valueUsd;
    valueLegacyUsd += r.valueLegacyUsd;
    valuePurchasedUsd += r.valuePurchasedUsd;
    valueFreeUsd += r.valueFreeUsd;
    if (r.actualCostUsd != null) {
      actualCostUsd += r.actualCostUsd;
      eventsWithCost += 1;
    } else {
      eventsMissingCost += 1;
    }
    if (r.fromSnapshot) eventsFromSnapshot += 1;
  }

  return {
    legacyTokenUsd: LEGACY_TOKEN_USD,
    totals: {
      tokensNet,
      tokensLegacy,
      tokensPurchased,
      tokensFree,
      valueUsd,
      valueLegacyUsd,
      valuePurchasedUsd,
      valueFreeUsd,
      actualCostUsd,
      profitUsd: eventsWithCost > 0 ? valueUsd - actualCostUsd : null,
      eventsWithCost,
      eventsMissingCost,
      eventsFromSnapshot,
      eventCount: rows.length,
    },
    supplyHint: {
      legacyMintedTokens: attributed.legacyMintedTokens,
      legacyValuedUsd: attributed.legacyMintedTokens * LEGACY_TOKEN_USD,
      purchasedMintedTokens: attributed.purchasedMintedTokens,
      purchasedMintedUsd: attributed.purchasedMintedUsd,
      freeMintedTokens: attributed.freeMintedTokens,
    },
    rows,
    groups,
    weeks,
    groupBy,
  };
}

/** Re-export helper used by CSV. */
export { totalValueUsd };
