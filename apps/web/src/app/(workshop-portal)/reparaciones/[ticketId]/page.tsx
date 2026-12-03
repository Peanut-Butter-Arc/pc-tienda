import { bffClient } from '@/lib/bff-client';
import { getRequestSession } from '@/lib/http';
import { RepairDetailClient } from '@/components/workshop/repair-detail-client';

export const dynamic = 'force-dynamic';

export default async function RepairTicketPage({
  params,
}: {
  params: Promise<{ ticketId: string }>;
}) {
  const { ticketId } = await params;
  const session = await getRequestSession();

  let initialTicket = null;
  let initialError: string | null = null;

  try {
    initialTicket = await bffClient.repair.getTicket(ticketId, session);
    if (!initialTicket) {
      initialError = 'Ticket de reparación no encontrado.';
    }
  } catch (err) {
    initialError =
      err instanceof Error ? err.message : 'No tienes permisos para ver este expediente.';
  }

  const allRmas = initialTicket && session ? await bffClient.repair.listRmaClaims(session) : [];
  const initialRmaClaims = initialTicket
    ? allRmas.filter((r) => r.repairTicketId === initialTicket.id)
    : [];

  return (
    <RepairDetailClient
      ticketId={ticketId}
      initialTicket={initialTicket}
      initialError={initialError}
      initialRmaClaims={initialRmaClaims}
    />
  );
}
