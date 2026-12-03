import { bffClient } from '@/lib/bff-client';
import { getRequestSession } from '@/lib/http';
import { AdminShell } from '@/components/admin/admin-shell';
import { AdminObservabilityClient } from '@/components/admin/admin-observability-client';

export const dynamic = 'force-dynamic';

export default async function AdminObservabilidadPage() {
  const session = await getRequestSession();

  try {
    bffClient.security.requireStaffWithMFA(session, ['admin', 'ops']);
  } catch {
    return <AdminShell session={session} />;
  }

  const snapshot = await bffClient.observability.getSnapshot();
  return (
    <AdminShell session={session}>
      <AdminObservabilityClient
        initialSnapshot={snapshot}
        defaultDateISO="2026-12-01"
      />
    </AdminShell>
  );
}
