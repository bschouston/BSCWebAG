"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export function RegistrationInviteControls({
  eventId,
  className,
  onEnabledChange,
}: {
  eventId: string;
  className?: string;
  onEnabledChange?: (enabled: boolean) => void;
}) {
  const { user } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteEnabled, setInviteEnabled] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!user || !eventId) return;
    let cancelled = false;
    void (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch(`/api/admin/events/${eventId}/registration-invite`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || cancelled) return;
        const enabled = Boolean(data.enabled);
        setInviteEnabled(enabled);
        setInviteUrl(typeof data.inviteUrl === "string" ? data.inviteUrl : null);
        onEnabledChange?.(enabled);
      } catch {
        // non-critical
      }
    })();
    return () => {
      cancelled = true;
    };
    // Intentionally omit onEnabledChange to avoid re-fetch loops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, eventId]);

  const runInvite = async (body: { enabled?: boolean; rotate?: boolean }) => {
    if (!user) return;
    setBusy(body.rotate ? "rotate" : body.enabled ? "invite-on" : "invite-off");
    setError(null);
    setCopied(false);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/admin/events/${eventId}/registration-invite`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Invite update failed");
      const enabled = Boolean(data.enabled);
      setInviteEnabled(enabled);
      setInviteUrl(typeof data.inviteUrl === "string" ? data.inviteUrl : null);
      onEnabledChange?.(enabled);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invite update failed");
    } finally {
      setBusy(null);
    }
  };

  const copyInvite = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy link");
    }
  };

  return (
    <div className={cn("space-y-3 rounded-lg border p-4", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-medium text-[#1a3556] dark:text-foreground">Player invite link</p>
          <p className="text-sm text-muted-foreground">
            Reusable link for players to register themselves with the normal paid flow, even after
            the public page is closed or waitlist-only. Disable anytime to stop new uses.
          </p>
        </div>
        {inviteEnabled ? (
          <Button
            variant="outline"
            disabled={!!busy}
            onClick={() => void runInvite({ enabled: false })}
          >
            {busy === "invite-off" ? "Disabling…" : "Disable invite"}
          </Button>
        ) : (
          <Button
            className="bg-[#1a3556] text-white dark:bg-[#ffd700] dark:text-[#122540]"
            disabled={!!busy}
            onClick={() => void runInvite({ enabled: true })}
          >
            {busy === "invite-on" ? "Enabling…" : "Enable invite"}
          </Button>
        )}
      </div>
      {inviteEnabled && inviteUrl ? (
        <div className="space-y-2">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              readOnly
              value={inviteUrl}
              className="font-mono text-xs"
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button type="button" variant="outline" onClick={() => void copyInvite()}>
              {copied ? "Copied" : "Copy link"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!!busy}
              onClick={() => void runInvite({ rotate: true })}
            >
              {busy === "rotate" ? "Regenerating…" : "Regenerate"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Regenerating invalidates the previous link immediately.
          </p>
        </div>
      ) : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
