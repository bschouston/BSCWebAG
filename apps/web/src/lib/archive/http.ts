import { NextResponse } from "next/server";
import { isScoringSetupError } from "@bsc/shared";
import { ArchiveError } from "./seal";
import { ArchiveIntegrityError } from "./storage";

export async function archiveResponse(fn: () => Promise<unknown>): Promise<Response> {
  try {
    const out = await fn();
    if (out instanceof Response) return out;
    return NextResponse.json(out ?? { ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof ArchiveError || isScoringSetupError(err)) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("Archive request failed", err);
    if (err instanceof ArchiveIntegrityError) return NextResponse.json({ error: err.message }, { status: 500 });
    return NextResponse.json({ error: "Something went wrong with the archive. Try again." }, { status: 500 });
  }
}
