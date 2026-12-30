"use client";

import { useEffect, useState } from "react";
import { Card, CardContent } from "@bsc/ui";
import { useAuth } from "@/lib/auth-context";

type Entry = {
  id: string;
  title: string;
  sport: string;
  dates: string;
  teams: { id: string; rank: number; teamName: string; ownerName: string; points: number }[];
};

export function FantasyHistory({ embedded = false }: { embedded?: boolean }) {
  const { user } = useAuth();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!user) return;
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/history", { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (live) setEntries(data.history ?? []);
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [user]);

  if (embedded && !entries?.length) return null;
  if (failed) return <p className="text-muted-foreground">Past results couldn&apos;t be loaded. Refresh to try again.</p>;
  if (!entries) return <p className="text-muted-foreground">Loading past results…</p>;
  if (!entries.length) {
    return <Card><CardContent className="py-10 text-center text-muted-foreground">No past results yet.</CardContent></Card>;
  }
  return (
    <section className={embedded ? "mt-10 space-y-3" : "space-y-3"}>
      {embedded ? <h2 className="text-xl font-bold text-foreground">Past results</h2> : null}
      {entries.map((e, i) => (
        <Card key={e.id}>
          <CardContent className="py-4">
            <details open={i === 0}>
              <summary className="cursor-pointer text-foreground">
                <span className="text-lg font-bold">{e.title}</span>
                <span className="block text-sm text-muted-foreground">
                  {[e.sport, e.dates, e.teams[0] ? `Winner: ${e.teams[0].teamName}` : ""].filter(Boolean).join(" · ")}
                </span>
              </summary>
              <ol className="mt-3 divide-y divide-border">
                {e.teams.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 py-2 text-sm">
                    <span className="w-6 tabular-nums text-muted-foreground">{t.rank}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold text-foreground">{t.teamName}</span>
                      <span className="block truncate text-muted-foreground">{t.ownerName}</span>
                    </span>
                    <span className="font-bold tabular-nums text-foreground">{t.points}</span>
                  </li>
                ))}
              </ol>
            </details>
          </CardContent>
        </Card>
      ))}
    </section>
  );
}
