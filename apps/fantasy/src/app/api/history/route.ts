import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { ARCHIVE_COLLECTION, formatArchiveDates, parseArchive } from "@bsc/shared/archive";
import { getAdminDb } from "@/lib/firebase/admin";
import { requireFantasyUser } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

/** Final fantasy standings from sealed tournaments. */
export async function GET(req: NextRequest) {
  const { error } = await requireFantasyUser(req);
  if (error) return error;

  const snap = await getAdminDb().collection(ARCHIVE_COLLECTION).where("hasFantasy", "==", true).get();
  const docs = snap.docs.filter((d) => d.data().state === "sealed");
  const entries = await Promise.all(
    docs.map(async (d) => {
      try {
        const { revision, checksum, chunkCount } = d.data().version.results;
        const chunks = (await d.ref.collection("chunks").where("revision", "==", revision).get()).docs
          .map((c) => c.data())
          .sort((a, b) => a.index - b.index);
        const bytes = Buffer.concat(chunks.map((c) => Buffer.from(c.data)));
        if (chunks.length !== chunkCount || createHash("sha256").update(bytes).digest("hex") !== checksum) {
          throw new Error("checksum mismatch");
        }
        const a = parseArchive(bytes.toString("utf8"));
        return {
          id: d.id,
          title: a.title,
          sport: a.sport,
          dates: formatArchiveDates(a.startDate, a.endDate, a.timeZone),
          sortKey: a.startDate ?? a.createdAt,
          teams: a.fantasy.map(({ id, rank, teamName, ownerName, points }) => ({ id, rank, teamName, ownerName, points })),
        };
      } catch (err) {
        console.error(`Could not read archive ${d.id}`, err);
        return null;
      }
    })
  );
  const history = entries
    .filter((e): e is NonNullable<typeof e> => !!e)
    .sort((a, b) => b.sortKey.localeCompare(a.sortKey))
    .map(({ id, title, sport, dates, teams }) => ({ id, title, sport, dates, teams }));
  return NextResponse.json({ history });
}
