import type { NextRequest } from "next/server";
import { ARCHIVE_CSV_SECTIONS, archiveToCsv, parseArchive, type ArchiveCsvSection } from "@bsc/shared/archive";
import { requireAdmin } from "@/lib/auth/server-auth";
import { getAdminDb } from "@/lib/firebase/admin";
import { slugForFilename } from "@/lib/csv";
import { archiveResponse } from "@/lib/archive/http";
import { ArchiveError, getArchiveFiles } from "@/lib/archive/seal";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Streamed so larger backups aren't held to the buffered response limit. */
function attachment(data: Buffer, type: string, filename: string, extra: Record<string, string> = {}) {
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= data.length) return controller.close();
      controller.enqueue(new Uint8Array(data.subarray(offset, offset + 256_000)));
      offset += 256_000;
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": type, "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store", ...extra },
  });
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ tournamentId: string }> }) {
  const { error } = await requireAdmin(req);
  if (error) return error;
  const { tournamentId } = await params;
  const q = new URL(req.url).searchParams;
  return archiveResponse(async () => {
    const files = await getArchiveFiles(getAdminDb(), tournamentId);
    const slug = slugForFilename(files.title);
    switch (q.get("format")) {
      case "json":
        return attachment(Buffer.from(await files.json()), "application/json", `${slug}.json`);
      case "csv": {
        const section = q.get("section") as ArchiveCsvSection;
        if (!ARCHIVE_CSV_SECTIONS.includes(section)) throw new ArchiveError("Unknown CSV section", 400);
        return attachment(Buffer.from("\uFEFF" + archiveToCsv(parseArchive(await files.json()), section)), "text/csv; charset=utf-8", `${slug}-${section}.csv`);
      }
      case "backup":
        return attachment(await files.backup(), "application/gzip", `${slug}-backup.json.gz`, { "X-Checksum-Sha256": files.backupChecksum });
      default:
        throw new ArchiveError("Unknown format", 400);
    }
  });
}
