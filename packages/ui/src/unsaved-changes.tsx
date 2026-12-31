"use client";

import * as React from "react";
import { Button } from "./components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./components/dialog";

type UnsavedGuard = {
  isDirty: () => boolean;
  requestLeave: (proceed: () => void) => void;
};

let activeGuard: UnsavedGuard | null = null;

/** Run `proceed` now, or show the unsaved-change dialog first. */
export function confirmUnsavedLeave(proceed: () => void) {
  if (activeGuard?.isDirty()) {
    activeGuard.requestLeave(proceed);
    return;
  }
  proceed();
}

export function useUnsavedChangesGuard(dirty: boolean) {
  const dirtyRef = React.useRef(dirty);
  dirtyRef.current = dirty;
  const pendingRef = React.useRef<(() => void) | null>(null);
  const [leaveDialogOpen, setLeaveDialogOpen] = React.useState(false);

  const requestLeave = React.useCallback((proceed: () => void) => {
    if (!dirtyRef.current) {
      proceed();
      return;
    }
    pendingRef.current = proceed;
    setLeaveDialogOpen(true);
  }, []);

  const stayOnPage = React.useCallback(() => {
    pendingRef.current = null;
    setLeaveDialogOpen(false);
  }, []);

  const leavePage = React.useCallback(() => {
    const proceed = pendingRef.current;
    pendingRef.current = null;
    dirtyRef.current = false;
    setLeaveDialogOpen(false);
    proceed?.();
  }, []);

  React.useEffect(() => {
    const guard: UnsavedGuard = {
      isDirty: () => dirtyRef.current,
      requestLeave,
    };
    activeGuard = guard;
    return () => {
      if (activeGuard === guard) activeGuard = null;
    };
  }, [requestLeave]);

  React.useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  React.useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!dirtyRef.current) return;
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target && anchor.target !== "_self") return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) return;
      const url = new URL(anchor.href, window.location.href);
      if (
        url.pathname === window.location.pathname &&
        url.search === window.location.search &&
        url.hash === window.location.hash
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      requestLeave(() => {
        window.location.assign(url.href);
      });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [requestLeave]);

  React.useEffect(() => {
    if (!dirty) return;
    window.history.pushState({ unsavedGuard: true }, "");
    const onPopState = () => {
      if (!dirtyRef.current) return;
      window.history.pushState({ unsavedGuard: true }, "");
      requestLeave(() => {
        window.history.go(-2);
      });
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, [dirty, requestLeave]);

  return { leaveDialogOpen, stayOnPage, leavePage, requestLeave };
}

export function UnsavedChangesDialog({
  open,
  onStay,
  onLeave,
}: {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onStay();
      }}
    >
      <DialogContent className="max-w-md bg-background text-foreground">
        <DialogHeader>
          <DialogTitle className="text-foreground">Unsaved changes</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            You have unsaved settings. Leave this page and discard them?
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onStay}>
            Stay
          </Button>
          <Button type="button" onClick={onLeave}>
            Leave
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
