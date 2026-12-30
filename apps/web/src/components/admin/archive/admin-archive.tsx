"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { Download, ExternalLink } from "lucide-react";
import { ARCHIVE_CSV_SECTIONS, REMOVED_PLAYER_NAME, type ArchiveSummary, type TournamentArchive } from "@bsc/shared/archive";
import { ArchiveViewer, type ArchiveTab } from "@/components/archive/archive-viewer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PRIMARY_BUTTON, WARNING_BOX, errorText, useArchiveApi } from "./use-archive-api";

type LogEntry = { id: string; action: string; kind?: string; at: string; by: { uid: string; email: string | null } };
type Data = {
  summary: ArchiveSummary;
  results: TournamentArchive;
  checksum: string;
  backupBytes: number;
  cleanup: { status: string; error?: string };
  pendingPurge: boolean;
  log: LogEntry[];
};

const TAB_FOR_PATH: Record<string, ArchiveTab> = {
  teams: "teams", divisions: "standings", standings: "standings", schedule: "matches", playoffs: "bracket", stats: "leaderboard",
};
const LOG_LABELS: Record<string, string> = { published: "Published", unpublished: "Made private", removed: "Removed a person" };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function AdminArchive({ tournamentId }: { tournamentId: string }) {
  const { api, request, ready, isSuperAdmin } = useArchiveApi(tournamentId);
  const segment = usePathname().split("/").pop() ?? "";
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState("");
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api<Data>());
    } catch (e) {
      setError(errorText(e));
    }
  }, [api]);
  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  const people = useMemo(() => {
    if (!data) return [];
    const r = data.results;
    const team = new Map(r.teams.map((t) => [t.id, t.name]));
    const seen = new Set(r.players.map((p) => p.id));
    const label = (name: string, teamId: string | null) => (teamId && team.get(teamId) ? `${name} (${team.get(teamId)})` : name);
    return [
      ...r.players.filter((p) => !p.removed).map((p) => ({ key: `player:${p.id}`, label: label(p.name, p.teamId) })),
      ...r.leaderboard.rows.filter((p) => !seen.has(p.playerId) && p.name !== REMOVED_PLAYER_NAME).map((p) => ({ key: `player:${p.playerId}`, label: label(p.name, p.teamId) })),
      ...r.fantasy.filter((f) => !f.removed).map((f) => ({ key: `fantasy:${f.id}`, label: `${f.ownerName} (fantasy: ${f.teamName})` })),
    ].sort((a, b) => a.label.localeCompare(b.label));
  }, [data]);

  const run = async (fn: () => Promise<unknown>, reload = true) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
    if (reload) await load();
    setBusy(false);
  };

  const download = (query: string) =>
    run(async () => {
      const res = await request(`/download?${query}`);
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "archive";
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }, false);

  const errorBox = error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null;
  if (!data) return errorBox ?? <p className="text-sm text-muted-foreground">Loading archive…</p>;
  const { summary, results } = data;
  const chosen = people.find((p) => p.key === target);

  return (
    <div className="min-w-0 space-y-8">
      <ArchiveViewer
        key={segment}
        archive={results}
        initialTab={TAB_FOR_PATH[segment] ?? "overview"}
        badge={<Badge variant="outline">{summary.isPublic ? "Archived · Public" : "Archived · Admins only"}</Badge>}
      />

      <Card>
        <CardHeader>
          <CardTitle>Archive</CardTitle>
          <CardDescription>
            Sealed {new Date(summary.sealedAt).toLocaleDateString("en-US", { dateStyle: "long" })}. Checksum verified ({data.checksum.slice(0, 12)}).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {errorBox}
          {data.cleanup.status !== "done" || data.pendingPurge ? (
            <div className={`${WARNING_BOX} flex flex-wrap items-center justify-between gap-2`}>
              <span>{data.cleanup.status !== "done" ? "Cleanup of the original player records hasn't finished." : "An older copy of this archive still needs to be deleted."}</span>
              {isSuperAdmin ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api("", { action: "cleanup" }))}>Retry cleanup</Button> : null}
            </div>
          ) : null}

          <section className="space-y-2">
            <h2 className="text-sm font-semibold">Downloads</h2>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void download("format=json")}><Download />JSON</Button>
              {ARCHIVE_CSV_SECTIONS.filter((s) => s !== "fantasy" || results.fantasy.length).map((s) => (
                <Button key={s} size="sm" variant="outline" disabled={busy} onClick={() => void download(`format=csv&section=${s}`)}><Download />{cap(s)} CSV</Button>
              ))}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void download("format=backup")}>
                <Download />Full backup ({Math.max(1, Math.round(data.backupBytes / 1024))} KB)
              </Button>
            </div>
          </section>

          {isSuperAdmin ? (
            <>
              <section className="space-y-2">
                <h2 className="text-sm font-semibold">Public access</h2>
                <label className="flex items-start gap-3 text-sm">
                  <Checkbox className="mt-0.5" checked={summary.isPublic} disabled={busy} onCheckedChange={(v) => void run(() => api("", { action: "visibility", isPublic: v === true }))} />
                  <span>
                    Show these results publicly
                    <span className="block text-xs text-muted-foreground">Lists them on the Results page. Fantasy results, extra profile fields, and players without a team stay private.</span>
                  </span>
                </label>
                {summary.isPublic ? (
                  <a className="inline-flex items-center gap-1 text-sm underline" href={`/tournament/${tournamentId}`} target="_blank" rel="noreferrer">Open public page<ExternalLink className="h-3.5 w-3.5" /></a>
                ) : null}
              </section>

              <section className="space-y-2">
                <h2 className="text-sm font-semibold">Privacy removal</h2>
                <p className="text-xs text-muted-foreground">Replaces a person&apos;s name with &ldquo;{REMOVED_PLAYER_NAME}&rdquo; and clears their profile details. Scores and ranks stay the same.</p>
                <div className="flex flex-wrap gap-2">
                  <select aria-label="Person to remove" className="h-9 w-full max-w-sm rounded-md border bg-background px-2 text-sm text-foreground" value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="">Choose a person</option>
                    {people.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                  </select>
                  <Button variant="outline" disabled={!chosen || busy} onClick={() => setConfirming(true)}>Remove…</Button>
                </div>
              </section>

              {data.log.length ? (
                <section className="space-y-2">
                  <h2 className="text-sm font-semibold">Activity</h2>
                  <ul className="space-y-1 text-sm text-muted-foreground">
                    {data.log.map((l) => <li key={l.id}>{LOG_LABELS[l.action] ?? l.action} by {l.by.email ?? l.by.uid} on {new Date(l.at).toLocaleString("en-US")}</li>)}
                  </ul>
                </section>
              ) : null}
            </>
          ) : null}
        </CardContent>
      </Card>

      <Dialog open={confirming} onOpenChange={(o) => !busy && setConfirming(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {chosen?.label}?</DialogTitle>
            <DialogDescription>Their name and profile details are removed from this archive and its backup. This can&apos;t be undone. Cloud storage may hold the replaced backup in its recovery bin for a short time.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
            <Button className={PRIMARY_BUTTON} disabled={busy} onClick={() => {
              const i = target.indexOf(":");
              void run(() => api("", { action: "remove", kind: target.slice(0, i), id: target.slice(i + 1) })).then(() => { setConfirming(false); setTarget(""); });
            }}>{busy ? "Removing…" : "Remove permanently"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
