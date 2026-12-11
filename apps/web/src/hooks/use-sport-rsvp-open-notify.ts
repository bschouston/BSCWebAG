"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/lib/auth-context";

type SportEntry = {
  preferred?: boolean;
  skillLevel?: string | null;
  notifyRsvpOpen?: boolean;
};

const EVENT_NAME = "bsc:sport-rsvp-open-notify";

function emitNotifyChange(sportId: string, enabled: boolean) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(EVENT_NAME, { detail: { sportId, enabled } })
  );
}

/** Shared preference for “email when RSVP opens” for a sport. */
export function useSportRsvpOpenNotify(sportId: string) {
  const { user, loading: authLoading } = useAuth();
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user || !sportId) {
      setEnabled(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/member/profile", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Failed to load profile");
      const data = await res.json();
      const entry = data?.playerProfile?.sports?.[sportId] as SportEntry | undefined;
      setEnabled(entry?.notifyRsvpOpen === true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [user, sportId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ sportId: string; enabled: boolean }>).detail;
      if (!detail || detail.sportId !== sportId) return;
      setEnabled(detail.enabled);
    };
    window.addEventListener(EVENT_NAME, onChange);
    return () => window.removeEventListener(EVENT_NAME, onChange);
  }, [sportId]);

  const setNotifyRsvpOpen = async (next: boolean) => {
    if (!user) return;
    setSaving(true);
    setError(null);
    setEnabled(next);
    emitNotifyChange(sportId, next);
    try {
      const token = await user.getIdToken();
      const getRes = await fetch("/api/member/profile", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!getRes.ok) throw new Error("Failed to load profile");
      const data = await getRes.json();
      const pp = data.playerProfile || {};
      const sports: Record<string, SportEntry> = { ...(pp.sports || {}) };
      const prev = sports[sportId] || { preferred: false };
      if (next) {
        sports[sportId] = { ...prev, preferred: Boolean(prev.preferred), notifyRsvpOpen: true };
      } else {
        const { notifyRsvpOpen: _drop, ...rest } = prev;
        if (!rest.preferred && !rest.skillLevel) {
          delete sports[sportId];
        } else {
          sports[sportId] = { ...rest, preferred: Boolean(rest.preferred) };
        }
      }
      const putRes = await fetch("/api/member/profile", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          phone: data.phone ?? pp.phone ?? null,
          playerProfile: {
            ...pp,
            sports,
          },
        }),
      });
      if (!putRes.ok) {
        const body = await putRes.json().catch(() => ({}));
        throw new Error(body.error || "Failed to save");
      }
    } catch (e) {
      setEnabled(!next);
      emitNotifyChange(sportId, !next);
      setError(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  return {
    user,
    authLoading,
    enabled,
    loading,
    saving,
    error,
    setNotifyRsvpOpen,
  };
}
