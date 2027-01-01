"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import {
  isSettingsFormDirty,
  normalizeTrackerConfig,
  stableSettingsSnapshot,
  statHasSignMismatch,
  statKeyFromLabel,
  statSignMismatchMessage,
  statSignMismatchMessages,
  type SetRules,
  type StatCategory,
  type TrackerColors,
  type TrackerConfig,
} from "@bsc/shared";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  UnsavedChangesDialog,
  cn,
  useUnsavedChangesGuard,
} from "@bsc/ui";
import { TrackerShell } from "@/components/tracker-shell";
import { profileCanManageTrackerSports, useAuth } from "@/lib/auth-context";

type StatRow = {
  key?: string;
  label: string;
  shortLabel: string;
  category: StatCategory;
  points: number;
  showInTracker: boolean;
  showInLeaderboard: boolean;
  countInFantasy: boolean;
  enabled: boolean;
};

type StatImpact = {
  playCount: number;
  tournamentCount: number;
  matchCount: number;
  playerCount: number;
  label: string;
};

const CATEGORY_LABELS: Record<"positive" | "positive_points" | "negative", string> = {
  positive: "Positive",
  positive_points: "Positive points",
  negative: "Negative",
};

const CATEGORY_ORDER = ["positive", "positive_points", "negative"] as const;

export default function SportSettingsPage({
  params,
}: {
  params: Promise<{ sport: string }>;
}) {
  const { sport } = use(params);
  const { user, profile, loading } = useAuth();

  const canManage = profileCanManageTrackerSports(profile);

  const [sportDef, setSportDef] = useState<{ name: string } | null>(null);
  const [registryChecked, setRegistryChecked] = useState(false);

  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [stats, setStats] = useState<StatRow[]>([]);
  const [colors, setColors] = useState<TrackerColors | null>(null);
  const [gridColumns, setGridColumns] = useState<2 | 3>(3);
  const [playerLayout, setPlayerLayout] = useState<"grid" | "rows">("grid");
  const [setRules, setSetRules] = useState<SetRules | null>(null);

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteTargetIndex, setDeleteTargetIndex] = useState<number | null>(null);
  const [deleteImpact, setDeleteImpact] = useState<StatImpact | null>(null);
  const [deleteImpactLoading, setDeleteImpactLoading] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);

  const api = useCallback(
    async (path: string, init?: { method?: string; body?: unknown }) => {
      const token = await user?.getIdToken();
      const res = await fetch(path, {
        method: init?.method ?? "GET",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Request failed");
      return data;
    },
    [user]
  );

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/sport-trackers", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        const match = (data.trackers ?? []).find(
          (t: { sport: string; name: string }) => t.sport === sport
        );
        setSportDef(match ? { name: match.name } : null);
      } catch {
        if (!cancelled) setSportDef(null);
      } finally {
        if (!cancelled) setRegistryChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, sport]);

  const applyConfig = (config: TrackerConfig) => {
    const { config: normalized } = normalizeTrackerConfig(config);
    const nextStats = [...normalized.stats]
      .filter((s) => s.key !== "opponent_error")
      .sort((a, b) => a.order - b.order)
      .map((s) => ({
        key: s.key,
        label: s.label,
        shortLabel: s.shortLabel,
        category:
          s.category === "positive_scoring"
            ? "positive_points"
            : s.category === "negative_scoring"
              ? "negative"
              : (s.category as "positive" | "positive_points" | "negative"),
        points: s.points,
        showInTracker: s.showInTracker !== false,
        showInLeaderboard: (s.showInLeaderboard ?? s.showInTracker) !== false,
        countInFantasy: (s.countInFantasy ?? s.showInTracker) !== false,
        enabled: s.enabled,
      }));
    const nextColors = {
      ...normalized.colors,
      positive_points:
        normalized.colors.positive_points || normalized.colors.positive_scoring || "#22c55e",
    };
    const nextGridColumns = config.layout.playerGridColumns;
    const nextPlayerLayout = config.layout.playerLayout ?? "grid";
    const nextSetRules = config.setRules ?? null;
    setStats(nextStats);
    setColors(nextColors);
    setGridColumns(nextGridColumns);
    setPlayerLayout(nextPlayerLayout);
    setSetRules(nextSetRules);
    setSavedSnapshot(
      stableSettingsSnapshot({
        stats: nextStats,
        colors: nextColors,
        gridColumns: nextGridColumns,
        playerLayout: nextPlayerLayout,
        setRules: nextSetRules,
      })
    );
  };

  useEffect(() => {
    if (loading) return;
    if (!user) {
      window.location.assign("/login");
      return;
    }
    if (!canManage || !sportDef) return;
    const run = async () => {
      setBusy(true);
      try {
        const data = await api(`/api/tracker-config/${sport}`);
        applyConfig(data.config as TrackerConfig);
      } catch (e: any) {
        setError(e?.message ?? "Failed to load settings");
      } finally {
        setBusy(false);
      }
    };
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user, canManage, sport, sportDef]);

  const updateStat = (index: number, patch: Partial<StatRow>) => {
    setStats((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  };

  const moveStat = (index: number, dir: -1 | 1) => {
    setStats((prev) => {
      const next = [...prev];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const addStat = () => {
    setStats((prev) => [
      ...prev,
      {
        label: "",
        shortLabel: "",
        category: "positive",
        points: 1,
        showInTracker: true,
        showInLeaderboard: true,
        countInFantasy: true,
        enabled: true,
      },
    ]);
  };

  const removeStat = async (index: number) => {
    const stat = stats[index];
    if (!stat.key) {
      setStats((prev) => prev.filter((_, i) => i !== index));
      return;
    }

    setDeleteTargetIndex(index);
    setDeleteImpact(null);
    setDeleteDialogOpen(true);
    setDeleteImpactLoading(true);
    setError(null);

    try {
      const data = (await api(
        `/api/tracker-config/${sport}/stats/${encodeURIComponent(stat.key)}/impact`
      )) as StatImpact;

      if (data.playCount === 0) {
        setDeleteDialogOpen(false);
        setDeleteTargetIndex(null);
        updateStat(index, { enabled: false });
        setNotice(`"${stat.label}" disabled. Save settings to apply.`);
        return;
      }

      setDeleteImpact(data);
    } catch (e: unknown) {
      setDeleteDialogOpen(false);
      setDeleteTargetIndex(null);
      setError(e instanceof Error ? e.message : "Failed to check stat usage");
    } finally {
      setDeleteImpactLoading(false);
    }
  };

  const validationError = useMemo(() => {
    for (const s of stats) {
      if (!s.label.trim()) return "Every stat needs a label";
      if (!s.shortLabel.trim()) return "Every stat needs a short label";
      if (!Number.isFinite(s.points)) return "Fantasy Pts must be a number";
    }
    if (!stats.some((s) => s.enabled)) return "At least one stat must be enabled";
    if (!stats.some((s) => s.enabled && s.showInTracker)) {
      return "At least one stat must be shown in the tracker";
    }
    return null;
  }, [stats]);

  const signMismatchMessages = useMemo(() => statSignMismatchMessages(stats), [stats]);
  const currentSnapshot = useMemo(
    () =>
      stableSettingsSnapshot({
        stats,
        colors,
        gridColumns,
        playerLayout,
        setRules,
      }),
    [stats, colors, gridColumns, playerLayout, setRules]
  );
  const dirty = !busy && canManage && isSettingsFormDirty(savedSnapshot, currentSnapshot);
  const { leaveDialogOpen, stayOnPage, leavePage } = useUnsavedChangesGuard(dirty);

  const save = async () => {
    if (validationError || !colors || !setRules) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      // When re-adding a stat with the same label as a disabled one, drop the
      // disabled row so the server reuses the immutable key/aggregateField.
      const toSave = stats.filter((s, i, arr) => {
        if (!s.enabled && s.key) {
          const slug = statKeyFromLabel(s.label);
          const readded = arr.some(
            (o, j) =>
              j !== i &&
              o.enabled &&
              !o.key &&
              statKeyFromLabel(o.label) === slug
          );
          if (readded) return false;
        }
        return true;
      });

      const data = await api(`/api/tracker-config/${sport}`, {
        method: "PUT",
        body: {
          stats: toSave.map((s) => ({
            key: s.key,
            label: s.label.trim(),
            shortLabel: s.shortLabel.trim(),
            category: s.category,
            points: s.points,
            showInTracker: s.showInTracker,
            showInLeaderboard: s.showInLeaderboard,
            countInFantasy: s.countInFantasy,
            enabled: s.enabled,
          })),
          colors,
          layout: { playerGridColumns: gridColumns, playerLayout },
          setRules,
        },
      });
      applyConfig(data.config as TrackerConfig);
      setNotice(
        statSignMismatchMessages(toSave).length > 0
          ? "Settings saved. Some stats have a category and Fantasy point sign mismatch."
          : "Settings saved"
      );
    } catch (e: any) {
      setError(e?.message ?? "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  if (loading || !user) return null;

  if (!registryChecked) {
    return (
      <TrackerShell>
        <main className="max-w-3xl mx-auto p-6 text-muted-foreground">Loading…</main>
      </TrackerShell>
    );
  }

  if (!sportDef) {
    return (
      <TrackerShell>
        <main className="max-w-3xl mx-auto p-6">
          <h1 className="text-2xl font-extrabold tracking-tight">Unknown sport</h1>
          <p className="text-muted-foreground mt-2">
            Create this tracker from <Link href="/settings" className="underline">All trackers</Link>{" "}
            first.
          </p>
        </main>
      </TrackerShell>
    );
  }

  if (!canManage) {
    return (
      <TrackerShell>
        <main className="max-w-3xl mx-auto p-6">
          <h1 className="text-2xl font-extrabold tracking-tight">Access denied</h1>
          <p className="text-muted-foreground mt-2">
            Only tracker admins can manage Sports settings.{" "}
            <Link href="/" className="underline">
              Back to tournaments
            </Link>
          </p>
        </main>
      </TrackerShell>
    );
  }

  return (
    <TrackerShell>
      <main className="max-w-4xl mx-auto p-4 md:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight">
              {sportDef.name} tracker settings
            </h1>
            <p className="text-muted-foreground mt-1">
              Stats, colors, layout and set rules are the template for future{" "}
              {sportDef.name.toLowerCase()} tournaments. Existing tournaments keep their own copy.
            </p>
          </div>
          <Button
            onClick={() => void save()}
            disabled={saving || busy || !!validationError}
            className="h-11 font-bold disabled:opacity-100"
          >
            {saving ? "Saving…" : "Save settings"}
          </Button>
        </div>

        {(error || validationError) && (
          <p className="text-sm font-semibold text-red-200" role="alert">
            {error ?? validationError}
          </p>
        )}
        {notice && <p className="text-sm text-green-500">{notice}</p>}
        {signMismatchMessages.length > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-[#1a3556] dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
            <p className="font-semibold">Category and Fantasy points disagree</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {signMismatchMessages.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}

        {busy ? (
          <div className="text-muted-foreground">Loading settings…</div>
        ) : (
          <>
            {/* Stats manager */}
            <Card>
              <CardHeader>
                <CardTitle>Stats</CardTitle>
                <CardDescription>
                  Each stat has a permanent <span className="font-mono text-xs">stat_key</span>{" "}
                  attached to every recorded play. Category controls button color. Tablet,
                  leaderboard, and Fantasy switches are separate, and new tournaments copy them.
                  A stat that has recorded plays can&apos;t be deleted from the template.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {stats.map((s, i) => (
                  <div
                    key={s.key ?? `new-${i}`}
                    className={cn(
                      "rounded-xl border p-3 space-y-3",
                      !s.enabled && "border-dashed bg-muted/40"
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {colors && (
                        <span
                          className="h-3 w-3 rounded-full shrink-0"
                          style={{ backgroundColor: colors[s.category] }}
                        />
                      )}
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {s.key ?? "(key auto-generated on save)"}
                      </span>
                      {!s.enabled ? (
                        <span className="text-xs font-semibold text-amber-100">Disabled</span>
                      ) : null}
                      <div className="ml-auto flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-11 w-11 disabled:opacity-100"
                          onClick={() => moveStat(i, -1)}
                          disabled={i === 0}
                          aria-label={`Move ${s.label.trim() || "stat"} up`}
                        >
                          <ArrowUp className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-11 w-11 disabled:opacity-100"
                          onClick={() => moveStat(i, 1)}
                          disabled={i === stats.length - 1}
                          aria-label={`Move ${s.label.trim() || "stat"} down`}
                        >
                          <ArrowDown className="h-4 w-4" />
                        </Button>
                        {s.enabled ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-11 w-11 disabled:opacity-100"
                            onClick={() => void removeStat(i)}
                            aria-label={`Delete ${s.label.trim() || "stat"}`}
                          >
                            <Trash2 className="h-4 w-4 text-red-200" />
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            className="h-11 disabled:opacity-100"
                            onClick={() => updateStat(i, { enabled: true })}
                          >
                            Re-enable
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div className="space-y-1">
                        <Label htmlFor={`stat-${s.key ?? `new-${i}`}-label`} className="text-xs">
                          Label
                        </Label>
                        <Input
                          id={`stat-${s.key ?? `new-${i}`}-label`}
                          value={s.label}
                          onChange={(e) => updateStat(i, { label: e.target.value })}
                          placeholder="e.g. Kill"
                          className="h-11"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`stat-${s.key ?? `new-${i}`}-short`} className="text-xs">
                          Button label
                        </Label>
                        <Input
                          id={`stat-${s.key ?? `new-${i}`}-short`}
                          value={s.shortLabel}
                          onChange={(e) => updateStat(i, { shortLabel: e.target.value })}
                          placeholder="e.g. Kill"
                          maxLength={12}
                          className="h-11"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`stat-${s.key ?? `new-${i}`}-category`} className="text-xs">
                          Category
                        </Label>
                        <Select
                          value={s.category}
                          onValueChange={(v) => updateStat(i, { category: v as StatCategory })}
                        >
                          <SelectTrigger
                            id={`stat-${s.key ?? `new-${i}`}-category`}
                            className="h-11 w-full data-[size=default]:h-11"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CATEGORY_ORDER.map((c) => (
                              <SelectItem key={c} value={c}>
                                {CATEGORY_LABELS[c]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`stat-${s.key ?? `new-${i}`}-points`} className="text-xs">
                          Fantasy Pts
                        </Label>
                        <Input
                          id={`stat-${s.key ?? `new-${i}`}-points`}
                          type="number"
                          step="0.5"
                          value={Number.isFinite(s.points) ? s.points : ""}
                          onChange={(e) => updateStat(i, { points: Number(e.target.value) })}
                          className="h-11"
                        />
                        {statHasSignMismatch(s) && (
                          <p className="text-xs text-[#8a6d00] dark:text-[#ffd700]">
                            {statSignMismatchMessage(s)}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-4">
                      <label className="flex items-center gap-2 text-sm cursor-pointer w-fit">
                        <Checkbox
                          checked={s.showInTracker}
                          onCheckedChange={(v) =>
                            updateStat(i, { showInTracker: v === true })
                          }
                        />
                        Show on tablet
                      </label>
                      <label className="flex items-center gap-2 text-sm cursor-pointer w-fit">
                        <Checkbox
                          checked={s.showInLeaderboard}
                          onCheckedChange={(v) =>
                            updateStat(i, { showInLeaderboard: v === true })
                          }
                        />
                        Show on leaderboard
                      </label>
                      <label className="flex items-center gap-2 text-sm cursor-pointer w-fit">
                        <Checkbox
                          checked={s.countInFantasy}
                          onCheckedChange={(v) =>
                            updateStat(i, { countInFantasy: v === true })
                          }
                        />
                        Count in Fantasy
                      </label>
                    </div>
                  </div>
                ))}

                <Button variant="outline" onClick={addStat} className="h-11 w-full">
                  <Plus className="h-4 w-4 mr-1.5" /> Add stat
                </Button>
              </CardContent>
            </Card>

            {/* Colors */}
            {colors && (
              <Card>
                <CardHeader>
                  <CardTitle>Category colors</CardTitle>
                  <CardDescription>Stat button colors on the capture page.</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {CATEGORY_ORDER.map((c) => (
                    <div key={c} className="space-y-1.5">
                      <Label htmlFor={`color-${c}`} className="text-xs">
                        {CATEGORY_LABELS[c]}
                      </Label>
                      <div className="flex items-center gap-2">
                        <input
                          id={`color-${c}`}
                          type="color"
                          value={colors[c]}
                          onChange={(e) => setColors({ ...colors, [c]: e.target.value })}
                          className="h-11 w-14 rounded border bg-background cursor-pointer"
                        />
                        <span className="font-mono text-xs text-muted-foreground">{colors[c]}</span>
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            )}

            {/* Layout */}
            <Card>
              <CardHeader>
                <CardTitle>Capture layout</CardTitle>
                <CardDescription>How the 6 players are arranged on the capture page.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex flex-wrap gap-3">
                  {([2, 3] as const).map((cols) => (
                    <button
                      key={cols}
                      onClick={() => {
                        setPlayerLayout("grid");
                        setGridColumns(cols);
                      }}
                      className={cn(
                        "min-h-11 rounded-xl border px-5 py-3 text-sm font-semibold transition-colors",
                        playerLayout === "grid" && gridColumns === cols
                          ? "border-primary bg-primary/10 text-primary"
                          : "hover:bg-muted/60"
                      )}
                    >
                      {cols} × {Math.ceil(6 / cols)} grid
                      <span className="block text-xs font-normal text-muted-foreground mt-0.5">
                        {cols} columns
                      </span>
                    </button>
                  ))}
                  <button
                    onClick={() => setPlayerLayout("rows")}
                    className={cn(
                      "min-h-11 rounded-xl border px-5 py-3 text-sm font-semibold transition-colors",
                      playerLayout === "rows"
                        ? "border-primary bg-primary/10 text-primary"
                        : "hover:bg-muted/60"
                    )}
                  >
                    Rows
                    <span className="block text-xs font-normal text-muted-foreground mt-0.5">
                      One player per line, all stats across
                    </span>
                  </button>
                </div>
              </CardContent>
            </Card>

            {/* Set rules */}
            {setRules && (
              <Card>
                <CardHeader>
                  <CardTitle>Set rules</CardTitle>
                  <CardDescription>
                    Drives the set flow (best of {setRules.totalSets}) and the automatic
                    &ldquo;End set?&rdquo; prompt.
                  </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <RuleInput label="Total sets" value={setRules.totalSets} onChange={(v) => setSetRules({ ...setRules, totalSets: v })} />
                  <RuleInput label="Sets to win" value={setRules.setsToWin} onChange={(v) => setSetRules({ ...setRules, setsToWin: v })} />
                  <RuleInput label="Points per set" value={setRules.pointsToWinSet} onChange={(v) => setSetRules({ ...setRules, pointsToWinSet: v })} />
                  <RuleInput label="Deciding set points" value={setRules.pointsToWinDecidingSet} onChange={(v) => setSetRules({ ...setRules, pointsToWinDecidingSet: v })} />
                  <RuleInput label="Win by" value={setRules.winBy} onChange={(v) => setSetRules({ ...setRules, winBy: v })} />
                  <CapInput label="Point cap" value={setRules.pointCap} onChange={(v) => setSetRules({ ...setRules, pointCap: v })} />
                  <CapInput label="Deciding point cap" value={setRules.decidingPointCap} onChange={(v) => setSetRules({ ...setRules, decidingPointCap: v })} />
                </CardContent>
              </Card>
            )}
          </>
        )}

        <UnsavedChangesDialog open={leaveDialogOpen} onStay={stayOnPage} onLeave={leavePage} />

        <Dialog
          open={deleteDialogOpen}
          onOpenChange={(open) => {
            if (!open) {
              setDeleteDialogOpen(false);
              setDeleteTargetIndex(null);
              setDeleteImpact(null);
            }
          }}
        >
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>
                {deleteImpact
                  ? `Can't delete “${deleteImpact.label ?? stats[deleteTargetIndex ?? 0]?.label}”`
                  : `Delete “${stats[deleteTargetIndex ?? 0]?.label}”?`}
              </DialogTitle>
              <DialogDescription asChild>
                <div className="space-y-3 text-sm text-muted-foreground">
                  {deleteImpactLoading ? (
                    <p>Checking how much data has been recorded for this stat…</p>
                  ) : deleteImpact ? (
                    <>
                      <p>
                        This stat has been recorded{" "}
                        <strong className="text-foreground">{deleteImpact.playCount}</strong>{" "}
                        {deleteImpact.playCount === 1 ? "time" : "times"} across{" "}
                        <strong className="text-foreground">{deleteImpact.tournamentCount}</strong>{" "}
                        {deleteImpact.tournamentCount === 1 ? "tournament" : "tournaments"} (
                        {deleteImpact.matchCount}{" "}
                        {deleteImpact.matchCount === 1 ? "match" : "matches"},{" "}
                        {deleteImpact.playerCount}{" "}
                        {deleteImpact.playerCount === 1 ? "player" : "players"}).
                      </p>
                      <p>
                        Deleting a stat that has recorded plays is turned off to protect past
                        results.
                      </p>
                    </>
                  ) : null}
                </div>
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </TrackerShell>
  );
}

function RuleInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={`rule-${label.replace(/\s+/g, "-").toLowerCase()}`} className="text-xs">
        {label}
      </Label>
      <Input
        id={`rule-${label.replace(/\s+/g, "-").toLowerCase()}`}
        type="number"
        min={1}
        value={value}
        onChange={(e) => onChange(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
        className="h-11"
      />
    </div>
  );
}

function CapInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | null | undefined;
  onChange: (v: number | null) => void;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={`rule-${label.replace(/\s+/g, "-").toLowerCase()}`} className="text-xs">
        {label}
      </Label>
      <Input
        id={`rule-${label.replace(/\s+/g, "-").toLowerCase()}`}
        type="number"
        min={1}
        placeholder="None"
        value={value ?? ""}
        onChange={(e) => {
          const raw = e.target.value.trim();
          onChange(raw ? Math.max(1, Math.floor(Number(raw) || 1)) : null);
        }}
        className="h-11"
      />
    </div>
  );
}
