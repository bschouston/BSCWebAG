import type { NextRequest } from "next/server";
import { requireSuperAdmin } from "@/lib/auth/server-auth";
import { getAdminDb } from "@/lib/firebase/admin";
import { archiveResponse } from "@/lib/archive/http";
import { ArchiveError, cancelArchive, freezeArchive, getSealStatus, parseOptions, sealArchive } from "@/lib/archive/seal";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Ctx = { params: Promise<{ tournamentId: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const { error } = await requireSuperAdmin(req);
  if (error) return error;
  const { tournamentId } = await params;
  return archiveResponse(() => getSealStatus(getAdminDb(), tournamentId));
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { error, user } = await requireSuperAdmin(req);
  if (error) return error;
  const { tournamentId } = await params;
  const body = (await req.json().catch(() => ({}))) ?? {};
  const db = getAdminDb();
  return archiveResponse(async () => {
    switch (body.action) {
      case "freeze": return freezeArchive(db, tournamentId, parseOptions(body.options), user);
      case "seal": return sealArchive(db, tournamentId, body, user);
      case "cancel": return cancelArchive(db, tournamentId);
      default: throw new ArchiveError("Unknown action", 400);
    }
  });
}
