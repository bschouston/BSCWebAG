"use client";

import { useEffect } from "react";
import { FantasyHistory } from "@/components/fantasy-history";
import { FantasyShell } from "@/components/fantasy-shell";
import { useAuth } from "@/lib/auth-context";

export default function HistoryPage() {
  const { user, profile, loading } = useAuth();
  const allowed = profile?.isFantasyUser === true && profile?.fantasyDisabled !== true;

  useEffect(() => {
    if (loading) return;
    if (!user) window.location.assign("/login");
    else if (!allowed) window.location.assign("/");
  }, [loading, user, allowed]);

  if (loading || !user || !allowed) return null;
  return (
    <FantasyShell>
      <main className="mx-auto w-full max-w-3xl space-y-6 px-3 py-4 sm:px-4 md:py-8">
        <h1 className="text-3xl font-extrabold tracking-tight text-foreground">Past results</h1>
        <FantasyHistory />
      </main>
    </FantasyShell>
  );
}
