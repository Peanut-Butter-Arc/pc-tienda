import { bffClient } from '@/lib/bff-client';
import { getRequestSession } from '@/lib/http';
import { RepairPortalClient } from '@/components/workshop/repair-portal-client';

export const dynamic = 'force-dynamic';

export default async function ReparacionesPage() {
  const session = await getRequestSession();
  const tickets = await bffClient.repair.listTickets(session);

  return <RepairPortalClient initialTickets={tickets} initialSession={session} />;
}
