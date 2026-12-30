import { SealFlow } from "@/components/admin/archive/seal-flow";

export default async function SealTournamentPage({ params }: { params: Promise<{ tournamentId: string }> }) {
  const { tournamentId } = await params;
  return <SealFlow tournamentId={tournamentId} />;
}
