import { bffClient } from '@/lib/bff-client';
import { getRequestSession } from '@/lib/http';
import { AdminShell } from '@/components/admin/admin-shell';
import { AdminWorkshopClient } from '@/components/admin/admin-workshop-client';

export const dynamic = 'force-dynamic';

export default async function AdminTallerPage() {
  const session = await getRequestSession();

  let staff;
  try {
    staff = bffClient.security.requireStaffWithMFA(session, ['admin', 'technician']);
  } catch {
    return <AdminShell session={session} />;
  }

  const [tickets, rmaClaims, fulfillmentItems] = await Promise.all([
    bffClient.repair.listTickets(staff),
    bffClient.repair.listRmaClaims(staff),
    bffClient.admin.listWorkshopFulfillmentItems(),
  ]);
  const otpByTicket: Record<string, string | null> = {};
  await Promise.all(
    tickets.map(async (t) => {
      otpByTicket[t.id] = await bffClient.admin.getRepairOtpDebug(t.id);
    }),
  );

  return (
    <AdminShell session={session}>
      <AdminWorkshopClient
        initialTickets={tickets}
        initialOtpByTicket={otpByTicket}
        initialRmaClaims={rmaClaims}
        initialFulfillmentItems={fulfillmentItems}
      />
    </AdminShell>
  );
}
