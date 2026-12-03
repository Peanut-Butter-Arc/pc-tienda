import fs from 'node:fs';
import path from 'node:path';
import type { CtCatalogSnapshotFile } from '@pc-tienda/dropshipping';
import {
  MasterProductDTO,
  MoneyCents,
  ProductCategory,
} from './contracts';

export * from './ct-catalog-query';

const CATEGORY_ICON_CODE: Record<ProductCategory, string> = {
  CPU: 'CPU',
  MOTHERBOARD: 'MB',
  RAM: 'RAM',
  GPU: 'GPU',
  STORAGE: 'SSD',
  PSU: 'PSU',
  CASE: 'CASE',
  COOLER: 'FAN',
  MONITOR: 'MON',
  LAPTOP: 'LAP',
  PERIPHERAL: 'PERI',
  SERVICE: 'SRV',
};

interface SnapshotCacheHandle {
  filePath: string;
  mtimeMs: number;
  syncedAtIso: string;
  preferredWarehouse: string;
  exchangeRateUsdMxn: number;
  products: MasterProductDTO[];
}

const globalForCtSnap = globalThis as unknown as {
  __pcTiendaCtSnapshotCache?: SnapshotCacheHandle;
};

export function resolveCtCatalogSnapshotPath(): string {
  const override = process.env.CT_CATALOG_SNAPSHOT_PATH?.trim();
  if (override) {
    return path.resolve(override);
  }
  const cwd = process.cwd();
  const webCandidate = path.join(cwd, '.sandbox-data', 'ct-catalog.json');
  if (fs.existsSync(webCandidate)) {
    return webCandidate;
  }
  const monorepoCandidate = path.join(cwd, 'apps', 'web', '.sandbox-data', 'ct-catalog.json');
  if (fs.existsSync(monorepoCandidate)) {
    return monorepoCandidate;
  }
  return webCandidate;
}

export function clearCtSnapshotCache(): void {
  delete globalForCtSnap.__pcTiendaCtSnapshotCache;
}

export function loadRealCtSnapshotProducts(): {
  hasSnapshot: boolean;
  syncedAtIso: string | null;
  preferredWarehouse: string;
  exchangeRateUsdMxn: number;
  products: MasterProductDTO[];
} {
  const filePath = resolveCtCatalogSnapshotPath();
  if (!fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
    return {
      hasSnapshot: false,
      syncedAtIso: null,
      preferredWarehouse: process.env.CT_PREFERRED_WAREHOUSE?.trim() || '27A',
      exchangeRateUsdMxn: 19.82,
      products: [],
    };
  }

  try {
    const stat = fs.statSync(/*turbopackIgnore: true*/ filePath);
    const cached = globalForCtSnap.__pcTiendaCtSnapshotCache;
    if (cached && cached.filePath === filePath && cached.mtimeMs === stat.mtimeMs) {
      return {
        hasSnapshot: true,
        syncedAtIso: cached.syncedAtIso,
        preferredWarehouse: cached.preferredWarehouse,
        exchangeRateUsdMxn: cached.exchangeRateUsdMxn,
        products: cached.products,
      };
    }

    const raw = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ filePath, 'utf8')) as CtCatalogSnapshotFile;
    if (!raw || !Array.isArray(raw.products)) {
      return {
        hasSnapshot: false,
        syncedAtIso: null,
        preferredWarehouse: '27A',
        exchangeRateUsdMxn: 19.82,
        products: [],
      };
    }

    const mapped: MasterProductDTO[] = raw.products.map((p) => ({
      id: p.id,
      slug: p.slug,
      mpn: p.mpn,
      ean: p.ean,
      upc: p.upc,
      satCode: p.satCode,
      name: p.name,
      brand: p.brand,
      category: p.category,
      ctCategory: p.ctCategory,
      ctSubcategory: p.ctSubcategory,
      shortDescription: p.shortDescription,
      descriptionSafe: p.descriptionSafe,
      imageEmojiOrCode: CATEGORY_ICON_CODE[p.category] ?? 'HW',
      imageUrl: p.imageUrl ?? undefined,
      specs: p.specs as MasterProductDTO['specs'],
      localStockOnHand: 0,
      localStockReserved: 0,
      localAvailableQty: 0,
      dropshipAvailableQty: p.dropshipAvailableQty,
      retailPriceCents: p.retailPriceCents as MoneyCents,
      floorPriceCents: p.floorPriceCents as MoneyCents,
      currency: 'MXN',
      isSellable: p.isSellable,
      availabilityStatus: p.availabilityStatus,
      bestFulfillmentSource: p.bestFulfillmentSource,
      warrantyMonths: p.warrantyMonths,
      weightKg: p.weightKg,
      offers: p.offers.map((o) => ({
        ...o,
        costCents: o.costCents as MoneyCents,
        estimatedShippingCents: o.estimatedShippingCents as MoneyCents,
      })),
      updatedAt: p.updatedAt,
    }));

    globalForCtSnap.__pcTiendaCtSnapshotCache = {
      filePath,
      mtimeMs: stat.mtimeMs,
      syncedAtIso: raw.syncedAtIso,
      preferredWarehouse: raw.preferredWarehouse || '27A',
      exchangeRateUsdMxn: raw.exchangeRateUsdMxn || 19.82,
      products: mapped,
    };

    return {
      hasSnapshot: true,
      syncedAtIso: raw.syncedAtIso,
      preferredWarehouse: raw.preferredWarehouse || '27A',
      exchangeRateUsdMxn: raw.exchangeRateUsdMxn || 19.82,
      products: mapped,
    };
  } catch {
    return {
      hasSnapshot: false,
      syncedAtIso: null,
      preferredWarehouse: '27A',
      exchangeRateUsdMxn: 19.82,
      products: [],
    };
  }
}
