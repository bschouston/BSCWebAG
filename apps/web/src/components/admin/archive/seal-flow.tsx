"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ArchiveOptions, ArchiveReview } from "@/lib/archive/build";
import type { SealStatus } from "@/lib/archive/seal";
import { ArchiveViewer } from "@/components/archive/archive-viewer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PRIMARY_BUTTON, WARNING_BOX, errorText, useArchiveApi } from "./use-archive-api";

export function SealFlow({ tournamentId }: { tournamentId: string }) {
  const { api, ready, isSuperAdmin, profileLoaded } = useArchiveApi(tournamentId);
  const router = useRouter();
  const [status, setStatus] = useState<SealStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [confirm, setConfirm] = useState("");

  const load = useCallback(async () => {
    try {
      setStatus(await api<SealStatus>("/seal"));
    } catch (e) {
      setError(errorText(e));
    }
  }, [api]);

  useEffect(() => {
    if (ready && isSuperAdmin) void load();
  }, [ready, isSuperAdmin, load]);

  const act = async (action: string, extra: object = {}) => {
    setWorking(action);
    setError(null);
    try {
      await api("/seal", { action, ...extra });
      setConfirm("");
      window.dispatchEvent(new CustomEvent("bsc:tournaments-changed"));
      if (action === "seal") {
        // A full load makes the layout switch to the archive viewer.
        window.location.replace(`/admin/tournaments/${tournamentId}/players`);
        return;
      }
      router.refresh();
    } catch (e) {
      setError(errorText(e));
    }
    await load();
    setWorking(null);
  };

  if (profileLoaded && !isSuperAdmin) return <p className="text-sm">Only super admins can seal a tournament.</p>;
  const errorBox = error ? <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200">{error}</p> : null;
  if (!status) return errorBox ?? <p className="text-sm text-muted-foreground">Checking matches and play history…</p>;

  if (status.state === "unavailable") return <p className="text-sm">{status.message}</p>;
  if (status.state === "sealed") {
    return (
      <p className="text-sm">
        This tournament is sealed.{" "}
        <a className="underline" href={`/admin/tournaments/${tournamentId}/players`}>View the archive</a>
      </p>
    );
  }
  if (status.state === "review") {
    return (
      <div className="max-w-3xl space-y-4">
        {errorBox}
        <Review review={status.review} working={!!working} onFreeze={(options) => void act("freeze", { options })} />
      </div>
    );
  }

  const title = status.preview?.title ?? "";
  const disabled = !!working || status.busy;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Review the preview and seal</CardTitle>
          <CardDescription>
            Sealing saves these results permanently. They can&apos;t be edited or unsealed afterward, and they stay visible to admins only until you publish them.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {errorBox}
          {status.busy ? <p className={WARNING_BOX}>Another archiving step is running. <button className="underline" onClick={() => void load()}>Refresh</button></p> : null}
          {status.lastError && !error ? <p className={WARNING_BOX}>The last attempt didn&apos;t finish: {status.lastError}</p> : null}
          {status.preview ? (
            <div className="max-w-md space-y-1.5">
              <Label htmlFor="seal-confirm" className="block leading-5">Type <strong>{title}</strong> to confirm</Label>
              <Input id="seal-confirm" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </div>
          ) : !status.busy ? <p className={WARNING_BOX}>The preview wasn&apos;t finished. Cancel and start again.</p> : null}
          <div className="flex flex-wrap gap-2">
            {status.preview ? (
              <Button className={PRIMARY_BUTTON} disabled={disabled || confirm.trim() !== title} onClick={() => void act("seal", { confirmTitle: confirm, checksum: status.checksum })}>
                {working === "seal" ? "Sealing…" : status.sealAttempted ? "Resume sealing" : "Seal permanently"}
              </Button>
            ) : null}
            <Button variant="outline" disabled={disabled} onClick={() => void act("cancel")}>
              {working === "cancel" ? "Cancelling…" : "Cancel and unfreeze"}
            </Button>
          </div>
        </CardContent>
      </Card>
      {status.preview ? <ArchiveViewer archive={status.preview} badge={<Badge variant="secondary">Preview</Badge>} /> : null}
    </div>
  );
}

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function Review({ review, working, onFreeze }: { review: ArchiveReview; working: boolean; onFreeze: (o: ArchiveOptions) => void }) {
  const [title, setTitle] = useState(review.title);
  const [notes, setNotes] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const ready = !!title.trim();
  const c = review.counts;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Prepare the archive</CardTitle>
        <CardDescription>
          {count(c.teams, "team")}, {count(c.players, "player")}, {count(c.matches, "match", "matches")}, and {count(c.plays, "recorded play")}. Freezing pauses all changes and builds a preview. Nothing is permanent until you seal.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Checks</h2>
          {review.flags.length ? review.flags.map((f) => (
            <div key={f.id} className={WARNING_BOX}>
              {f.details.length ? (
                <details>
                  <summary className="cursor-pointer">{f.message}</summary>
                  <ul className="mt-2 max-h-60 list-disc space-y-1 overflow-y-auto pl-5">{f.details.map((d, i) => <li key={i}>{d}</li>)}</ul>
                </details>
              ) : f.message}
            </div>
          )) : <p className="text-sm text-muted-foreground">No issues found.</p>}
        </section>

        <div className="space-y-1.5">
          <Label htmlFor="archive-title">Title</Label>
          <Input id="archive-title" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="archive-notes">Notes (optional)</Label>
          <Textarea id="archive-notes" rows={3} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything future readers should know, such as the rules used" />
          <p className="text-xs text-muted-foreground">Notes appear on the public page if you publish this archive.</p>
        </div>

        {review.extraFields.length ? (
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">Extra profile fields to keep</legend>
            <p className="text-xs text-muted-foreground">Only admins see these. Contact details, birth dates, and photos are never kept.</p>
            {review.extraFields.map((f) => (
              <label key={f.id} className="flex items-center gap-2 text-sm">
                <Checkbox checked={extra.includes(f.id)} onCheckedChange={(v) => setExtra(v === true ? [...extra, f.id] : extra.filter((x) => x !== f.id))} />
                {f.label}
              </label>
            ))}
          </fieldset>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button className={PRIMARY_BUTTON} disabled={!ready || working} onClick={() => onFreeze({ title, notes, extraFieldIds: extra })}>
            {working ? "Building preview…" : "Freeze and preview"}
          </Button>
          <Button variant="outline" asChild><Link href="/admin/tournaments">Back to tournaments</Link></Button>
        </div>
      </CardContent>
    </Card>
  );
}
