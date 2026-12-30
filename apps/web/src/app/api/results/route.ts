import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { hasPublicArchives } from "@/lib/archive/seal";

export const dynamic = "force-dynamic";

/** Tells the footer whether to link to past results. */
export async function GET() {
  try {
    const available = await hasPublicArchives(getAdminDb());
    return NextResponse.json({ available }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=30" } });
  } catch {
    return NextResponse.json({ available: false });
  }
}
