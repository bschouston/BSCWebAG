import type { NextRequest } from "next/server";
import { requireAdmin, requireSuperAdmin } from "@/lib/auth/server-auth";
import { getAdminDb } from "@/lib/firebase/admin";
import { archiveResponse } from "@/lib/archive/http";
import { ArchiveError, getAdminArchive, purgeOldVersions, removePerson, runCleanup, setArchivePublic } from "@/lib/archive/seal";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Ctx = { params: Promise<{ tournamentId: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const { error, user } = await requireAdmin(req);
  if (error) return error;
  const { tournamentId } = await params;
  return archiveResponse(() => getAdminArchive(getAdminDb(), tournamentId, user.role === "SUPER_ADMIN"));
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { error, user } = await requireSuperAdmin(req);
  if (error) return error;
  const { tournamentId } = await params;
  const body = (await req.json().catch(() => ({}))) ?? {};
  const db = getAdminDb();
  return archiveResponse(async () => {
    switch (body.action) {
      case "visibility":
        if (typeof body.isPublic !== "boolean") throw new ArchiveError("isPublic must be true or false", 400);
        return setArchivePublic(db, tournamentId, body.isPublic, user);
      case "remove":
        if ((body.kind !== "player" && body.kind !== "fantasy") || typeof body.id !== "string") throw new ArchiveError("Choose a person to remove.", 400);
        return removePerson(db, tournamentId, { kind: body.kind, id: body.id }, user);
      case "cleanup": return { cleanup: await runCleanup(db, tournamentId) };
      case "purge": return purgeOldVersions(db, tournamentId);
      default: throw new ArchiveError("Unknown action", 400);
    }
  });
}
