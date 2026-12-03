import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GET as catalogGet } from '@/app/api/catalog/route';
import type { MasterProductDTO, MoneyCents, PcSpecsDTO, ProductCategory } from '@/lib/contracts';
import {
  buildSuggestedCompatiblePc,
  clearCtSnapshotCache,
  filterAndPaginateCatalog,
  getWarehouseSellableQty,
  loadRealCtSnapshotProducts,
} from '@/lib/ct-catalog-store';
import { validatePcBuildCompatibility } from '@/lib/domain';

function makeProduct(
  id: string,
  category: ProductCategory,
  overrides: {
    name?: string;
    brand?: string;
    priceCents?: number;
    specs?: PcSpecsDTO;
    warehouses?: Array<{ code: string; label: string; qty: number }>;
    isSellable?: boolean;
  } = {},
): MasterProductDTO {
  const warehouses = overrides.warehouses ?? [
    { code: '27A', label: 'CT Oaxaca (27A)', qty: 4 },
  ];
  const totalQty = warehouses.reduce((sum, w) => sum + w.qty, 0);
  const priceCents = (overrides.priceCents ?? 150000) as MoneyCents;
  const nowIso = '2026-12-01T00:00:00.000Z';

  return {
    id,
    slug: id,
    mpn: `MPN-${id.toUpperCase()}`,
    ean: null,
    upc: null,
    satCode: '43201500',
    name: overrides.name ?? `Producto ${id}`,
    brand: overrides.brand ?? 'TESTBRAND',
    category,
    ctCategory: 'Hardware',
    ctSubcategory: category,
    shortDescription: `${category} real CT`,
    descriptionSafe: `${category} real CT`,
    imageEmojiOrCode: category,
    specs: overrides.specs ?? {},
    localStockOnHand: 0,
    localStockReserved: 0,
    localAvailableQty: 0,
    dropshipAvailableQty: totalQty,
    retailPriceCents: priceCents,
    floorPriceCents: Math.round(priceCents * 0.9) as MoneyCents,
    currency: 'MXN',
    isSellable: overrides.isSellable ?? totalQty > 0,
    availabilityStatus: totalQty > 0 ? 'IN_STOCK_DROPSHIP' : 'OUT_OF_STOCK',
    bestFulfillmentSource: totalQty > 0 ? 'DROPSHIP' : 'UNAVAILABLE',
    warrantyMonths: 12,
    weightKg: 1,
    offers: warehouses.map((w, idx) => ({
      offerId: `offer-${id}-${idx}`,
      supplierId: 'sup_ct_internacional',
      supplierCode: 'CT_INTERNACIONAL',
      supplierName: 'CT Internacional',
      supplierSku: `CT-${id.toUpperCase()}`,
      warehouseCode: w.code,
      warehouseLabel: w.label,
      stockRaw: w.qty + 1,
      safetyBuffer: 1,
      availableStock: w.qty,
      costCents: Math.round(priceCents * 0.8) as MoneyCents,
      currency: 'MXN',
      estimatedShippingCents: 18500 as MoneyCents,
      etaDays: w.code === '27A' ? 1 : 3,
      isCircuitOpen: false,
      isKillSwitched: false,
      updatedAt: nowIso,
    })),
    updatedAt: nowIso,
  };
}

describe('ct-catalog-store & filtrado real para PC Builder', () => {
  const tempFiles: string[] = [];
  const origSnapshotEnv = process.env.CT_CATALOG_SNAPSHOT_PATH;

  afterEach(() => {
    clearCtSnapshotCache();
    if (origSnapshotEnv === undefined) {
      delete process.env.CT_CATALOG_SNAPSHOT_PATH;
    } else {
      process.env.CT_CATALOG_SNAPSHOT_PATH = origSnapshotEnv;
    }
    for (const file of tempFiles.splice(0, tempFiles.length)) {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    }
  });

  it('filtra por socket, RAM desktop-only, almacen 27A Oaxaca y excluye ventiladores de gabinete/SSD externo', () => {
    const catalog: MasterProductDTO[] = [
      makeProduct('cpu_am4', 'CPU', {
        name: 'AMD Ryzen 5 5600 AM4',
        specs: { socket: 'AM4', tdpWatts: 65 },
        warehouses: [{ code: '27A', label: 'CT Oaxaca (27A)', qty: 3 }],
      }),
      makeProduct('cpu_am5_gdl', 'CPU', {
        name: 'AMD Ryzen 5 7600 AM5',
        specs: { socket: 'AM5', tdpWatts: 65 },
        warehouses: [{ code: '13A', label: 'CT Guadalajara (13A)', qty: 5 }],
      }),
      makeProduct('ram_ddr4_udimm', 'RAM', {
        name: 'RAM Kingston DDR4 16GB UDIMM Desktop',
        specs: { ramType: 'DDR4', ramSpeedMhz: 3200, capacityGb: 16, isLaptopRam: false },
      }),
      makeProduct('ram_ddr5_sodimm', 'RAM', {
        name: 'RAM Kingston DDR5 16GB SO-DIMM Laptop',
        specs: { ramType: 'DDR5', ramSpeedMhz: 4800, capacityGb: 16, isLaptopRam: true },
      }),
      makeProduct('cooler_torre', 'COOLER', {
        name: 'Disipador CPU Torre AM4/AM5',
        specs: { supportedSockets: ['AM4', 'AM5'], isCaseFanOnly: false },
      }),
      makeProduct('fan_gabinete', 'COOLER', {
        name: 'Ventilador para Gabinete 120mm RGB',
        specs: { isCaseFanOnly: true },
      }),
      makeProduct('ssd_nvme', 'STORAGE', {
        name: 'SSD M.2 NVMe 1TB Interno',
        specs: { storageInterface: 'NVME_GEN4', capacityGb: 1000, isExternalStorage: false },
      }),
      makeProduct('ssd_ext', 'STORAGE', {
        name: 'Disco Duro Externo USB 2TB',
        specs: { storageInterface: 'SATA_25', capacityGb: 2000, isExternalStorage: true },
      }),
    ];

    const oaxacaAm4 = filterAndPaginateCatalog(catalog, {
      warehouse: '27A',
      inStockOnly: true,
      socket: 'AM4',
    });
    expect(oaxacaAm4.items.map((p) => p.id)).toEqual(['cpu_am4', 'cooler_torre']);

    const oaxacaAm4CpuOnly = filterAndPaginateCatalog(catalog, {
      category: 'CPU',
      warehouse: '27A',
      inStockOnly: true,
      socket: 'AM4',
    });
    expect(oaxacaAm4CpuOnly.items.map((p) => p.id)).toEqual(['cpu_am4']);

    const desktopRams = filterAndPaginateCatalog(catalog, {
      category: 'RAM',
      desktopRamOnly: true,
    });
    expect(desktopRams.items.map((p) => p.id)).toEqual(['ram_ddr4_udimm']);

    const cpuCoolers = filterAndPaginateCatalog(catalog, {
      category: 'COOLER',
      excludeCaseFans: true,
    });
    expect(cpuCoolers.items.map((p) => p.id)).toEqual(['cooler_torre']);

    const internalStorage = filterAndPaginateCatalog(catalog, {
      category: 'STORAGE',
      excludeExternalStorage: true,
    });
    expect(internalStorage.items.map((p) => p.id)).toEqual(['ssd_nvme']);

    const byIds = filterAndPaginateCatalog(catalog, {
      ids: ['cpu_am5_gdl', 'ssd_ext'],
      inStockOnly: false,
    });
    expect(byIds.items.map((p) => p.id).sort()).toEqual(['cpu_am5_gdl', 'ssd_ext']);
  });

  it('arma una PC 100% compatible con stock real evitando RAM SO-DIMM de laptop aunque DDR5 desktop no tenga existencia', () => {
    const catalog: MasterProductDTO[] = [
      // Plataforma AM5 más barata pero SOLO existe SO-DIMM DDR5 (laptop)
      makeProduct('cpu_am5', 'CPU', {
        priceCents: 350000,
        specs: { socket: 'AM5', tdpWatts: 65 },
      }),
      makeProduct('mb_am5', 'MOTHERBOARD', {
        priceCents: 220000,
        specs: { socket: 'AM5', ramType: 'DDR5', formFactor: 'MICRO_ATX' },
      }),
      makeProduct('ram_ddr5_laptop', 'RAM', {
        priceCents: 90000,
        specs: { ramType: 'DDR5', capacityGb: 16, isLaptopRam: true },
      }),
      // Plataforma AM4 completa con DDR4 desktop UDIMM real
      makeProduct('cpu_am4', 'CPU', {
        priceCents: 250000,
        specs: { socket: 'AM4', tdpWatts: 65 },
      }),
      makeProduct('mb_am4', 'MOTHERBOARD', {
        priceCents: 180000,
        specs: { socket: 'AM4', ramType: 'DDR4', formFactor: 'MICRO_ATX' },
      }),
      makeProduct('ram_ddr4_desk', 'RAM', {
        priceCents: 75000,
        specs: { ramType: 'DDR4', capacityGb: 16, ramSpeedMhz: 3200, isLaptopRam: false },
      }),
      makeProduct('ssd_1', 'STORAGE', {
        priceCents: 110000,
        specs: { storageInterface: 'NVME_GEN4', capacityGb: 1000, isExternalStorage: false },
      }),
      makeProduct('gpu_1', 'GPU', {
        priceCents: 550000,
        specs: { tdpWatts: 130, recommendedPsuWatts: 550, gpuLengthMm: 240 },
      }),
      makeProduct('psu_1', 'PSU', {
        priceCents: 130000,
        specs: { psuWattage: 650 },
      }),
      makeProduct('case_1', 'CASE', {
        priceCents: 120000,
        specs: { supportedFormFactors: ['ATX', 'MICRO_ATX', 'MINI_ITX'], maxGpuLengthMm: 320 },
      }),
      makeProduct('cooler_1', 'COOLER', {
        priceCents: 55000,
        specs: { supportedSockets: ['AM4', 'AM5'], isCaseFanOnly: false },
      }),
    ];

    const suggestion = buildSuggestedCompatiblePc(catalog, 'AM5');
    expect(suggestion.CPU).toBe('cpu_am4');
    expect(suggestion.MOTHERBOARD).toBe('mb_am4');
    expect(suggestion.RAM).toBe('ram_ddr4_desk');
    expect(suggestion.PSU).toBe('psu_1');

    const byId = new Map(catalog.map((p) => [p.id, p]));
    const picked = Object.values(suggestion)
      .map((id) => (id ? byId.get(id) : undefined))
      .filter((p): p is MasterProductDTO => Boolean(p));

    const compat = validatePcBuildCompatibility(
      picked.map((p) => ({
        productId: p.id,
        name: p.name,
        category: p.category,
        specs: p.specs,
        retailPriceCents: p.retailPriceCents,
      })),
    );
    expect(compat.compatible).toBe(true);
    expect(compat.blockers).toHaveLength(0);
  });

  it('carga snapshot CT con stock fisico local estrictamente en 0 y responde en GET /api/catalog?ids=...', async () => {
    const tmpPath = path.join(os.tmpdir(), `ct-snapshot-test-${Date.now()}.json`);
    tempFiles.push(tmpPath);

    const sampleItem = makeProduct('ct_test_27a', 'CPU', {
      name: 'AMD Ryzen 7 5700X CT',
      specs: { socket: 'AM4', tdpWatts: 65 },
      warehouses: [{ code: '27A', label: 'CT Oaxaca (27A)', qty: 7 }],
    });

    fs.writeFileSync(
      tmpPath,
      JSON.stringify({
        version: 1,
        syncedAtIso: '2026-12-01T12:00:00.000Z',
        source: 'CT_INTERNACIONAL_FTP',
        exchangeRateUsdMxn: 19.82,
        preferredWarehouse: '27A',
        products: [
          {
            ...sampleItem,
            ctSku: 'CPUAMD5700X',
            localStockOnHand: 0,
            localStockReserved: 0,
            localAvailableQty: 0,
          },
        ],
      }),
      'utf8',
    );

    process.env.CT_CATALOG_SNAPSHOT_PATH = tmpPath;
    clearCtSnapshotCache();

    const loaded = loadRealCtSnapshotProducts();
    expect(loaded.hasSnapshot).toBe(true);
    expect(loaded.products).toHaveLength(1);
    const loadedItem = loaded.products[0];
    expect(loadedItem?.localStockOnHand).toBe(0);
    expect(loadedItem?.localStockReserved).toBe(0);
    expect(loadedItem?.localAvailableQty).toBe(0);
    expect(loadedItem ? getWarehouseSellableQty(loadedItem, '27A') : 0).toBe(7);

    const apiRes = await catalogGet(
      new Request('http://localhost:3000/api/catalog?ids=srv_ensamble_pro&inStockOnly=false'),
    );
    expect(apiRes.status).toBe(200);
    const body = (await apiRes.json()) as { products: MasterProductDTO[] };
    expect(Array.isArray(body.products)).toBe(true);
  });
});
