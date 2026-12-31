"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { findEngine } from "@bsc/shared";
import { ScoringHelp } from "@/components/admin/scoring-help";
import { ConfirmTypeDeleteDialog } from "@/components/tournament/confirm-type-delete-dialog";

type Action = "activate" | "complete" | "reopen";

const ACTIONS: Record<string, { action: Action; label: string; title: string; body: string; next: string }> = {
  DRAFT: {
    action: "activate",
    label: "Activate",
    title: "Activate this tournament?",
    body: "Its public live page turns on, and it becomes available to tracker tablets and fantasy players.",
    next: "ACTIVE",
  },
  ACTIVE: {
    action: "complete",
    label: "Mark completed",
    title: "Mark this tournament completed?",
    body: "The public live page is hidden, and tablets, fantasy edits, and registration sync stop. Admins can still make corrections or reopen it.",
    next: "COMPLETED",
  },
  COMPLETED: {
    action: "reopen",
    label: "Reopen",
    title: "Reopen this tournament?",
    body: "Tablets, fantasy edits, and registration sync work again, and the public live page returns to its earlier setting.",
    next: "ACTIVE",
  },
};

const NOTICES: Record<string, string> = {
  DRAFT: "This is a draft. Only admins can see it until you activate it.",
  COMPLETED: "Completed. Tablets, fantasy edits, and registration sync are stopped.",
  ARCHIVED: "This tournament is archived and read-only.",
};

type TournamentMeta = {
  id: string;
  name: string;
  status: string;
  eventId?: string | null;
  engine: unknown;
  practice?: boolean;
};

export function TournamentHubHeader({ tournamentId, frozen = false }: { tournamentId: string; frozen?: boolean }) {
  const { user, profile } = useAuth();
  const router = useRouter();
  const [tournament, setTournament] = useState<TournamentMeta | null>(null);
  const [busy, setBusy] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removedCount, setRemovedCount] = useState<number | null>(0);

  const openUndo = async () => {
    setUndoOpen(true);
    setRemovedCount(0);
    try {
      const token = await user?.getIdToken();
      const res = await fetch(`/api/tournaments/${tournamentId}/match-recovery`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      setRemovedCount(res.ok ? (data.entries ?? []).length : null);
    } catch {
      setRemovedCount(null);
    }
  };
  const scoring = findEngine(tournament?.engine);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const token = await user?.getIdToken();
        const res = await fetch(`/api/tournaments/${tournamentId}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json().catch(() => ({}));
        if (!mounted) return;
        if (res.ok && data.tournament) {
          setTournament({
            id: data.tournament.id,
            name: data.tournament.name,
            status: data.tournament.status,
            eventId: data.tournament.eventId ?? null,
            engine: data.tournament.engine ?? null,
            practice: data.tournament.practice === true,
          });
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      mounted = false;
    };
  }, [tournamentId, user]);

  const transition = tournament ? ACTIONS[tournament.status] : undefined;
  const canSeal =
    profile?.role === "SUPER_ADMIN" &&
    !tournament?.practice &&
    (tournament?.status === "COMPLETED" || tournament?.status === "ARCHIVED");
  const practice = tournament?.practice === true;

  const setStatus = async () => {
    if (!transition) return;
    setBusy(true);
    setError(null);
    try {
      const token = await user?.getIdToken();
      const res = await fetch(`/api/admin/tournaments/${tournamentId}/lifecycle`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ action: transition.action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Failed to update status");
      setTournament((prev) => (prev ? { ...prev, status: transition.next } : prev));
      window.dispatchEvent(new CustomEvent("bsc:tournaments-changed"));
      window.dispatchEvent(new CustomEvent("bsc:tournament-status"));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to update status");
    } finally {
      setBusy(false);
      setArchiveOpen(false);
    }
  };

  const undoConvert = async () => {
    if (!tournament?.eventId) return;
    setUndoing(true);
    setError(null);
    try {
      const token = await user?.getIdToken();
      const res = await fetch(`/api/admin/tournaments/${tournamentId}/unpromote`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ confirmEventId: tournament.eventId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail =
          Array.isArray(data?.blockers) && data.blockers.length
            ? `${data.error ?? "Cannot undo convert"}: ${data.blockers.join("; ")}`
            : (data?.error ?? "Failed to undo convert");
        throw new Error(detail);
      }
      setUndoOpen(false);
      window.dispatchEvent(new CustomEvent("bsc:tournaments-changed"));
      router.push("/admin/tournaments");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to undo convert");
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <h1 className="text-2xl font-bold tracking-tight truncate">
            {tournament?.name ?? "Tournament"}
          </h1>
          {tournament?.status ? (
            <Badge
              variant={
                tournament.status === "ACTIVE"
                  ? "default"
                  : tournament.status === "ARCHIVED"
                    ? "outline"
                    : "secondary"
              }
            >
              {tournament.status}
            </Badge>
          ) : null}
          {practice ? <Badge variant="outline">Practice</Badge> : null}
        </div>
        {error ? <p className="text-sm text-destructive mt-1">{error}</p> : null}
        {frozen ? (
          <p className="text-sm text-muted-foreground mt-1">Frozen for archiving. Changes are paused until sealing finishes or is cancelled.</p>
        ) : practice ? (
          <p className="text-sm text-muted-foreground mt-1">
            Practice tournament. It stays hidden from the public live page, Fantasy, and archives.
          </p>
        ) : tournament && NOTICES[tournament.status] ? (
          <p className="text-sm text-muted-foreground mt-1">{NOTICES[tournament.status]}</p>
        ) : null}
        {tournament && (scoring.engine || tournament.status !== 'ARCHIVED') ? <ScoringHelp engine={scoring.engine} error={scoring.error} /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" asChild>
          <Link href="/admin/trackers">Tracker Logins</Link>
        </Button>
        {tournament?.eventId && !frozen && (tournament.status === "DRAFT" || tournament.status === "ACTIVE") ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy || undoing || !tournament}
            onClick={() => void openUndo()}
          >
            Undo convert
          </Button>
        ) : null}
        {transition && !frozen ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setArchiveOpen(true)}>
            {transition.label}
          </Button>
        ) : null}
        {canSeal ? (
          <Button size="sm" asChild className="bg-[#1a3556] text-white dark:bg-[#ffd700] dark:text-[#122540]">
            <Link href={`/admin/tournaments/${tournamentId}/seal`}>{frozen ? "Continue sealing" : "Seal archive"}</Link>
          </Button>
        ) : null}
      </div>

      <Dialog open={archiveOpen} onOpenChange={(open) => !busy && setArchiveOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{transition?.title}</DialogTitle>
            <DialogDescription>
              {practice && transition?.action === "activate"
                ? "Tracker tablets can score this practice tournament. It stays hidden from the public live page and Fantasy."
                : practice && transition?.action === "reopen"
                  ? "Tablets can score this practice tournament again. It stays hidden from the public live page and Fantasy."
                  : practice && transition?.action === "complete"
                    ? "Tablets stop scoring. This practice tournament stays hidden and cannot be archived."
                    : transition?.body}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setArchiveOpen(false)}>
              Cancel
            </Button>
            <Button
              className="bg-[#1a3556] text-white dark:bg-[#ffd700] dark:text-[#122540] disabled:bg-muted disabled:text-foreground disabled:opacity-100"
              disabled={busy}
              onClick={() => void setStatus()}
            >
              {busy ? "Saving…" : transition?.label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmTypeDeleteDialog
        open={undoOpen}
        onOpenChange={(open) => {
          if (!undoing) setUndoOpen(open);
        }}
        title="Undo convert to tournament?"
        description={`This unlinks “${tournament?.name ?? "this tournament"}” from its featured event and deletes the tournament record. Event registrations stay intact and registration can continue.`}
        consequences={[
          "The featured event can be converted again later",
          "Imported tournament player copies will be deleted",
          "Event registrations, payments, and open registration are not changed",
          "Blocked if this tournament already has teams, matches, or playoffs",
          ...(removedCount === null
            ? ["Any saved copies of removed matches will be permanently deleted"]
            : removedCount > 0
              ? [`${removedCount} saved ${removedCount === 1 ? "copy" : "copies"} of removed matches will be permanently deleted and can't be restored`]
              : []),
        ]}
        confirmWord="undo"
        confirmLabel="Undo convert"
        confirmingLabel="Undoing…"
        confirming={undoing}
        onConfirm={() => void undoConvert()}
      />
    </div>
  );
}
