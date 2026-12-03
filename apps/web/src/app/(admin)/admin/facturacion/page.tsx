import { bffClient } from '@/lib/bff-client';
import { getRequestSession } from '@/lib/http';
import { AdminShell } from '@/components/admin/admin-shell';
import { AdminTaxBillingClient } from '@/components/admin/admin-tax-billing-client';

export const dynamic = 'force-dynamic';

export default async function AdminFacturacionPage() {
  const session = await getRequestSession();

  try {
    bffClient.security.requireStaffWithMFA(session, ['admin', 'ops']);
  } catch {
    return <AdminShell session={session} />;
  }

  const snapshot = await bffClient.taxBilling.getAdminSnapshot();
  return (
    <AdminShell session={session}>
      <AdminTaxBillingClient initialSnapshot={snapshot} />
    </AdminShell>
  );
}
