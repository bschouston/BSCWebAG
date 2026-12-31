"use client";

import { use, useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import {
  isSettingsFormDirty,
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
import { useUnsavedChangesGuard } from "@bsc/ui";
import { useAuth } from "@/lib/auth-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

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

const CATEGORY_LABELS: Record<"positive" | "positive_points" | "negative", string> = {
  positive: "Positive",
  positive_points: "Positive points",
  negative: "Negative",
};
const CATEGORY_ORDER = ["positive", "positive_points", "negative"] as const;

export default function TournamentSettingsPage({
  params,
}: {
  params: Promise<{ tournamentId: string }>;
}) {
  const { tournamentId } = use(params);
  const { user } = useAuth();

  const [busy, setBusy] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editable, setEditable] = useState(false);
  const [locked, setLocked] = useState(false);
  const [lockReason, setLockReason] = useState<string | null>(null);
  const [overrideArmed, setOverrideArmed] = useState(false);
  const [preview, setPreview] = useState<{
    statChanges: string[];
    setRuleChanges: string[];
    fantasyChanges: { displayName: string; before: number; after: number }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stats, setStats] = useState<StatRow[]>([]);
  const [colors, setColors] = useState<TrackerColors | null>(null);
  const [gridColumns, setGridColumns] = useState<2 | 3>(3);
  const [playerLayout, setPlayerLayout] = useState<"grid" | "rows">("grid");
  const [setRules, setSetRules] = useState<SetRules | null>(null);
  const [poolRules, setPoolRules] = useState<SetRules | null>(null);
  const [playoffRules, setPlayoffRules] = useState<SetRules | null>(null);
  const [hasPasscode, setHasPasscode] = useState(false);
  const [newPasscode, setNewPasscode] = useState("");
  const [savingPasscode, setSavingPasscode] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);

  const applyConfig = (config: TrackerConfig) => {
    const nextStats = [...config.stats]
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
      ...config.colors,
      positive_points:
        config.colors.positive_points || config.colors.positive_scoring || "#22c55e",
    };
    const nextGridColumns = config.layout.playerGridColumns;
    const nextPlayerLayout = config.layout.playerLayout ?? "grid";
    const nextSetRules = config.setRules ?? null;
    const nextPoolRules = config.phaseSetRules?.pool ?? null;
    const nextPlayoffRules = config.phaseSetRules?.playoff ?? null;
    setStats(nextStats);
    setColors(nextColors);
    setGridColumns(nextGridColumns);
    setPlayerLayout(nextPlayerLayout);
    setSetRules(nextSetRules);
    setPoolRules(nextPoolRules);
    setPlayoffRules(nextPlayoffRules);
    setSavedSnapshot(
      stableSettingsSnapshot({
        stats: nextStats,
        colors: nextColors,
        gridColumns: nextGridColumns,
        playerLayout: nextPlayerLayout,
        setRules: nextSetRules,
        poolRules: nextPoolRules,
        playoffRules: nextPlayoffRules,
      })
    );
  };

  const authHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const token = await user?.getIdToken();
    return {
      "content-type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const run = async () => {
      setBusy(true);
      setError(null);
      try {
        const headers = await authHeaders();
        const [res, passcodeRes] = await Promise.all([
          fetch(`/api/tournaments/${tournamentId}/settings`, { headers }),
          fetch(`/api/tournaments/${tournamentId}/passcode`, { headers }),
        ]);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error ?? "Failed to load settings");
        const passcodeData = await passcodeRes.json().catch(() => ({}));
        if (!passcodeRes.ok) throw new Error(passcodeData?.error ?? "Failed to load passcode");
        applyConfig(data.config as TrackerConfig);
        setHasPasscode(passcodeData.hasPasscode === true);
        setEditable(data.editable === true);
        setLocked(data.locked === true);
        setLockReason(typeof data.lockReason === "string" ? data.lockReason : null);
        setOverrideArmed(false);
        setPreview(null);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : "Failed to load settings");
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [user, tournamentId, authHeaders]);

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

  const statsEditable = editable && (!locked || overrideArmed);
  const currentSnapshot = useMemo(
    () =>
      stableSettingsSnapshot({
        stats,
        colors,
        gridColumns,
        playerLayout,
        setRules,
        poolRules,
        playoffRules,
      }),
    [stats, colors, gridColumns, playerLayout, setRules, poolRules, playoffRules]
  );
  const dirty =
    !busy &&
    editable &&
    isSettingsFormDirty(savedSnapshot, currentSnapshot, newPasscode.length > 0);
  const { leaveDialogOpen, stayOnPage, leavePage } = useUnsavedChangesGuard(dirty);
  const payload = () => {
    const toSave = stats.filter((s, i, arr) => {
      if (!s.enabled && s.key) {
        const slug = statKeyFromLabel(s.label);
        return !arr.some(
          (o, j) => j !== i && o.enabled && !o.key && statKeyFromLabel(o.label) === slug
        );
      }
      return true;
    });
    return {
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
      phaseSetRules: { pool: poolRules, playoff: playoffRules },
    };
  };

  const savePasscode = async () => {
    if (!editable || newPasscode.length !== 4) return;
    setSavingPasscode(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/tournaments/${tournamentId}/passcode`, {
        method: "POST",
        headers: await authHeaders(),
        body: JSON.stringify({ newPasscode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to save passcode");
      setHasPasscode(true);
      setNewPasscode("");
      setNotice("Passcode saved for this tournament");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to save passcode");
    } finally {
      setSavingPasscode(false);
    }
  };

  const save = async (override = false) => {
    if (!editable || validationError || !colors || !setRules) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/tournaments/${tournamentId}/settings`, {
        method: "PUT",
        headers: await authHeaders(),
        body: JSON.stringify({ ...payload(), override }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data?.preview) {
        setPreview(data.preview);
        setError(data?.error ?? "Review the lock override before saving.");
        return;
      }
      if (!res.ok) throw new Error(data?.error ?? "Failed to save settings");
      applyConfig(data.config as TrackerConfig);
      setPreview(null);
      setOverrideArmed(false);
      setNotice(
        `${override ? "Settings override saved and logged" : "Settings saved for this tournament"}${
          signMismatchMessages.length > 0
            ? ". Some stats have a category and Fantasy point sign mismatch."
            : ""
        }`
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-extrabold tracking-tight text-[#1a3556] dark:text-white">
            Tournament settings
          </h2>
          <p className="text-muted-foreground mt-1">
            These stats, colors, layout, and set rules belong to this tournament. Changing the
            sport template does not change them. The unlock passcode belongs to this tournament.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {locked && editable && !overrideArmed && (
            <Button variant="outline" onClick={() => setOverrideArmed(true)}>
              Override lock
            </Button>
          )}
          <Button
            onClick={() => void save(false)}
            disabled={!editable || saving || busy || !!validationError}
            className="bg-[#1a3556] font-bold text-white dark:bg-[#ffd700] dark:text-[#122540] disabled:bg-muted disabled:text-foreground disabled:opacity-100"
          >
            {saving ? "Saving…" : overrideArmed ? "Review override" : "Save settings"}
          </Button>
        </div>
      </div>

      {!editable && !busy && (
        <p className="text-sm text-muted-foreground">
          This tournament is archived or frozen, so its settings are read-only.
        </p>
      )}
      {locked && editable && (
        <p className="text-sm text-[#1a3556] dark:text-[#ffd700]">
          {lockReason ?? "Play has started."} Stats and weights are locked. Set rules, colors, and
          layout can still be saved. Matches that have already started keep the set rules they began
          with. An admin override needs a preview and is written to the audit log.
        </p>
      )}
      {preview && (
        <Card>
          <CardHeader>
            <CardTitle>Override preview</CardTitle>
            <CardDescription>
              Confirm these changes before they rewrite this tournament’s locked settings.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-foreground">
            {preview.statChanges.length > 0 && (
              <ul className="list-disc space-y-1 pl-5">
                {preview.statChanges.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            {preview.setRuleChanges.length > 0 && (
              <ul className="list-disc space-y-1 pl-5">
                {preview.setRuleChanges.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            {preview.fantasyChanges.length > 0 && (
              <ul className="list-disc space-y-1 pl-5">
                {preview.fantasyChanges.map((row) => (
                  <li key={row.displayName}>
                    {row.displayName}: Fantasy Pts {row.before} → {row.after}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => void save(true)}
                disabled={saving}
                className="bg-[#1a3556] font-bold text-white dark:bg-[#ffd700] dark:text-[#122540]"
              >
                Confirm override
              </Button>
              <Button variant="outline" onClick={() => setPreview(null)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      {(error || (!busy && validationError)) && (
        <p className="text-sm text-destructive">{error ?? validationError}</p>
      )}
      {notice && <p className="text-sm text-[#1a3556] dark:text-[#ffd700]">{notice}</p>}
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

      <Dialog
        open={leaveDialogOpen}
        onOpenChange={(open) => {
          if (!open) stayOnPage();
        }}
      >
        <DialogContent className="max-w-md bg-background text-foreground">
          <DialogHeader>
            <DialogTitle className="text-[#1a3556] dark:text-white">Unsaved changes</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              You have unsaved settings. Leave this page and discard them?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={stayOnPage}>
              Stay
            </Button>
            <Button
              type="button"
              onClick={leavePage}
              className="bg-[#1a3556] font-bold text-white dark:bg-[#ffd700] dark:text-[#122540]"
            >
              Leave
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {busy ? (
        <div className="text-muted-foreground">Loading settings…</div>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Stats</CardTitle>
              <CardDescription>
                Each stat keeps a permanent key. Retiring a stat hides its tablet button and keeps
                recorded counts. Tracker, leaderboard, and Fantasy switches are separate.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {stats.map((s, i) => (
                <div
                  key={s.key ?? `new-${i}`}
                  className={cn("space-y-3 rounded-xl border p-3", !s.enabled && "opacity-50")}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {colors && (
                      <span
                        className="h-3 w-3 shrink-0 rounded-full"
                        style={{ backgroundColor: colors[s.category] }}
                      />
                    )}
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {s.key ?? "(key auto-generated on save)"}
                    </span>
                    <div className="ml-auto flex items-center gap-1">
                      <Button variant="ghost" size="icon" onClick={() => moveStat(i, -1)} disabled={!statsEditable || i === 0} aria-label="Move up">
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => moveStat(i, 1)} disabled={!statsEditable || i === stats.length - 1} aria-label="Move down">
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      {s.enabled ? (
                        <Button variant="ghost" size="sm" onClick={() => updateStat(i, { enabled: false })} disabled={!statsEditable}>
                          Retire
                        </Button>
                      ) : (
                        <Button variant="outline" size="sm" onClick={() => updateStat(i, { enabled: true })} disabled={!statsEditable}>
                          Restore
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="space-y-1">
                      <Label className="text-xs">Label</Label>
                      <Input value={s.label} disabled={!statsEditable} onChange={(e) => updateStat(i, { label: e.target.value })} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Button label</Label>
                      <Input value={s.shortLabel} maxLength={12} disabled={!statsEditable} onChange={(e) => updateStat(i, { shortLabel: e.target.value })} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Category</Label>
                      <Select
                        value={s.category}
                        disabled={!statsEditable}
                        onValueChange={(v) => updateStat(i, { category: v as StatCategory })}
                      >
                        <SelectTrigger>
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
                      <Label className="text-xs">Fantasy Pts</Label>
                      <Input
                        type="number"
                        step="0.5"
                        disabled={!statsEditable}
                        value={Number.isFinite(s.points) ? s.points : ""}
                        onChange={(e) => updateStat(i, { points: Number(e.target.value) })}
                      />
                      {statHasSignMismatch(s) && (
                        <p className="text-xs text-[#8a6d00] dark:text-[#ffd700]">
                          {statSignMismatchMessage(s)}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-4">
                    <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
                      <Checkbox
                        checked={s.showInTracker}
                        disabled={!statsEditable}
                        onCheckedChange={(v) => updateStat(i, { showInTracker: v === true })}
                      />
                      Show on tablet
                    </label>
                    <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
                      <Checkbox
                        checked={s.showInLeaderboard}
                        disabled={!statsEditable}
                        onCheckedChange={(v) => updateStat(i, { showInLeaderboard: v === true })}
                      />
                      Show on leaderboard
                    </label>
                    <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
                      <Checkbox
                        checked={s.countInFantasy}
                        disabled={!statsEditable}
                        onCheckedChange={(v) => updateStat(i, { countInFantasy: v === true })}
                      />
                      Count in Fantasy
                    </label>
                  </div>
                </div>
              ))}
              <Button
                variant="outline"
                disabled={!statsEditable}
                onClick={() =>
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
                  ])
                }
                className="w-full"
              >
                <Plus className="mr-1.5 h-4 w-4" /> Add stat
              </Button>
            </CardContent>
          </Card>

          {colors && (
            <Card>
              <CardHeader>
                <CardTitle>Category colors</CardTitle>
                <CardDescription>Stat button colors on the capture page.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {CATEGORY_ORDER.map((c) => (
                  <div key={c} className="space-y-1.5">
                    <Label className="text-xs">{CATEGORY_LABELS[c]}</Label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        disabled={!editable}
                        value={colors[c]}
                        onChange={(e) => setColors({ ...colors, [c]: e.target.value })}
                        className="h-9 w-12 cursor-pointer rounded border bg-background"
                      />
                      <span className="font-mono text-xs text-muted-foreground">{colors[c]}</span>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Capture layout</CardTitle>
              <CardDescription>How the players are arranged on the capture page.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-3">
                {([2, 3] as const).map((cols) => (
                  <button
                    key={cols}
                    type="button"
                    disabled={!editable}
                    onClick={() => {
                      setPlayerLayout("grid");
                      setGridColumns(cols);
                    }}
                    className={cn(
                      "rounded-xl border px-5 py-3 text-sm font-semibold transition-colors",
                      playerLayout === "grid" && gridColumns === cols
                        ? "border-primary bg-primary/10 text-primary"
                        : "hover:bg-muted/60"
                    )}
                  >
                    {cols} × {Math.ceil(6 / cols)} grid
                  </button>
                ))}
                <button
                  type="button"
                  disabled={!editable}
                  onClick={() => setPlayerLayout("rows")}
                  className={cn(
                    "rounded-xl border px-5 py-3 text-sm font-semibold transition-colors",
                    playerLayout === "rows"
                      ? "border-primary bg-primary/10 text-primary"
                      : "hover:bg-muted/60"
                  )}
                >
                  Rows
                </button>
              </div>
            </CardContent>
          </Card>

          {setRules && (
            <>
              <SetRulesCard
                title="Set rules"
                description="Default rules for this tournament. Changes apply to matches that have not started."
                rules={setRules}
                editable={editable}
                onChange={setSetRules}
              />
              <PhaseRulesCard
                title="Pool play rules"
                description="Optional override for pool matches that have not started."
                fallback={setRules}
                rules={poolRules}
                editable={editable}
                onChange={setPoolRules}
              />
              <PhaseRulesCard
                title="Playoff rules"
                description="Optional override for playoff matches that have not started."
                fallback={setRules}
                rules={playoffRules}
                editable={editable}
                onChange={setPlayoffRules}
              />
            </>
          )}
          <Card>
            <CardHeader>
              <CardTitle className="text-[#1a3556] dark:text-white">Unlock passcode</CardTitle>
              <CardDescription>
                4-digit passcode required to edit a completed set or a completed match.
                {hasPasscode ? " A passcode is currently set." : " No passcode set yet."}
                {" "}A website admin can set a new passcode without the old one.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 max-w-sm">
              <div className="space-y-1">
                <Label className="text-xs text-[#1a3556] dark:text-white">New passcode (4 digits)</Label>
                <Input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={newPasscode}
                  disabled={!editable}
                  onChange={(e) => setNewPasscode(e.target.value.replace(/\D/g, ""))}
                  placeholder="••••"
                />
              </div>
              <Button
                onClick={() => void savePasscode()}
                disabled={!editable || savingPasscode || newPasscode.length !== 4}
                className="bg-[#1a3556] font-bold text-white dark:bg-[#ffd700] dark:text-[#122540] disabled:bg-muted disabled:text-foreground disabled:opacity-100"
              >
                {savingPasscode ? "Saving…" : hasPasscode ? "Reset passcode" : "Set passcode"}
              </Button>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

const SET_RULE_FIELDS = [
  ["Total sets", "totalSets"],
  ["Sets to win", "setsToWin"],
  ["Points per set", "pointsToWinSet"],
  ["Deciding set points", "pointsToWinDecidingSet"],
  ["Win by", "winBy"],
] as const;

function capFromInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return Math.max(1, Math.floor(Number(trimmed) || 1));
}

function SetRulesFields({
  rules,
  editable,
  onChange,
}: {
  rules: SetRules;
  editable: boolean;
  onChange: (rules: SetRules) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {SET_RULE_FIELDS.map(([label, key]) => (
        <div key={key} className="space-y-1">
          <Label className="text-xs text-[#1a3556] dark:text-white">{label}</Label>
          <Input
            type="number"
            min={1}
            disabled={!editable}
            value={rules[key]}
            onChange={(e) =>
              onChange({
                ...rules,
                [key]: Math.max(1, Math.floor(Number(e.target.value) || 1)),
              })
            }
          />
        </div>
      ))}
      <div className="space-y-1">
        <Label className="text-xs text-[#1a3556] dark:text-white">Point cap</Label>
        <Input
          type="number"
          min={1}
          disabled={!editable}
          placeholder="None"
          value={rules.pointCap ?? ""}
          onChange={(e) => onChange({ ...rules, pointCap: capFromInput(e.target.value) })}
        />
      </div>
      <div className="space-y-1">
        <Label className="text-xs text-[#1a3556] dark:text-white">Deciding point cap</Label>
        <Input
          type="number"
          min={1}
          disabled={!editable}
          placeholder="None"
          value={rules.decidingPointCap ?? ""}
          onChange={(e) => onChange({ ...rules, decidingPointCap: capFromInput(e.target.value) })}
        />
      </div>
    </div>
  );
}

function SetRulesCard({
  title,
  description,
  rules,
  editable,
  onChange,
}: {
  title: string;
  description: string;
  rules: SetRules;
  editable: boolean;
  onChange: (rules: SetRules) => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <SetRulesFields rules={rules} editable={editable} onChange={onChange} />
      </CardContent>
    </Card>
  );
}

function PhaseRulesCard({
  title,
  description,
  fallback,
  rules,
  editable,
  onChange,
}: {
  title: string;
  description: string;
  fallback: SetRules;
  rules: SetRules | null;
  editable: boolean;
  onChange: (rules: SetRules | null) => void;
}) {
  const custom = rules != null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="flex items-center gap-2 text-sm text-[#1a3556] dark:text-white">
          <Checkbox
            checked={custom}
            disabled={!editable}
            onCheckedChange={(checked) => onChange(checked === true ? { ...fallback } : null)}
          />
          Use different rules for this phase
        </label>
        {custom && rules && <SetRulesFields rules={rules} editable={editable} onChange={onChange} />}
      </CardContent>
    </Card>
  );
}
