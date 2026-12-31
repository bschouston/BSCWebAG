"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import {
  CAPTURE_MAX_ATTEMPTS,
  CAPTURE_QUEUE_TTL_MS,
  CAPTURE_SEND_TIMEOUT_MS,
  captureQueueStorageKey,
  isRetryableCaptureFailure,
  newCaptureActionId,
  pruneExpiredCaptureItems,
  readCaptureQueue,
  writeCaptureQueue,
  type CaptureQueueItem,
  type CaptureQueueKind,
} from "./capture-queue";

type QueueOptions = {
  enabled: boolean;
  tournamentId: string;
  matchId: string;
  teamKey: string;
  user: User | null;
  onError: (message: string) => void;
};

export function useCaptureQueue({
  enabled,
  tournamentId,
  matchId,
  teamKey,
  user,
  onError,
}: QueueOptions) {
  const storageKey = captureQueueStorageKey(tournamentId, matchId, teamKey);
  const [pendingCount, setPendingCount] = useState(0);
  const itemsRef = useRef<CaptureQueueItem[]>([]);
  const runningRef = useRef(false);
  const waitersRef = useRef<Array<() => void>>([]);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const userRef = useRef(user);
  userRef.current = user;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const persist = useCallback(() => {
    if (typeof window === "undefined") return;
    writeCaptureQueue(window.localStorage, storageKey, itemsRef.current);
    setPendingCount(itemsRef.current.length);
  }, [storageKey]);

  const notifyIdle = useCallback(() => {
    if (itemsRef.current.length > 0 || runningRef.current) return;
    const waiters = waitersRef.current;
    waitersRef.current = [];
    for (const resolve of waiters) resolve();
  }, []);

  const dropHead = useCallback(
    (message: string) => {
      itemsRef.current = itemsRef.current.slice(1);
      persist();
      onErrorRef.current(message);
    },
    [persist]
  );

  const processQueue = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      while (itemsRef.current.length > 0) {
        itemsRef.current = pruneExpiredCaptureItems(itemsRef.current);
        persist();
        const item = itemsRef.current[0];
        if (!item) break;
        if (!enabledRef.current) {
          itemsRef.current = [];
          persist();
          break;
        }
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          break;
        }

        const userNow = userRef.current;
        if (!userNow) break;

        item.attempts += 1;
        persist();

        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), CAPTURE_SEND_TIMEOUT_MS);
        let status: number | null = null;
        let aborted = false;
        let errorMessage = "Failed to save tap";
        try {
          const token = await userNow.getIdToken();
          const res = await fetch(item.path, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ ...item.body, actionId: item.actionId }),
            signal: controller.signal,
          });
          status = res.status;
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            itemsRef.current = itemsRef.current.slice(1);
            persist();
            continue;
          }
          errorMessage = typeof data?.error === "string" ? data.error : errorMessage;
        } catch (err) {
          aborted = err instanceof DOMException && err.name === "AbortError";
          errorMessage = aborted ? "Save timed out" : "Failed to save tap";
        } finally {
          window.clearTimeout(timer);
        }

        const retryable = isRetryableCaptureFailure(status, aborted);
        if (retryable && item.attempts < CAPTURE_MAX_ATTEMPTS) {
          const delay = Math.min(4000, 500 * 2 ** (item.attempts - 1));
          await new Promise((resolve) => window.setTimeout(resolve, delay));
          continue;
        }

        dropHead(
          retryable
            ? `${errorMessage}. The unsaved tap was dropped.`
            : errorMessage
        );
      }
    } finally {
      runningRef.current = false;
      notifyIdle();
    }
  }, [dropHead, notifyIdle, persist]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    itemsRef.current = readCaptureQueue(window.localStorage, storageKey);
    persist();
    if (enabled) void processQueue();
  }, [enabled, persist, processQueue, storageKey]);

  useEffect(() => {
    if (!enabled) {
      itemsRef.current = [];
      persist();
      notifyIdle();
      return;
    }
    const onOnline = () => {
      void processQueue();
    };
    const prune = window.setInterval(() => {
      const next = pruneExpiredCaptureItems(itemsRef.current);
      if (next.length !== itemsRef.current.length) {
        itemsRef.current = next;
        persist();
        onErrorRef.current("An unsaved tap expired after 1 hour and was dropped.");
        notifyIdle();
      }
    }, 30_000);
    window.addEventListener("online", onOnline);
    return () => {
      window.clearInterval(prune);
      window.removeEventListener("online", onOnline);
    };
  }, [enabled, notifyIdle, persist, processQueue]);

  useEffect(() => {
    if (pendingCount === 0) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [pendingCount]);

  const enqueue = useCallback(
    (kind: CaptureQueueKind, path: string, body: Record<string, unknown>) => {
      if (!enabledRef.current) return;
      const item: CaptureQueueItem = {
        actionId: newCaptureActionId(),
        kind,
        path,
        body,
        createdAt: Date.now(),
        attempts: 0,
      };
      itemsRef.current = [...pruneExpiredCaptureItems(itemsRef.current), item];
      persist();
      void processQueue();
    },
    [persist, processQueue]
  );

  const waitForIdle = useCallback(async () => {
    if (itemsRef.current.length === 0 && !runningRef.current) return;
    await processQueue();
    if (itemsRef.current.length === 0 && !runningRef.current) return;
    await new Promise<void>((resolve) => {
      waitersRef.current.push(resolve);
    });
  }, [processQueue]);

  const clearQueue = useCallback(() => {
    itemsRef.current = [];
    persist();
    notifyIdle();
  }, [notifyIdle, persist]);

  return { pendingCount, enqueue, waitForIdle, clearQueue, ttlMs: CAPTURE_QUEUE_TTL_MS };
}
