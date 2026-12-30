"use client";

import { useCallback } from "react";
import { useAuth } from "@/lib/auth-context";

export const PRIMARY_BUTTON =
  "bg-[#1a3556] text-white hover:bg-[#24487a] dark:bg-[#ffd700] dark:text-[#122540] dark:hover:bg-[#f0c800] disabled:bg-muted disabled:text-foreground disabled:opacity-100";
export const WARNING_BOX =
  "rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200";

export function useArchiveApi(tournamentId: string) {
  const { user, profile } = useAuth();
  const request = useCallback(
    async (path = "", body?: unknown) => {
      const token = await user?.getIdToken();
      const res = await fetch(`/api/admin/archives/${tournamentId}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error ?? (res.status === 403 ? "Only super admins can do this." : "Request failed. Try again."));
      }
      return res;
    },
    [user, tournamentId]
  );
  const api = useCallback(async <T,>(path = "", body?: unknown) => (await (await request(path, body)).json()) as T, [request]);
  return { api, request, ready: !!user, isSuperAdmin: profile?.role === "SUPER_ADMIN", profileLoaded: !!profile };
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");
