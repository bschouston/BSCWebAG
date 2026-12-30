import Link from "next/link";
import { Trophy } from "lucide-react";
import { formatArchiveDates } from "@bsc/shared/archive";
import { getAdminDb } from "@/lib/firebase/admin";
import { listPublicArchives } from "@/lib/archive/seal";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tournament results" };

export default async function ResultsPage() {
  const archives = await listPublicArchives(getAdminDb());
  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="container mx-auto max-w-screen-lg space-y-6 px-4 py-8 md:py-10 lg:px-8">
        <h1 className="text-3xl font-extrabold tracking-tight md:text-4xl">Tournament results</h1>
        {archives.length === 0 ? (
          <p className="text-muted-foreground">No past results have been published yet.</p>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2">
            {archives.map((a) => (
              <li key={a.tournamentId}>
                <Link href={`/tournament/${a.tournamentId}`} className="block h-full space-y-2 rounded-lg border border-t-4 border-t-[#c9a227] bg-card p-5 text-card-foreground transition-shadow hover:shadow-md">
                  <p className="text-sm text-muted-foreground">{[a.sport, formatArchiveDates(a.startDate, a.endDate, a.timeZone)].filter(Boolean).join(" · ")}</p>
                  <h2 className="text-lg font-bold text-[#1a3556] dark:text-white">{a.title}</h2>
                  {a.championName ? (
                    <p className="flex items-center gap-1.5 text-sm font-medium text-[#8a6d00] dark:text-[#ffd700]"><Trophy className="h-4 w-4" />{a.championName}</p>
                  ) : null}
                  <p className="text-sm text-muted-foreground">{a.teamCount} teams · {a.matchCount} matches</p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
