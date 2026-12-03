import { bffClient } from '@/lib/bff-client';
import {
  filterAndPaginateCatalog,
  loadRealCtSnapshotProducts,
} from '@/lib/ct-catalog-store';
import { StorefrontCatalogClient } from '@/components/storefront/storefront-catalog-client';

export const dynamic = 'force-dynamic';

interface HomeSearchParams {
  q?: string;
  category?: string;
  socket?: string;
  ramType?: string;
  warehouse?: string;
  page?: string;
}

export default async function HomePage({
  searchParams,
}: {
  searchParams?: Promise<HomeSearchParams>;
}) {
  const emptySearchParams: HomeSearchParams = {};
  const [{ products, dropshippingEnabled }, resolvedParams] = await Promise.all([
    bffClient.catalog.list(),
    searchParams ?? Promise.resolve(emptySearchParams),
  ]);

  const snapMeta = loadRealCtSnapshotProducts();
  const initialQueryResult = filterAndPaginateCatalog(
    products,
    {
      q: resolvedParams?.q,
      category: resolvedParams?.category,
      socket: resolvedParams?.socket,
      ramType: resolvedParams?.ramType,
      warehouse: resolvedParams?.warehouse,
      inStockOnly: true,
      page: resolvedParams?.page ? Number.parseInt(resolvedParams.page, 10) || 1 : 1,
      pageSize: 24,
    },
    {
      syncedAtIso: snapMeta.syncedAtIso,
      preferredWarehouse: snapMeta.preferredWarehouse,
    },
  );

  return (
    <StorefrontCatalogClient
      initialProducts={initialQueryResult.items}
      initialTotalCount={initialQueryResult.totalCount}
      initialTotalPages={initialQueryResult.totalPages}
      initialPage={initialQueryResult.page}
      initialFacets={initialQueryResult.facets}
      initialDropshippingEnabled={dropshippingEnabled}
      initialQuery={resolvedParams?.q ?? ''}
    />
  );
}
