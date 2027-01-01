"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "firebase/auth";
import {
  LOCK_HEARTBEAT_MS,
  LOCK_RECONNECT_MS,
  classifyLockFailure,
  isLockLostMessage,
} from "@bsc/shared";

export type LockSessionState = "acquiring" | "held" | "reconnecting" | "lost";

type LockSessionOptions = {
  skip: boolean;
  loading: boolean;
  user: User | null;
  tournamentId: string;
  matchId: string;
  teamKey: string;
  bothTeams?: boolean;
};

class LockRequestError extends Error {
  status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

export function useLockSession({
  skip,
  loading,
  user,
  tournamentId,
  matchId,
  teamKey,
  bothTeams = false,
}: LockSessionOptions) {
  const lockKeys = bothTeams ? (["A", "B"] as const) : ([teamKey] as const);
  const [lockState, setLockState] = useState<LockSessionState>(skip ? "held" : "acquiring");
  const [lockError, setLockError] = useState<string | null>(null);
  const lockStateRef = useRef(lockState);
  lockStateRef.current = lockState;
  const heldOnceRef = useRef(skip);
  const lostRef = useRef(false);
  const intentionalLeaveRef = useRef(false);
  const tokenRef = useRef<string | null>(null);
  const userRef = useRef(user);
  userRef.current = user;

  const postLock = useCallback(
    async (path: string, body: Record<string, unknown>, keepalive = false) => {
      const current = userRef.current;
      if (!current && !tokenRef.current) {
        throw new LockRequestError("Unauthorized", 401);
      }
      const token = current ? await current.getIdToken() : tokenRef.current;
      if (!token) throw new LockRequestError("Unauthorized", 401);
      tokenRef.current = token;
      let res: Response;
      try {
        res = await fetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
          keepalive,
        });
      } catch {
        throw new LockRequestError("Network error", null);
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new LockRequestError(
          typeof data?.error === "string" ? data.error : "Request failed",
          res.status
        );
      }
      return data;
    },
    []
  );

  const payloads = useCallback(
    () => lockKeys.map((key) => ({ tournamentId, matchId, teamKey: key })),
    [tournamentId, matchId, bothTeams, teamKey]
  );

  const postLocks = useCallback(
    async (path: string, extra: Record<string, unknown> = {}, keepalive = false) => {
      for (const body of payloads()) {
        await postLock(path, { ...body, ...extra }, keepalive);
      }
    },
    [payloads, postLock]
  );

  const markHeld = useCallback(() => {
    heldOnceRef.current = true;
    lostRef.current = false;
    setLockError(null);
    setLockState("held");
  }, []);

  const handleLockFailure = useCallback((err: unknown, allowAcquireRetry: boolean) => {
    const status = err instanceof LockRequestError ? err.status : null;
    const message = err instanceof Error ? err.message : "Lock request failed";
    const kind = classifyLockFailure(status, message);
    if (kind === "network" || kind === "other") {
      setLockState("reconnecting");
      setLockError(null);
      return "retry" as const;
    }
    if (kind === "auth") {
      window.location.assign("/login");
      return "stop" as const;
    }
    if (allowAcquireRetry && kind === "lost") return "reacquire" as const;
    lostRef.current = true;
    setLockError(message);
    setLockState("lost");
    return "stop" as const;
  }, []);

  const acquireLock = useCallback(async () => {
    try {
      await postLocks("/api/locks/acquire");
      markHeld();
      return true;
    } catch (err) {
      handleLockFailure(err, false);
      return false;
    }
  }, [handleLockFailure, markHeld, postLocks]);

  const heartbeatLock = useCallback(async () => {
    try {
      await postLocks("/api/locks/heartbeat");
      markHeld();
      return true;
    } catch (err) {
      const next = handleLockFailure(err, true);
      if (next === "reacquire") return acquireLock();
      return false;
    }
  }, [acquireLock, handleLockFailure, markHeld, postLocks]);

  const graceLock = useCallback(() => {
    if (skip || intentionalLeaveRef.current || !heldOnceRef.current) return;
    void postLocks("/api/locks/release", { grace: true }, true).catch(() => {
      // Hide grace is best-effort; the 5-minute lease still expires on its own.
    });
  }, [postLocks, skip]);

  const releaseTeamLock = useCallback(async () => {
    if (skip) return;
    intentionalLeaveRef.current = true;
    try {
      await postLocks("/api/locks/release");
    } catch {
      // lock may already be gone
    }
  }, [postLocks, skip]);

  const recheckLock = useCallback(async () => {
    if (skip) return true;
    return heartbeatLock();
  }, [heartbeatLock, skip]);

  const noteCaptureFailure = useCallback(
    (message: string) => {
      if (skip || !isLockLostMessage(message)) return;
      void recheckLock();
    },
    [recheckLock, skip]
  );

  useEffect(() => {
    if (loading) return;
    if (!user) {
      window.location.assign("/login");
      return;
    }
    if (skip) {
      setLockState("held");
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void tick();
      }, ms);
    };

    const tick = async () => {
      if (cancelled || intentionalLeaveRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        schedule(LOCK_RECONNECT_MS);
        return;
      }
      if (lostRef.current || lockStateRef.current === "lost") return;
      const ok = heldOnceRef.current ? await heartbeatLock() : await acquireLock();
      if (cancelled) return;
      if (ok) schedule(LOCK_HEARTBEAT_MS);
      else if (!lostRef.current) schedule(LOCK_RECONNECT_MS);
    };

    void tick();

    const onVisible = () => {
      if (document.visibilityState === "visible") void tick();
      else graceLock();
    };
    const onPageHide = () => {
      if (intentionalLeaveRef.current) {
        void postLocks("/api/locks/release", {}, true).catch(() => undefined);
        return;
      }
      graceLock();
    };
    const onOnline = () => {
      void tick();
    };

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onVisible);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("online", onOnline);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onVisible);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("online", onOnline);
      if (intentionalLeaveRef.current) return;
      graceLock();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user, tournamentId, matchId, teamKey, skip, bothTeams]);

  const lockReady =
    skip || lockState === "held" || (lockState === "reconnecting" && heldOnceRef.current);

  return {
    lockState,
    lockError,
    lockReady,
    releaseTeamLock,
    recheckLock,
    noteCaptureFailure,
  };
}
