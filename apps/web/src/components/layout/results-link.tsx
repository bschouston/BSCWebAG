"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

/** Shown only when at least one archived tournament is public. */
export function ResultsLink() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    fetch("/api/results")
      .then((r) => r.json())
      .then((d) => live && setAvailable(d?.available === true))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (!available) return null;
  return <Link href="/results" className="text-sm font-medium underline-offset-4 hover:underline">Results</Link>;
}
