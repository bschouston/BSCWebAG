"use client";

import { useEffect } from "react";

function scrollToSection(id: string) {
  const el = document.getElementById(id);
  if (!el) return false;
  // Instant scroll is more reliable than smooth when later sections (teams, images)
  // still loading and changing document height.
  el.scrollIntoView({ behavior: "auto", block: "start" });
  return true;
}

function stripHash() {
  const { pathname, search } = window.location;
  window.history.replaceState(null, "", `${pathname}${search}`);
}

/**
 * Honor `#teams` / `#alerts` always; honor `#rsvp` only when `allowRsvpScroll` is true.
 * When `#rsvp` is present but scroll is not allowed (already RSVP'd), strip the hash.
 *
 * Re-applies scroll for a short window so late layout (teams fetch, images) does not
 * leave the viewport stuck between sections.
 */
export function useSectionHashScroll(opts: {
  ready: boolean;
  allowRsvpScroll: boolean;
}) {
  const { ready, allowRsvpScroll } = opts;

  useEffect(() => {
    if (!ready || typeof window === "undefined") return;

    const hash = window.location.hash.replace(/^#/, "");
    if (hash !== "rsvp" && hash !== "teams" && hash !== "alerts") return;

    if (hash === "rsvp" && !allowRsvpScroll) {
      stripHash();
      return;
    }

    let cancelled = false;
    let found = false;
    let attempts = 0;
    const maxFindAttempts = 40;
    const settleMs = 2000;
    const timers: number[] = [];

    const schedule = (fn: () => void, ms: number) => {
      timers.push(window.setTimeout(fn, ms));
    };

    const align = () => {
      if (cancelled) return;
      scrollToSection(hash);
    };

    const tryScroll = () => {
      if (cancelled) return;
      if (scrollToSection(hash)) {
        found = true;
        // Re-align while async content (teams, images) may still expand the page.
        for (const ms of [100, 300, 600, 1000, 1500, settleMs]) {
          schedule(align, ms);
        }
        return;
      }
      attempts += 1;
      if (attempts < maxFindAttempts) {
        schedule(tryScroll, 50);
      }
    };

    // Defer past first paint so scroll-mt / sticky chrome are applied.
    schedule(tryScroll, 0);
    requestAnimationFrame(() => {
      if (!cancelled && !found) tryScroll();
    });

    return () => {
      cancelled = true;
      for (const id of timers) window.clearTimeout(id);
    };
  }, [ready, allowRsvpScroll]);
}

export function needsWeeklyRsvpAutoScroll(myRsvp: {
  status: string;
  tokensHeld?: number | null;
  pendingTokenIncreaseTo?: number | null;
} | null): boolean {
  if (!myRsvp) return true;
  const pending = Number(myRsvp.pendingTokenIncreaseTo) || 0;
  const held = Number(myRsvp.tokensHeld) || 0;
  if (pending > held) return true;
  if (myRsvp.status === "CONFIRMED" || myRsvp.status === "WAITLISTED") return false;
  return true;
}
