"use client";

import { useState } from "react";
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label } from "@bsc/ui";
import { auth } from "@/lib/firebase/client";

async function completeTrackerLogin() {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Missing session token");

  const res = await fetch("/api/auth/tracker-session", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    await signOut(auth);
    throw new Error(data?.error ?? "Not authorized for tracker access");
  }
}

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signInEmail = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
      await completeTrackerLogin();
      window.location.assign("/");
    } catch (e: any) {
      setError(e?.message ?? "Failed to sign in");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-2xl font-extrabold tracking-tight">Tracker login</CardTitle>
          <CardDescription>Sign in with your tablet email and password.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!loading && email.trim() && password) void signInEmail();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="tracker-login-email">Email</Label>
              <Input
                id="tracker-login-email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="h-11"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tracker-login-password">Password</Label>
              <Input
                id="tracker-login-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-11"
              />
            </div>
            {error && (
              <p className="text-sm font-semibold text-red-200" role="alert">
                {error}
              </p>
            )}
            <Button
              type="submit"
              className="w-full h-11 font-bold disabled:opacity-100"
              disabled={loading || !email.trim() || !password}
            >
              {loading ? "Signing in…" : "Sign in"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
