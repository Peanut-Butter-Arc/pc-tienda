import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import {
  filterAndPaginateCatalog,
  type CatalogQueryParams,
} from '@/lib/ct-catalog-store';
import { getClientIpKey, getRequestCorrelationId, jsonErrorResponse } from '@/lib/http';

export async function GET(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    await bffClient.security.enforceRateLimit(getClientIpKey(req), 'PUBLIC_CATALOG');
    const { products, dropshippingEnabled } = await bffClient.catalog.list();
    const { searchParams } = new URL(req.url);

    const hasFilterParams =
      searchParams.has('page') ||
      searchParams.has('pageSize') ||
      searchParams.has('q') ||
      searchParams.has('category') ||
      searchParams.has('ctSubcategory') ||
      searchParams.has('brand') ||
      searchParams.has('socket') ||
      searchParams.has('ramType') ||
      searchParams.has('formFactor') ||
      searchParams.has('warehouse') ||
      searchParams.has('inStockOnly') ||
      searchParams.has('pcBuilderOnly') ||
      searchParams.has('ids') ||
      searchParams.has('sort');

    // Compatibilidad con suites pequeñas en test o clientes sin query params cuando catálogo <= 120
    if (!hasFilterParams && products.length <= 120) {
      return NextResponse.json({
        products: products.filter((p) => p.category !== 'SERVICE'),
        dropshippingEnabled,
        correlationId,
      });
    }

    const idsRaw = searchParams.get('ids');
    const pageParam = searchParams.get('page');
    const pageSizeParam = searchParams.get('pageSize');
    const sortRaw = searchParams.get('sort') as CatalogQueryParams['sort'] | null;

    const queryResult = filterAndPaginateCatalog(products, {
      ids: idsRaw ? idsRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
      q: searchParams.get('q') ?? undefined,
      category: searchParams.get('category') ?? undefined,
      ctSubcategory: searchParams.get('ctSubcategory') ?? undefined,
      brand: searchParams.get('brand') ?? undefined,
      socket: searchParams.get('socket') ?? undefined,
      ramType: searchParams.get('ramType') ?? undefined,
      formFactor: searchParams.get('formFactor') ?? undefined,
      warehouse: searchParams.get('warehouse') ?? undefined,
      inStockOnly:
        searchParams.get('inStockOnly') === 'false'
          ? false
          : searchParams.get('inStockOnly') === 'true'
            ? true
            : undefined,
      pcBuilderOnly: searchParams.get('pcBuilderOnly') === 'true',
      desktopRamOnly: searchParams.get('desktopRamOnly') === 'true',
      excludeCaseFans: searchParams.get('excludeCaseFans') === 'true',
      excludeExternalStorage: searchParams.get('excludeExternalStorage') === 'true',
      sort: sortRaw ?? undefined,
      page: pageParam ? Number.parseInt(pageParam, 10) || 1 : 1,
      pageSize: pageSizeParam
        ? Number.parseInt(pageSizeParam, 10) || 24
        : searchParams.get('pcBuilderOnly') === 'true'
          ? 500
          : 24,
    });

    return NextResponse.json({
      products: queryResult.items,
      totalCount: queryResult.totalCount,
      page: queryResult.page,
      pageSize: queryResult.pageSize,
      totalPages: queryResult.totalPages,
      facets: queryResult.facets,
      dropshippingEnabled,
      correlationId,
    });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
