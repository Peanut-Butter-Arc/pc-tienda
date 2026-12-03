import {
  MasterProductDTO,
  ProductCategory,
} from './contracts';
import { validatePcBuildCompatibility } from './domain';

export const PC_BUILDER_CATEGORIES: ReadonlyArray<ProductCategory> = [
  'CPU',
  'MOTHERBOARD',
  'RAM',
  'GPU',
  'STORAGE',
  'PSU',
  'CASE',
  'COOLER',
];

const PC_BUILDER_SET = new Set<ProductCategory>(PC_BUILDER_CATEGORIES);

export interface CatalogQueryParams {
  ids?: string[] | undefined;
  q?: string | undefined;
  category?: string | undefined;
  ctSubcategory?: string | undefined;
  brand?: string | undefined;
  socket?: string | undefined;
  ramType?: string | undefined;
  formFactor?: string | undefined;
  warehouse?: string | undefined;
  inStockOnly?: boolean | undefined;
  pcBuilderOnly?: boolean | undefined;
  desktopRamOnly?: boolean | undefined;
  excludeCaseFans?: boolean | undefined;
  excludeExternalStorage?: boolean | undefined;
  sort?: 'featured' | 'price_asc' | 'price_desc' | 'stock_desc' | 'name_asc' | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export interface CatalogFacetsDTO {
  brands: string[];
  sockets: string[];
  ramTypes: string[];
  ctSubcategories: Array<{ label: string; count: number }>;
  totalCatalogCount: number;
  totalSellableCount: number;
  oaxacaSellableCount: number;
  pcBuilderSellableCount: number;
  syncedAtIso: string | null;
  preferredWarehouse: string;
}

export interface CatalogQueryResult {
  items: MasterProductDTO[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  facets: CatalogFacetsDTO;
}

function resolveDefaultPreferredWarehouse(metaPreferred?: string): string {
  const envWh =
    typeof process !== 'undefined' && process.env ? process.env.CT_PREFERRED_WAREHOUSE : undefined;
  return (metaPreferred ?? envWh ?? '27A').trim().toUpperCase();
}

export function getWarehouseSellableQty(
  product: MasterProductDTO,
  warehouseCode: string,
): number {
  const upper = warehouseCode.trim().toUpperCase();
  return product.offers
    .filter((o) => o.warehouseCode.toUpperCase() === upper && !o.isCircuitOpen && !o.isKillSwitched)
    .reduce((sum, o) => sum + o.availableStock, 0);
}

export function computeCatalogFacets(
  products: readonly MasterProductDTO[],
  meta?: { syncedAtIso?: string | null; preferredWarehouse?: string },
): CatalogFacetsDTO {
  const preferredWh = resolveDefaultPreferredWarehouse(meta?.preferredWarehouse);
  const brandSet = new Set<string>();
  const socketSet = new Set<string>();
  const ramTypeSet = new Set<string>();
  const subcatCounts = new Map<string, number>();

  let totalCatalogCount = 0;
  let totalSellableCount = 0;
  let oaxacaSellableCount = 0;
  let pcBuilderSellableCount = 0;

  for (const p of products) {
    if (p.category === 'SERVICE') continue;
    totalCatalogCount += 1;
    if (p.isSellable) {
      totalSellableCount += 1;
      if (PC_BUILDER_SET.has(p.category)) {
        pcBuilderSellableCount += 1;
      }
      if (getWarehouseSellableQty(p, preferredWh) > 0) {
        oaxacaSellableCount += 1;
      }
    }
    if (p.brand) brandSet.add(p.brand);
    if (p.specs.socket) socketSet.add(p.specs.socket);
    if (p.specs.ramType) ramTypeSet.add(p.specs.ramType);
    const subLabel = p.ctSubcategory ?? p.specs.ctSubcategory;
    if (subLabel) {
      subcatCounts.set(subLabel, (subcatCounts.get(subLabel) ?? 0) + 1);
    }
  }

  return {
    brands: Array.from(brandSet).sort((a, b) => a.localeCompare(b, 'es')),
    sockets: Array.from(socketSet).sort(),
    ramTypes: Array.from(ramTypeSet).sort(),
    ctSubcategories: Array.from(subcatCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([label, count]) => ({ label, count })),
    totalCatalogCount,
    totalSellableCount,
    oaxacaSellableCount,
    pcBuilderSellableCount,
    syncedAtIso: meta?.syncedAtIso ?? null,
    preferredWarehouse: preferredWh,
  };
}

export function filterAndPaginateCatalog(
  allProducts: readonly MasterProductDTO[],
  params: CatalogQueryParams,
  meta?: { syncedAtIso?: string | null; preferredWarehouse?: string },
): CatalogQueryResult {
  const preferredWh = resolveDefaultPreferredWarehouse(meta?.preferredWarehouse);

  const hardwareOnly = allProducts.filter((p) => p.category !== 'SERVICE');
  const facets = computeCatalogFacets(hardwareOnly, {
    syncedAtIso: meta?.syncedAtIso,
    preferredWarehouse: preferredWh,
  });

  if (params.ids && params.ids.length > 0) {
    const idSet = new Set(params.ids);
    const matched = allProducts.filter((p) => idSet.has(p.id));
    return {
      items: matched,
      totalCount: matched.length,
      page: 1,
      pageSize: Math.max(1, matched.length),
      totalPages: 1,
      facets,
    };
  }

  const q = params.q?.trim().toLowerCase() ?? '';
  const categoryFilter = params.category?.trim().toUpperCase() ?? 'ALL';
  const subFilter = params.ctSubcategory?.trim().toLowerCase() ?? '';
  const brandFilter = params.brand?.trim().toUpperCase() ?? '';
  const socketFilter = params.socket?.trim().toUpperCase() ?? '';
  const ramFilter = params.ramType?.trim().toUpperCase() ?? '';
  const formFilter = params.formFactor?.trim().toUpperCase() ?? '';
  const whFilter = params.warehouse?.trim().toUpperCase() ?? '';
  const inStockOnly = params.inStockOnly ?? true;

  const filtered = hardwareOnly.filter((p) => {
    if (params.pcBuilderOnly && !PC_BUILDER_SET.has(p.category)) return false;
    if (params.desktopRamOnly && p.category === 'RAM' && p.specs.isLaptopRam) return false;
    if (params.excludeCaseFans && p.category === 'COOLER' && p.specs.isCaseFanOnly) return false;
    if (params.excludeExternalStorage && p.category === 'STORAGE' && p.specs.isExternalStorage) {
      return false;
    }

    if (inStockOnly && !p.isSellable) return false;
    if (categoryFilter && categoryFilter !== 'ALL') {
      if (categoryFilter === 'PC_PARTS') {
        if (!PC_BUILDER_SET.has(p.category)) return false;
      } else if (p.category !== categoryFilter) {
        return false;
      }
    }
    if (subFilter) {
      const sub = (p.ctSubcategory ?? p.specs.ctSubcategory ?? '').toLowerCase();
      if (sub !== subFilter) return false;
    }
    if (brandFilter && brandFilter !== 'ALL' && p.brand.toUpperCase() !== brandFilter) {
      return false;
    }
    if (socketFilter && socketFilter !== 'ALL') {
      const hasSocket =
        p.specs.socket?.toUpperCase() === socketFilter ||
        Boolean(p.specs.supportedSockets?.some((s) => s.toUpperCase() === socketFilter));
      if (!hasSocket) return false;
    }
    if (ramFilter && ramFilter !== 'ALL' && p.specs.ramType?.toUpperCase() !== ramFilter) {
      return false;
    }
    if (formFilter && formFilter !== 'ALL') {
      const matchesForm =
        p.specs.formFactor?.toUpperCase() === formFilter ||
        Boolean(p.specs.supportedFormFactors?.some((ff) => ff.toUpperCase() === formFilter));
      if (!matchesForm) return false;
    }
    if (whFilter && whFilter !== 'ALL') {
      if (getWarehouseSellableQty(p, whFilter) <= 0) return false;
    }
    if (q) {
      const ctSku = (p.specs.ctSku ?? '').toLowerCase();
      const hit =
        p.name.toLowerCase().includes(q) ||
        p.mpn.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q) ||
        ctSku.includes(q) ||
        p.shortDescription.toLowerCase().includes(q);
      if (!hit) return false;
    }
    return true;
  });

  const sortMode = params.sort ?? 'featured';
  filtered.sort((a, b) => {
    if (sortMode === 'price_asc') return a.retailPriceCents - b.retailPriceCents;
    if (sortMode === 'price_desc') return b.retailPriceCents - a.retailPriceCents;
    if (sortMode === 'stock_desc') {
      return b.dropshipAvailableQty - a.dropshipAvailableQty || a.retailPriceCents - b.retailPriceCents;
    }
    if (sortMode === 'name_asc') return a.name.localeCompare(b.name, 'es');

    const aOax = getWarehouseSellableQty(a, preferredWh) > 0 ? 1 : 0;
    const bOax = getWarehouseSellableQty(b, preferredWh) > 0 ? 1 : 0;
    if (aOax !== bOax) return bOax - aOax;
    const aPc = PC_BUILDER_SET.has(a.category) ? 1 : 0;
    const bPc = PC_BUILDER_SET.has(b.category) ? 1 : 0;
    if (aPc !== bPc) return bPc - aPc;
    return a.retailPriceCents - b.retailPriceCents;
  });

  const pageSize = Math.min(Math.max(1, params.pageSize ?? 24), 500);
  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const page = Math.min(Math.max(1, params.page ?? 1), totalPages);
  const start = (page - 1) * pageSize;

  return {
    items: filtered.slice(start, start + pageSize),
    totalCount,
    page,
    pageSize,
    totalPages,
    facets,
  };
}

/**
 * Arma dinámicamente una configuración 100% compatible usando SOLO piezas reales de CT con stock vendible.
 */
export function buildSuggestedCompatiblePc(
  products: readonly MasterProductDTO[],
  preferredSocket?: string,
): Partial<Record<ProductCategory, string>> {
  const sellable = products.filter((p) => p.isSellable && p.dropshipAvailableQty > 0);
  const cpus = sellable
    .filter((p) => p.category === 'CPU' && p.specs.socket)
    .sort((a, b) => a.retailPriceCents - b.retailPriceCents);
  const motherboards = sellable
    .filter((p) => p.category === 'MOTHERBOARD' && p.specs.socket)
    .sort((a, b) => a.retailPriceCents - b.retailPriceCents);
  const desktopRams = sellable
    .filter((p) => p.category === 'RAM' && !p.specs.isLaptopRam && p.specs.ramType)
    .sort((a, b) => a.retailPriceCents - b.retailPriceCents);
  const storages = sellable
    .filter((p) => p.category === 'STORAGE' && !p.specs.isExternalStorage)
    .sort((a, b) => a.retailPriceCents - b.retailPriceCents);
  const psus = sellable
    .filter((p) => p.category === 'PSU' && (p.specs.psuWattage ?? 0) >= 450)
    .sort((a, b) => a.retailPriceCents - b.retailPriceCents);
  const cases = sellable
    .filter((p) => p.category === 'CASE')
    .sort((a, b) => a.retailPriceCents - b.retailPriceCents);
  const gpus = sellable
    .filter((p) => p.category === 'GPU')
    .sort((a, b) => a.retailPriceCents - b.retailPriceCents);
  const coolers = sellable
    .filter((p) => p.category === 'COOLER' && !p.specs.isCaseFanOnly)
    .sort((a, b) => a.retailPriceCents - b.retailPriceCents);

  const orderedCpus = preferredSocket
    ? [...cpus.filter((c) => c.specs.socket === preferredSocket), ...cpus]
    : cpus;

  for (const cpu of orderedCpus) {
    const mb = motherboards.find(
      (m) =>
        m.specs.socket === cpu.specs.socket &&
        (!m.specs.ramType || desktopRams.some((r) => r.specs.ramType === m.specs.ramType)),
    );
    if (!mb) continue;

    const ram = desktopRams.find(
      (r) => !mb.specs.ramType || r.specs.ramType === mb.specs.ramType,
    );
    const storage = storages[0];
    const pcCase = cases.find(
      (c) =>
        !mb.specs.formFactor ||
        !c.specs.supportedFormFactors ||
        c.specs.supportedFormFactors.includes(mb.specs.formFactor),
    );
    if (!ram || !storage || !pcCase) continue;

    const gpu = gpus[0];
    const cooler = coolers.find(
      (co) =>
        !co.specs.supportedSockets ||
        (cpu.specs.socket ? co.specs.supportedSockets.includes(cpu.specs.socket) : true),
    );
    const neededWatts = (cpu.specs.tdpWatts ?? 65) + (gpu?.specs.tdpWatts ?? 0) + 75;
    const minPsu = Math.max(neededWatts, gpu?.specs.recommendedPsuWatts ?? 450);
    const psu =
      psus.find((p) => (p.specs.psuWattage ?? 0) >= minPsu) ??
      psus.find((p) => (p.specs.psuWattage ?? 0) >= neededWatts);
    if (!psu) continue;

    const candidateList = [
      cpu,
      mb,
      ram,
      storage,
      psu,
      pcCase,
      ...(gpu ? [gpu] : []),
      ...(cooler ? [cooler] : []),
    ];
    const check = validatePcBuildCompatibility(
      candidateList.map((p) => ({
        productId: p.id,
        name: p.name,
        category: p.category,
        specs: p.specs,
        retailPriceCents: p.retailPriceCents,
      })),
    );

    if (check.compatible) {
      const selected: Partial<Record<ProductCategory, string>> = {
        CPU: cpu.id,
        MOTHERBOARD: mb.id,
        RAM: ram.id,
        STORAGE: storage.id,
        PSU: psu.id,
        CASE: pcCase.id,
      };
      if (gpu) selected.GPU = gpu.id;
      if (cooler) selected.COOLER = cooler.id;
      return selected;
    }
  }

  return {};
}
