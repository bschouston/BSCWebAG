"use client";

import { useCallback, useEffect, useState } from "react";
import type { RecoveryEntry } from "@bsc/shared";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export function RecentlyRemovedMatches({
  tournamentId,
  refreshKey,
  onRestored,
}: {
  tournamentId: string;
  refreshKey: unknown;
  onRestored: () => void | Promise<void>;
}) {
  const { user } = useAuth();
  const [entries, setEntries] = useState<RecoveryEntry[]>([]);
  const [pending, setPending] = useState<RecoveryEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ id: string | null; message: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const request = useCallback(
    async (body?: object) => {
      const token = await user?.getIdToken();
      const res = await fetch(`/api/tournaments/${tournamentId}/match-recovery`, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Something went wrong. Try again.");
      return data;
    },
    [user, tournamentId]
  );

  const load = useCallback(async () => {
    try {
      setEntries((await request()).entries ?? []);
    } catch {
      setError({ id: null, message: "Couldn't load recently removed matches." });
    }
  }, [request]);

  useEffect(() => {
    if (user) void load();
  }, [user, load, refreshKey]);

  const restore = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await request({ entryId: pending.id });
      setDone(`Restored: ${pending.summary}. Stats have been recalculated.`);
      await load();
      await onRestored();
    } catch (err) {
      setError({ id: pending.id, message: err instanceof Error ? err.message : "Failed to restore" });
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  if (!entries.length && !done && !error) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Recently removed</CardTitle>
        <CardDescription>
          Copies of reset and deleted matches are kept until this tournament is sealed. Restoring one recalculates stats.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {done ? <p role="status" className="text-sm text-foreground">{done}</p> : null}
        {error && !error.id ? <p role="alert" className="text-sm text-destructive">{error.message}</p> : null}
        <ul className="space-y-2">
          {entries.map((e) => (
            <li key={e.id} className="rounded-md border px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground break-words">{e.summary}</p>
                  <p className="text-xs text-muted-foreground">
                    {e.removedBy} · {new Date(e.removedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} ·{" "}
                    {e.playCount} {e.playCount === 1 ? "play" : "plays"}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="disabled:bg-muted disabled:text-foreground disabled:opacity-100"
                  disabled={busy}
                  onClick={() => setPending(e)}
                >
                  Restore
                </Button>
              </div>
              {e.matches.length > 1 ? (
                <details className="mt-1 text-sm text-muted-foreground">
                  <summary className="cursor-pointer">Show matches</summary>
                  <ul className="mt-1 list-disc pl-5">
                    {e.matches.map((m, i) => <li key={i}>{m}</li>)}
                  </ul>
                </details>
              ) : null}
              {error?.id === e.id ? <p role="alert" className="mt-2 text-sm text-destructive">{error.message}</p> : null}
            </li>
          ))}
        </ul>
      </CardContent>

      <Dialog open={!!pending} onOpenChange={(open) => !open && !busy && setPending(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore this?</DialogTitle>
            <DialogDescription>
              This undoes “{pending?.summary}”.{" "}
              {pending?.kind === "playoffs" ? "The whole bracket and its champion come back. " : ""}
              Scores, plays, and stats are put back.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPending(null)}>Cancel</Button>
            <Button
              className="bg-[#1a3556] text-white dark:bg-[#ffd700] dark:text-[#122540] disabled:bg-muted disabled:text-foreground disabled:opacity-100"
              disabled={busy}
              onClick={() => void restore()}
            >
              {busy ? "Restoring…" : "Restore"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
