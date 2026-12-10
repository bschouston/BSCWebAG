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
import { weeklyDetailsEditLocked, weeklyOccurrenceFinished } from "@/lib/weekly-rsvp";

export default function AdminEventsCalendarPage() {
  const { user } = useAuth();
  const [events, setEvents] = useState<SportEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const cacheRef = useRef(new Map<string, SportEvent[]>());
  const requestIdRef = useRef(0);

  const loadRange = useCallback(
    async (range: CalendarMonthRange) => {
      if (!user) return;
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
        const token = await user.getIdToken();
        const res = await fetch(
          `/api/events?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`,
          {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          }
        );
        const data = await res.json();
        const next = (data.events || []) as SportEvent[];
        cacheRef.current.set(key, next);
        if (requestId === requestIdRef.current) {
          setEvents(next);
        }
      } catch (error) {
        console.error(error);
        if (requestId === requestIdRef.current) {
          setEvents([]);
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [user]
  );

  return (
    <div className="container p-8">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Events calendar</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Click an occurrence to manage that week. Edit details is locked once RSVP opens, or after it is completed or cancelled.
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/admin/events">
            <Button variant="outline">Table view</Button>
          </Link>
          <Link href="/admin/events/new">
            <Button>Create Event</Button>
          </Link>
        </div>
      </div>
      {!user ? (
        <div className="py-16 text-center text-muted-foreground">Loading calendar…</div>
      ) : (
        <EventsMonthCalendar
          events={events}
          loading={loading}
          showDraftLegend
          onMonthRangeChange={loadRange}
          hrefForEvent={(event) =>
            weeklyOccurrenceFinished(event) || weeklyDetailsEditLocked(event)
              ? `/admin/events/${event.id}/manage`
              : `/admin/events/${event.id}`
          }
        />
      )}
    </div>
  );
}
