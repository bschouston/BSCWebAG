"use client";

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth-context";
import { SportEvent } from "@/types";
import {
  EventsMonthCalendar,
  type CalendarMonthRange,
} from "@/components/events-month-calendar";
import { Button } from "@/components/ui/button";
import { CalendarSyncCard } from "@/components/calendar-sync-card";
import { eventPagePath } from "@/lib/calendar-urls";
import { loginHref } from "@/lib/auth/return-url";

export default function PublicEventsCalendarPage() {
  const { user } = useAuth();
  const [events, setEvents] = useState<SportEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const cacheRef = useRef(new Map<string, SportEvent[]>());
  const requestIdRef = useRef(0);

  const loadRange = useCallback(async (range: CalendarMonthRange) => {
    const key = `${range.from}_${range.to}`;
    const cached = cacheRef.current.get(key);
    if (cached) {
      setEvents(cached);
      setLoading(false);
      return;
    }

    const requestId = ++requestIdRef.current;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/events?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`
      );
      const data = await res.json();
      const next = (data.events || []) as SportEvent[];
      cacheRef.current.set(key, next);
      if (requestId === requestIdRef.current) {
        setEvents(next);
      }
    } catch (error) {
      console.error("Failed to fetch events", error);
      if (requestId === requestIdRef.current) {
        setEvents([]);
      }
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  return (
    <div className="container mx-auto px-4 py-16">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-4xl font-bold">Events calendar</h1>
          <p className="mt-2 text-muted-foreground">Weekly sports and featured events (America/Chicago).</p>
        </div>
        <Link href="/events">
          <Button variant="outline">List view</Button>
        </Link>
      </div>
      <EventsMonthCalendar
        events={events}
        loading={loading}
        onMonthRangeChange={loadRange}
        hrefForEvent={(event) => {
          if (event.category === "WEEKLY_SPORTS") {
            const path = eventPagePath(event);
            if (user) return path;
            return loginHref(path);
          }
          if (event.slug) return `/events/${event.slug}`;
          if (user) return `/member/events/${event.id}`;
          return "/login";
        }}
      />
      <div className="mt-10">
        <CalendarSyncCard showPersonal={false} />
      </div>
    </div>
  );
}
