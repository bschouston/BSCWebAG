import { TournamentHubHeader } from "@/components/admin/tournament-hub-header";
import { TournamentHubTabs } from "@/components/admin/tournament-hub-tabs";
import { AdminArchive } from "@/components/admin/archive/admin-archive";
import { getAdminDb } from "@/lib/firebase/admin";

export const dynamic = "force-dynamic";

export default async function TournamentLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ tournamentId: string }>;
}) {
  const { tournamentId } = await params;
  const state = (await getAdminDb().collection("tournaments").doc(tournamentId).get()).data();

  // Sealed tournaments show the same read-only viewer on every tab URL.
  if (state?.archiveSealedAt) return <AdminArchive tournamentId={tournamentId} />;

  const frozen = !!state?.archiveFreeze;
  return (
    <div className="space-y-6">
      <TournamentHubHeader tournamentId={tournamentId} frozen={frozen} />
      <TournamentHubTabs tournamentId={tournamentId} />
      {children}
    </div>
  );
}
