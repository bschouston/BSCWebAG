"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SportEvent } from "@/types";
import {
  addChicagoDateKeyDays,
  chicagoDateKey,
  chicagoWallToUtc,
  weekdayInChicago,
} from "@/lib/chicago-time";
import { sportEmoji, type CatalogItem } from "@/lib/sports-catalog";
import { useSportsCatalog } from "@/hooks/use-sports-catalog";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MAX_VISIBLE = 3;
const MOBILE_LIST_COUNT = 8;
const LANE_HEIGHT_PX = 42;
const LANE_GAP_PX = 4;
const DAY_HEADER_PX = 24;

export type CalendarMonthRange = {
  year: number;
  month: number;
  /** First visible grid day (leading pad), Chicago YYYY-MM-DD */
  from: string;
  /** Last visible grid day (trailing pad), Chicago YYYY-MM-DD */
  to: string;
};

type CalendarCell = {
  key: string;
  day: number;
  dateKey: string;
  outsideMonth: boolean;
};

type EventSpan = {
  event: SportEvent;
  start: Date;
  end: Date;
  startKey: string;
  endKey: string;
};

type WeekSegment = EventSpan & {
  startCol: number;
  endCol: number;
  lane: number;
  isEventStart: boolean;
  isEventEnd: boolean;
};

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function chicagoYearMonth(date: Date) {
  const [year, month] = chicagoDateKey(date).split("-").map(Number);
  return { year, month };
}

/** Inclusive Chicago YMD bounds for the month grid (includes leading/trailing days). */
export function calendarGridRange(year: number, month: number): CalendarMonthRange {
  const dim = daysInMonth(year, month);
  const first = chicagoWallToUtc(`${year}-${pad(month)}-01T12:00:00`);
  const lead = weekdayInChicago(first);
  const total = Math.ceil((lead + dim) / 7) * 7;

  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const prevDim = daysInMonth(prevYear, prevMonth);
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;

  const firstDay = 1 - lead;
  let from: string;
  if (firstDay < 1) {
    from = `${prevYear}-${pad(prevMonth)}-${pad(prevDim + firstDay)}`;
  } else {
    from = `${year}-${pad(month)}-${pad(firstDay)}`;
  }

  const lastDay = firstDay + total - 1;
  let to: string;
  if (lastDay > dim) {
    to = `${nextYear}-${pad(nextMonth)}-${pad(lastDay - dim)}`;
  } else {
    to = `${year}-${pad(month)}-${pad(lastDay)}`;
  }

  return { year, month, from, to };
}

function chipClass(event: SportEvent) {
  if (event.status === "COMPLETED") {
    // Brand navy — distinct from live teal/coral upcoming chips
    return "bg-gradient-to-br from-[#122540] via-[#1a3556] to-[#2a4a72] shadow-[#1a3556]/35 ring-1 ring-inset ring-[#ffd700]/35";
  }
  if (event.status === "DRAFT") {
    const featured = event.category === "FEATURED_EVENTS";
    const base = featured
      ? "bg-gradient-to-br from-[#8a2e22] via-[#e85d4c] to-[#f08070] shadow-[#e85d4c]/30"
      : "bg-gradient-to-br from-[#0d5c58] via-[#1ea7a0] to-[#5ec9c4] shadow-[#1ea7a0]/30";
    return `${base} border-dashed opacity-80`;
  }
  const featured = event.category === "FEATURED_EVENTS";
  return featured
    ? "bg-gradient-to-br from-[#8a2e22] via-[#e85d4c] to-[#f08070] shadow-[#e85d4c]/30"
    : "bg-gradient-to-br from-[#0d5c58] via-[#1ea7a0] to-[#5ec9c4] shadow-[#1ea7a0]/30";
}

function eventStart(event: SportEvent): Date {
  return new Date(event.startTime as unknown as string);
}

function eventEnd(event: SportEvent): Date {
  const end = new Date(event.endTime as unknown as string);
  if (!Number.isNaN(end.getTime())) return end;
  return eventStart(event);
}

function chicagoHourMinute(date: Date): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { hour: get("hour"), minute: get("minute") };
}

/** Inclusive last Chicago calendar day. Midnight end belongs to the previous day. */
function inclusiveEndKey(end: Date): string {
  const key = chicagoDateKey(end);
  const { hour, minute } = chicagoHourMinute(end);
  if (hour === 0 && minute === 0) return addChicagoDateKeyDays(key, -1);
  return key;
}

function eventSpan(event: SportEvent): EventSpan | null {
  const start = eventStart(event);
  if (Number.isNaN(start.getTime())) return null;
  const end = eventEnd(event);
  const startKey = chicagoDateKey(start);
  let endKey = inclusiveEndKey(Number.isNaN(end.getTime()) ? start : end);
  if (endKey < startKey) endKey = startKey;
  return { event, start, end: Number.isNaN(end.getTime()) ? start : end, startKey, endKey };
}

function isMultiDaySpan(span: EventSpan): boolean {
  if (span.event.category === "WEEKLY_SPORTS") return false;
  return span.startKey !== span.endKey;
}

function spanOverlapsDay(span: EventSpan, dateKey: string): boolean {
  return span.startKey <= dateKey && span.endKey >= dateKey;
}

function spanOverlapsMonth(span: EventSpan, year: number, month: number): boolean {
  const prefix = `${year}-${pad(month)}-`;
  const monthStart = `${prefix}01`;
  const monthEnd = `${prefix}${pad(daysInMonth(year, month))}`;
  return span.startKey <= monthEnd && span.endKey >= monthStart;
}

function formatChipTime(start: Date) {
  return start.toLocaleTimeString("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatChipDate(start: Date) {
  return start.toLocaleDateString("en-US", {
    timeZone: "America/Chicago",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function formatMobileWhen(span: EventSpan) {
  if (!isMultiDaySpan(span)) {
    return `${formatChipDate(span.start)} · ${formatChipTime(span.start)}`;
  }
  return `${formatChipDate(span.start)} · ${formatChipTime(span.start)} – ${formatChipDate(span.end)} · ${formatChipTime(span.end)}`;
}

function chipSportEmoji(
  event: SportEvent,
  sportsBySlug: Map<string, CatalogItem>
): string | null {
  if (event.category !== "WEEKLY_SPORTS") return null;
  const sportId = typeof event.sportId === "string" ? event.sportId : "";
  if (!sportId) return null;
  const catalog = sportsBySlug.get(sportId);
  return sportEmoji({ slug: sportId, emoji: catalog?.emoji });
}

function CalendarEventChip({
  event,
  href,
  sportsBySlug,
  timeLabel,
  compact,
  className,
}: {
  event: SportEvent;
  href: string;
  sportsBySlug: Map<string, CatalogItem>;
  timeLabel: string;
  compact?: boolean;
  className?: string;
}) {
  const emoji = chipSportEmoji(event, sportsBySlug);
  return (
    <Link
      href={href}
      className={`flex items-stretch gap-1 rounded-md border border-white/20 font-semibold text-white shadow-sm transition hover:-translate-y-px hover:shadow-md ${chipClass(event)} ${className ?? ""}`}
    >
      <span className={`min-w-0 flex-1 ${compact ? "px-1.5 py-1 text-[11px] leading-tight" : "pl-3 pr-1 py-2.5 text-sm leading-snug"}`}>
        <span
          className={`block font-extrabold tracking-wide opacity-95 ${compact ? "text-[10px]" : "text-xs"}`}
        >
          {timeLabel}
        </span>
        <span className={`mt-0.5 block ${compact ? "line-clamp-2" : ""}`}>{event.title}</span>
      </span>
      {emoji ? (
        <span
          className={`flex shrink-0 items-center justify-center self-stretch ${
            compact ? "pr-1 pl-0.5 text-xl leading-none" : "pr-2.5 pl-0.5 text-3xl leading-none"
          }`}
          aria-hidden
        >
          {emoji}
        </span>
      ) : null}
    </Link>
  );
}

function weekSegmentsFor(week: CalendarCell[], spans: EventSpan[]): WeekSegment[] {
  const weekStart = week[0]?.dateKey ?? "";
  const weekEnd = week[6]?.dateKey ?? "";
  const overlapping = spans
    .filter((span) => isMultiDaySpan(span) && span.startKey <= weekEnd && span.endKey >= weekStart)
    .sort((a, b) => a.start.getTime() - b.start.getTime() || a.event.title.localeCompare(b.event.title));

  const laneEnds: string[] = [];
  const segments: WeekSegment[] = [];

  for (const span of overlapping) {
    const startCol = Math.max(
      0,
      week.findIndex((cell) => cell.dateKey >= span.startKey)
    );
    let endCol = 6;
    for (let i = 6; i >= 0; i -= 1) {
      if (week[i].dateKey <= span.endKey) {
        endCol = i;
        break;
      }
    }
    if (startCol > endCol) continue;

    let lane = laneEnds.findIndex((occupiedUntil) => occupiedUntil < week[startCol].dateKey);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(week[endCol].dateKey);
    } else {
      laneEnds[lane] = week[endCol].dateKey;
    }

    const startCellKey = week[startCol].dateKey;
    const endCellKey = week[endCol].dateKey;
    segments.push({
      ...span,
      startCol,
      endCol,
      lane,
      isEventStart: startCellKey === span.startKey,
      isEventEnd: endCellKey === span.endKey,
    });
  }

  return segments;
}

export function EventsMonthCalendar({
  events,
  hrefForEvent,
  onMonthRangeChange,
  loading,
  showDraftLegend,
}: {
  events: SportEvent[];
  hrefForEvent: (event: SportEvent) => string;
  /** Called on mount and whenever the visible month changes (padded grid from/to). */
  onMonthRangeChange?: (range: CalendarMonthRange) => void;
  loading?: boolean;
  showDraftLegend?: boolean;
}) {
  const { sports } = useSportsCatalog();
  const sportsBySlug = useMemo(() => {
    const map = new Map<string, CatalogItem>();
    for (const sport of sports) map.set(sport.slug, sport);
    return map;
  }, [sports]);

  const todayKey = chicagoDateKey(new Date());
  const initial = chicagoYearMonth(new Date());
  const [year, setYear] = useState(initial.year);
  const [month, setMonth] = useState(initial.month);

  const onMonthRangeChangeRef = useRef(onMonthRangeChange);
  onMonthRangeChangeRef.current = onMonthRangeChange;
  useEffect(() => {
    onMonthRangeChangeRef.current?.(calendarGridRange(year, month));
  }, [year, month]);

  const spans = useMemo(() => {
    const list: EventSpan[] = [];
    for (const event of events) {
      const span = eventSpan(event);
      if (span) list.push(span);
    }
    list.sort((a, b) => a.start.getTime() - b.start.getTime());
    return list;
  }, [events]);

  const byDay = useMemo(() => {
    const map = new Map<string, SportEvent[]>();
    for (const span of spans) {
      if (isMultiDaySpan(span)) continue;
      const list = map.get(span.startKey) ?? [];
      list.push(span.event);
      map.set(span.startKey, list);
    }
    return map;
  }, [spans]);

  const viewingCurrentMonth =
    year === initial.year && month === initial.month;

  const mobileList = useMemo(() => {
    const byStart = (a: EventSpan, b: EventSpan) => a.start.getTime() - b.start.getTime();

    if (viewingCurrentMonth) {
      const published = spans.filter((span) => span.event.status === "PUBLISHED");
      const todayEvents = published
        .filter((span) => spanOverlapsDay(span, todayKey))
        .sort(byStart);
      const seen = new Set(todayEvents.map((span) => span.event.id));
      const next = published
        .filter((span) => {
          if (seen.has(span.event.id)) return false;
          return span.startKey > todayKey;
        })
        .sort(byStart)
        .slice(0, MOBILE_LIST_COUNT);
      return [...todayEvents, ...next];
    }

    return spans.filter((span) => spanOverlapsMonth(span, year, month)).sort(byStart);
  }, [spans, viewingCurrentMonth, todayKey, year, month]);

  const cells = useMemo(() => {
    const dim = daysInMonth(year, month);
    const first = chicagoWallToUtc(`${year}-${pad(month)}-01T12:00:00`);
    const lead = weekdayInChicago(first);
    const total = Math.ceil((lead + dim) / 7) * 7;

    const prevMonth = month === 1 ? 12 : month - 1;
    const prevYear = month === 1 ? year - 1 : year;
    const prevDim = daysInMonth(prevYear, prevMonth);
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;

    return Array.from({ length: total }, (_, i) => {
      const day = i - lead + 1;
      if (day < 1) {
        const prevDay = prevDim + day;
        const dateKey = `${prevYear}-${pad(prevMonth)}-${pad(prevDay)}`;
        return { key: dateKey, day: prevDay, dateKey, outsideMonth: true };
      }
      if (day > dim) {
        const nextDay = day - dim;
        const dateKey = `${nextYear}-${pad(nextMonth)}-${pad(nextDay)}`;
        return { key: dateKey, day: nextDay, dateKey, outsideMonth: true };
      }
      const dateKey = `${year}-${pad(month)}-${pad(day)}`;
      return { key: dateKey, day, dateKey, outsideMonth: false };
    });
  }, [year, month]);

  const weeks = useMemo(() => {
    const rows: CalendarCell[][] = [];
    for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
    return rows;
  }, [cells]);

  const monthLabel = chicagoWallToUtc(`${year}-${pad(month)}-01T12:00:00`).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    month: "long",
    year: "numeric",
  });

  const shiftMonth = (delta: number) => {
    const next = new Date(Date.UTC(year, month - 1 + delta, 1));
    setYear(next.getUTCFullYear());
    setMonth(next.getUTCMonth() + 1);
  };

  function Legend({ showToday }: { showToday?: boolean }) {
    return (
      <div className="flex flex-wrap gap-x-6 gap-y-2 border-t bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
        <span className="flex items-center gap-2">
          <span className="h-3.5 w-3.5 rounded bg-gradient-to-br from-[#0d5c58] to-[#1ea7a0]" />
          Weekly sports
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3.5 w-3.5 rounded bg-gradient-to-br from-[#8a2e22] to-[#e85d4c]" />
          Featured events
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3.5 w-3.5 rounded bg-gradient-to-br from-[#122540] to-[#1a3556] ring-1 ring-inset ring-[#ffd700]/40" />
          Completed
        </span>
        {showDraftLegend ? (
          <span className="flex items-center gap-2">
            <span className="h-3.5 w-3.5 rounded border border-dashed border-[#1a3556] bg-[#1ea7a0]/40 dark:border-white/70" />
            Draft
          </span>
        ) : null}
        {showToday ? (
          <span className="flex items-center gap-2">
            <span className="h-3.5 w-3.5 rounded ring-2 ring-[#ffd700] ring-inset" />
            Today
          </span>
        ) : null}
      </div>
    );
  }

  const mobileTitle = viewingCurrentMonth ? "Upcoming" : monthLabel;
  const mobileSubtitle = viewingCurrentMonth
    ? `Today + next events · America/Chicago`
    : `Events in ${monthLabel} · America/Chicago`;

  return (
    <div className="relative overflow-hidden rounded-2xl border border-[#ffd700]/35 bg-card shadow-lg shadow-[#1a3556]/10 ring-1 ring-inset ring-[#ffd700]/50">
      {loading ? (
        <div className="pointer-events-none absolute inset-0 z-10 bg-background/40 backdrop-blur-[1px]">
          <div className="flex h-full items-center justify-center text-sm font-medium text-muted-foreground">
            Loading…
          </div>
        </div>
      ) : null}

      {/* Mobile: list + month nav */}
      <div className="md:hidden">
        <div className="flex items-center justify-between gap-2 bg-gradient-to-br from-[#122540] via-[#1a3556] to-[#1f4a78] px-3 py-4 text-white">
          <Button
            variant="outline"
            size="icon"
            className="shrink-0 border-[#ffd700]/45 bg-white/10 text-white hover:bg-[#ffd700]/20 hover:text-white"
            onClick={() => shiftMonth(-1)}
            aria-label="Previous month"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 text-center">
            <h2 className="text-xl font-bold tracking-tight">{mobileTitle}</h2>
            <p className="mt-0.5 text-xs text-white/75">{mobileSubtitle}</p>
          </div>
          <Button
            variant="outline"
            size="icon"
            className="shrink-0 border-[#ffd700]/45 bg-white/10 text-white hover:bg-[#ffd700]/20 hover:text-white"
            onClick={() => shiftMonth(1)}
            aria-label="Next month"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        {mobileList.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">
            {viewingCurrentMonth ? "No upcoming events." : "No events this month."}
          </p>
        ) : (
          <div className="flex flex-col gap-2 p-3">
            {mobileList.map((span) => (
              <CalendarEventChip
                key={span.event.id}
                event={span.event}
                href={hrefForEvent(span.event)}
                sportsBySlug={sportsBySlug}
                timeLabel={formatMobileWhen(span)}
                className="rounded-lg"
              />
            ))}
          </div>
        )}
        <Legend />
      </div>

      {/* Desktop / tablet: month grid */}
      <div className="hidden md:block">
        <div className="flex items-center justify-between gap-3 bg-gradient-to-br from-[#122540] via-[#1a3556] to-[#1f4a78] px-4 py-4 text-white">
          <Button
            variant="outline"
            size="icon"
            className="shrink-0 border-[#ffd700]/45 bg-white/10 text-white hover:bg-[#ffd700]/20 hover:text-white"
            onClick={() => shiftMonth(-1)}
            aria-label="Previous month"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 text-center">
            <h2 className="text-xl font-bold tracking-tight">{monthLabel}</h2>
            <p className="mt-0.5 text-xs text-white/75">America/Chicago</p>
          </div>
          <Button
            variant="outline"
            size="icon"
            className="shrink-0 border-[#ffd700]/45 bg-white/10 text-white hover:bg-[#ffd700]/20 hover:text-white"
            onClick={() => shiftMonth(1)}
            aria-label="Next month"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        <div className="grid grid-cols-7 gap-px bg-[#ffd700]/25">
          {WEEKDAYS.map((d) => (
            <div
              key={d}
              className="bg-[#ffd700]/15 px-1 py-2 text-center text-[0.68rem] font-extrabold uppercase tracking-widest text-[#1a3556] dark:text-white/90"
            >
              {d}
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-px bg-[#ffd700]/20">
          {weeks.map((week) => {
            const segments = weekSegmentsFor(week, spans);
            const laneCount = segments.reduce((max, segment) => Math.max(max, segment.lane + 1), 0);
            const laneBlockPx = laneCount > 0 ? laneCount * LANE_HEIGHT_PX + (laneCount - 1) * LANE_GAP_PX : 0;

            return (
              <div key={week[0]?.dateKey ?? "week"} className="relative grid grid-cols-7 gap-px">
                {week.map((cell) => {
                  const singles = byDay.get(cell.dateKey) ?? [];
                  const covering = segments.filter(
                    (segment) =>
                      week[segment.startCol].dateKey <= cell.dateKey &&
                      week[segment.endCol].dateKey >= cell.dateKey
                  );
                  const isToday = cell.dateKey === todayKey;
                  const itemsCount = covering.length + singles.length;
                  const hasFeatured =
                    covering.some(
                      (segment) =>
                        segment.event.category === "FEATURED_EVENTS" &&
                        segment.event.status === "PUBLISHED"
                    ) ||
                    singles.some(
                      (e) => e.category === "FEATURED_EVENTS" && e.status === "PUBLISHED"
                    );
                  const slotsLeft = Math.max(0, MAX_VISIBLE - covering.length);
                  const visible = singles.slice(0, slotsLeft);
                  const hiddenCount = itemsCount - covering.length - visible.length;

                  return (
                    <div
                      key={cell.key}
                      className={[
                        "min-h-[8.25rem] p-1.5 sm:p-2",
                        cell.outsideMonth ? "bg-muted/50" : "bg-background",
                        isToday ? "bg-[#ffd700]/15 ring-2 ring-inset ring-[#ffd700]" : "",
                        itemsCount > 0 && !isToday && !cell.outsideMonth ? "bg-[#1ea7a0]/[0.06]" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <div className="mb-1 flex h-5 items-center justify-between text-xs font-bold text-muted-foreground">
                        <span
                          className={
                            isToday
                              ? "text-[#1a3556] dark:text-[#ffd700]"
                              : cell.outsideMonth
                                ? "text-muted-foreground/60"
                                : ""
                          }
                        >
                          {cell.day}
                        </span>
                        {itemsCount > 0 ? (
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${hasFeatured ? "bg-[#e85d4c]" : "bg-[#1ea7a0]"}`}
                            aria-hidden
                          />
                        ) : null}
                      </div>
                      {laneBlockPx > 0 ? <div style={{ height: laneBlockPx }} aria-hidden /> : null}
                      <div className="flex flex-col gap-1">
                        {visible.map((event) => {
                          const start = eventStart(event);
                          return (
                            <CalendarEventChip
                              key={event.id}
                              event={event}
                              href={hrefForEvent(event)}
                              sportsBySlug={sportsBySlug}
                              timeLabel={formatChipTime(start)}
                              compact
                              className={cell.outsideMonth ? "opacity-80" : ""}
                            />
                          );
                        })}
                        {hiddenCount > 0 ? (
                          <span className="px-1 text-[10px] font-bold text-[#1a3556] dark:text-[#ffd700]">
                            +{hiddenCount} more
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}

                {segments.map((segment) => {
                  const colSpan = segment.endCol - segment.startCol + 1;
                  const left = `calc(${(segment.startCol / 7) * 100}% + 4px)`;
                  const width = `calc(${(colSpan / 7) * 100}% - 8px)`;
                  const top = DAY_HEADER_PX + 8 + segment.lane * (LANE_HEIGHT_PX + LANE_GAP_PX);
                  const startLabel = segment.isEventStart
                    ? formatChipTime(segment.start)
                    : "continues";
                  const endLabel = segment.isEventEnd ? `until ${formatChipTime(segment.end)}` : "";

                  return (
                    <Link
                      key={`${segment.event.id}-${week[0].dateKey}`}
                      href={hrefForEvent(segment.event)}
                      className={`absolute z-[1] flex items-center overflow-hidden border border-white/20 px-1.5 py-1 font-semibold text-white shadow-sm transition hover:-translate-y-px hover:shadow-md ${segment.isEventStart ? "rounded-l-md" : "rounded-l-none"} ${segment.isEventEnd ? "rounded-r-md" : "rounded-r-none"} ${chipClass(segment.event)}`}
                      style={{ left, width, top, height: LANE_HEIGHT_PX }}
                      title={segment.event.title}
                    >
                      <span className="min-w-0 flex-1 leading-tight">
                        <span className="flex items-baseline justify-between gap-1 text-[10px] font-extrabold tracking-wide opacity-95">
                          <span className="truncate">{startLabel}</span>
                          {endLabel ? <span className="shrink-0">{endLabel}</span> : null}
                        </span>
                        <span className="mt-0.5 block truncate text-[11px]">{segment.event.title}</span>
                      </span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </div>

        <Legend showToday />
      </div>
    </div>
  );
}
