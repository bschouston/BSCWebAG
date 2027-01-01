"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { interpretTournamentListLoad } from "@bsc/shared";
import { Button, Card, CardContent } from "@bsc/ui";
import { TrackerShell } from "@/components/tracker-shell";
import { useAuth } from "@/lib/auth-context";

type TournamentRow = { id: string; name: string; status: string; statTrackerId: string; practice?: boolean };

export default function Home() {
  const { user, profile, loading, signOut } = useAuth();
  const [rows, setRows] = useState<TournamentRow[]>([]);
  const [busy, setBusy] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const isTracker = profile?.role === "TRACKER" || profile?.role === "ADMIN" || profile?.role === "SUPER_ADMIN";

  const loadTournaments = useCallback(async () => {
    if (!user) return;
    setBusy(true);
    setLoadError(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/tournaments", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      const parsed = interpretTournamentListLoad<TournamentRow>(res.ok, data);
      if (!parsed.ok) {
        setRows([]);
        setLoadError(parsed.error);
        return;
      }
      setRows(parsed.tournaments);
    } catch {
      setRows([]);
      setLoadError("Failed to load tournaments");
    } finally {
      setBusy(false);
    }
  }, [user]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      window.location.assign("/login");
      return;
    }
    if (!isTracker) return;
    void loadTournaments();
  }, [loading, user, isTracker, loadTournaments, retryNonce]);

  const active = useMemo(() => rows.filter((r) => r.status === "ACTIVE"), [rows]);

  if (loading) return null;
  if (!user) return null;

  if (!isTracker) {
    return (
      <main className="max-w-xl mx-auto p-6 space-y-4">
        <h1 className="text-2xl font-extrabold tracking-tight">Access denied</h1>
        <p className="text-muted-foreground">
          Your account does not have the <strong className="text-foreground">TRACKER</strong> role.
        </p>
        <div className="flex gap-3">
          <Button variant="outline" className="h-11" asChild>
            <a href={process.env.NEXT_PUBLIC_WEB_URL ?? "http://localhost:3000"}>Go to website</a>
          </Button>
          <Button className="h-11" onClick={() => void signOut()}>Sign out</Button>
        </div>
      </main>
    );
  }

  return (
    <TrackerShell>
      <main className="max-w-3xl mx-auto p-4 md:p-6">
        <div className="mb-6">
          <h1 className="text-3xl font-extrabold tracking-tight">Tracker Console</h1>
          <p className="text-muted-foreground mt-1">Pick an active tournament to track.</p>
        </div>

        {busy ? (
          <div className="text-muted-foreground">Loading tournaments…</div>
        ) : loadError ? (
          <Card>
            <CardContent className="py-8 text-center space-y-4">
              <p className="text-foreground">{loadError}</p>
              <Button
                variant="outline"
                className="h-11 min-h-11 disabled:opacity-100"
                onClick={() => setRetryNonce((n) => n + 1)}
              >
                Retry
              </Button>
            </CardContent>
          </Card>
        ) : active.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-muted-foreground">
              No active tournaments.
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3">
            {active.map((t) => (
              <Link key={t.id} href={`/tournaments/${t.id}`}>
                <Card className="min-h-11 hover:bg-muted/40 transition-colors">
                  <CardContent className="py-4">
                    <div className="font-bold text-lg break-words">{t.name}</div>
                    <div className="text-sm text-muted-foreground mt-0.5 break-words">
                      Tracker: {t.statTrackerId}
                      {t.practice ? " · Practice" : ""}
                    </div>
                  </CardContent>
                </Card>
              </Link>
            ))}
          </div>
        )}
      </main>
    </TrackerShell>
  );
}
