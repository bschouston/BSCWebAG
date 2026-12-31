"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

import type { EngineSummary } from "@bsc/shared";
import { ScoringHelp } from "@/components/admin/scoring-help";

type TrackerOption = { id: string; name: string; sport: string; engine: EngineSummary | null };
type TournamentOption = { id: string; name: string; status: string; practice?: boolean };

export default function NewTournamentPage() {
  const router = useRouter();
  const { user } = useAuth();

  const [name, setName] = useState("");
  const [status, setStatus] = useState<"DRAFT" | "ACTIVE">("ACTIVE");
  const [statTrackerId, setStatTrackerId] = useState<string>("");
  const [trackerOptions, setTrackerOptions] = useState<TrackerOption[]>([]);
  const [tournamentOptions, setTournamentOptions] = useState<TournamentOption[]>([]);
  const [practice, setPractice] = useState(false);
  const [cloneFrom, setCloneFrom] = useState("");
  const [loadingTrackers, setLoadingTrackers] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoadingTrackers(true);
      try {
        const token = await user.getIdToken();
        const headers = { Authorization: `Bearer ${token}` };
        const [trackerRes, tournamentRes] = await Promise.all([
          fetch("/api/sport-trackers", { headers }),
          fetch("/api/tournaments", { headers }),
        ]);
        const data = await trackerRes.json().catch(() => ({}));
        const tournamentData = await tournamentRes.json().catch(() => ({}));
        if (!trackerRes.ok) throw new Error(data?.error ?? "Failed to load trackers");
        if (cancelled) return;
        const trackers = (data.trackers ?? []) as TrackerOption[];
        setTrackerOptions(trackers);
        if (trackers.length === 1) setStatTrackerId(trackers[0].id);
        setTournamentOptions((tournamentData.tournaments ?? []) as TournamentOption[]);
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? "Failed to load trackers");
      } finally {
        if (!cancelled) setLoadingTrackers(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const token = await user?.getIdToken();
      const res = await fetch("/api/tournaments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name,
          status,
          ...(practice ? { practice: true, ...(cloneFrom ? { cloneFrom } : { statTrackerId }) } : { statTrackerId }),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error ?? "Failed to create tournament");
      }
      const data = await res.json();
      router.push(`/admin/tournaments/${data.id}/players`);
      router.refresh();
    } catch (e: any) {
      setError(e?.message ?? "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  };

  const cloning = practice && !!cloneFrom;
  const canSubmit = !!name.trim() && (cloning || !!statTrackerId);

  return (
    <div className="max-w-xl">
      <Card>
        <CardHeader>
          <CardTitle>Create tournament</CardTitle>
          <CardDescription>
            Choose a tracker registered in the tracker app (one per tournament).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="name">Tournament name</Label>
            <Input id="name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="space-y-1">
            <Label>Status</Label>
            <Select value={status} onValueChange={(v) => setStatus(v as any)}>
              <SelectTrigger>
                <SelectValue placeholder="Select status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="DRAFT">Draft</SelectItem>
                <SelectItem value="ACTIVE">Active</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <label htmlFor="practice" className="flex items-start gap-3 rounded-md border px-3 py-3">
            <Checkbox
              id="practice"
              checked={practice}
              onCheckedChange={(checked) => {
                const next = checked === true;
                setPractice(next);
                if (!next) setCloneFrom("");
              }}
              className="mt-0.5"
            />
            <div className="space-y-1">
              <span className="text-sm font-medium text-foreground">Practice tournament</span>
              <p className="text-xs text-muted-foreground">
                Stays hidden from the public live page, Fantasy, and archives. Simulation is available on practice tournaments.
              </p>
            </div>
          </label>

          {practice ? (
            <div className="space-y-1">
              <Label>Start from</Label>
              <Select
                value={cloneFrom || "__empty__"}
                onValueChange={(value) => setCloneFrom(value === "__empty__" ? "" : value)}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Empty tournament" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__empty__">Empty tournament</SelectItem>
                  {tournamentOptions.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                      {t.practice ? " (practice)" : ""} · {t.status}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Cloning copies teams, divisions, players, and the unplayed schedule. Scores and recorded plays stay behind.
              </p>
            </div>
          ) : null}

          {cloning ? null : (
          <div className="space-y-1">
            <Label>Stat tracker</Label>
            <Select
              value={statTrackerId}
              onValueChange={setStatTrackerId}
              disabled={loadingTrackers || trackerOptions.length === 0}
            >
              <SelectTrigger>
                <SelectValue
                  placeholder={loadingTrackers ? "Loading…" : "Select tracker"}
                />
              </SelectTrigger>
              <SelectContent>
                {trackerOptions.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name} ({t.id})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!loadingTrackers && trackerOptions.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No trackers registered yet. Create one in the tracker app under All
                trackers.
              </p>
            )}
            <ScoringHelp engine={trackerOptions.find((t) => t.id === statTrackerId)?.engine} />
          </div>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}

          <Button
            onClick={submit}
            disabled={submitting || !canSubmit}
            className="w-full"
          >
            {submitting ? "Creating…" : "Create tournament"}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
