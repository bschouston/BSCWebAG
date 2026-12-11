"use client";

import Link from "next/link";
import { Bell } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { loginHref } from "@/lib/auth/return-url";
import { useSportRsvpOpenNotify } from "@/hooks/use-sport-rsvp-open-notify";

/**
 * Opt in/out of “email when RSVP opens” for a sport (same flag as My Profile → Sports).
 */
export function SportRsvpOpenNotifyToggle({
  sportId,
  sportLabel,
  returnPath,
}: {
  sportId: string;
  sportLabel?: string | null;
  returnPath: string;
}) {
  const { user, authLoading, enabled, loading, saving, error, setNotifyRsvpOpen } =
    useSportRsvpOpenNotify(sportId);

  const label = sportLabel?.trim() || sportId.replace(/_/g, " ");

  if (authLoading || loading) {
    return (
      <p className="text-base text-muted-foreground">Loading notification preference…</p>
    );
  }

  if (!user) {
    return (
      <p className="text-base text-[#1a3556] dark:text-foreground">
        <Link
          href={loginHref(returnPath)}
          className="font-semibold text-[#8a6d00] underline underline-offset-2 dark:text-[#ffd700]"
        >
          Sign in
        </Link>{" "}
        to get an email when RSVP opens for future {label} events.
      </p>
    );
  }

  return (
    <div className="space-y-1">
      <label className="flex items-start gap-3 cursor-pointer">
        <Checkbox
          checked={enabled}
          disabled={saving}
          onCheckedChange={(v) => void setNotifyRsvpOpen(v === true)}
          className={cn(
            "mt-1 size-5 border-2 shadow-none",
            "border-[#1a3556] bg-white text-[#1a3556]",
            "data-[state=checked]:border-[#1a3556] data-[state=checked]:bg-[#1a3556] data-[state=checked]:text-white",
            "dark:border-[#ffd700] dark:bg-transparent dark:text-[#ffd700]",
            "dark:data-[state=checked]:border-[#ffd700] dark:data-[state=checked]:bg-[#ffd700] dark:data-[state=checked]:text-[#122540]"
          )}
        />
        <span className="text-base font-medium text-[#1a3556] dark:text-foreground">
          Email me when RSVP opens for future <strong>{label}</strong> events
          <span className="mt-1 block text-sm font-normal text-muted-foreground">
            Manage anytime in{" "}
            <Link
              href="/member/profile#sports"
              className="font-medium text-[#8a6d00] underline underline-offset-2 dark:text-[#ffd700]"
            >
              My Profile → Sports
            </Link>
            .
          </span>
        </span>
      </label>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

/** Nav control: status-colored bell that only scrolls to #alerts (does not toggle). */
export function SportRsvpOpenNotifyNavIcon({ sportId }: { sportId: string }) {
  const { user, authLoading, enabled, loading } = useSportRsvpOpenNotify(sportId);

  const on = Boolean(user) && enabled;
  const title = !user
    ? "Alert preferences — sign in to enable"
    : on
      ? "Alerts on — jump to alert settings"
      : "Alerts off — jump to alert settings";

  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      asChild
      className={cn(
        "h-[2.125rem] w-[2.125rem] shrink-0 rounded-full disabled:bg-muted disabled:text-foreground disabled:opacity-100",
        on
          ? "border-[#8a6d00]/50 bg-[#ffd700]/20 text-[#8a6d00] hover:bg-[#ffd700]/30 hover:text-[#6b5500] dark:border-[#ffd700]/50 dark:bg-[#ffd700]/15 dark:text-[#ffd700] dark:hover:bg-[#ffd700]/25"
          : "border-muted-foreground/30 text-muted-foreground hover:bg-muted hover:text-foreground"
      )}
    >
      <a
        href="#alerts"
        aria-label={title}
        title={title}
        data-loading={authLoading || loading ? "1" : undefined}
      >
        <Bell className={cn("h-4 w-4", on && "fill-current")} />
      </a>
    </Button>
  );
}
