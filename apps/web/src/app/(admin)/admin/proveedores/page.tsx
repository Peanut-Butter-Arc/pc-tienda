import { bffClient } from '@/lib/bff-client';
import { filterAndPaginateCatalog } from '@/lib/ct-catalog-store';
import { getRequestSession } from '@/lib/http';
import { AdminShell } from '@/components/admin/admin-shell';
import { AdminSuppliersClient } from '@/components/admin/admin-suppliers-client';

export const dynamic = 'force-dynamic';

export default async function AdminProveedoresPage() {
  const session = await getRequestSession();

  try {
    bffClient.security.requireStaffWithMFA(session, ['admin', 'warehouse']);
  } catch {
    return <AdminShell session={session} />;
  }

  const [{ suppliers, runtimeFlags }, { products }] = await Promise.all([
    bffClient.admin.listSuppliersAndFlags(),
    bffClient.catalog.list(),
  ]);

  const preview = filterAndPaginateCatalog(products, {
    page: 1,
    pageSize: 30,
    inStockOnly: false,
  });

  return (
    <AdminShell session={session}>
      <AdminSuppliersClient
        initialSuppliers={suppliers}
        initialFlags={runtimeFlags}
        initialProducts={preview.items}
        totalCatalogCount={preview.totalCount}
      />
    </AdminShell>
  );
}
