import { bffClient } from '@/lib/bff-client';
import { getRequestSession } from '@/lib/http';
import { AdminShell } from '@/components/admin/admin-shell';
import { AdminOrdersClient } from '@/components/admin/admin-orders-client';

export const dynamic = 'force-dynamic';

export default async function AdminOrdersPage() {
  const session = await getRequestSession();

  try {
    bffClient.security.requireStaffWithMFA(session, ['admin', 'warehouse']);
  } catch {
    return <AdminShell session={session} />;
  }

  const data = await bffClient.admin.listOrders();
  return (
    <AdminShell session={session}>
      <AdminOrdersClient
        initialOrders={data.orders}
        initialFulfillments={data.fulfillments}
        initialDlqJobs={data.dlqJobs}
        initialLedger={data.ledgerEntries}
        initialAuditLogs={data.auditLogs}
      />
    </AdminShell>
  );
}
