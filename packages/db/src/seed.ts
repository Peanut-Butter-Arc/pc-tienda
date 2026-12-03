import crypto from 'node:crypto';
import type { DbQueryExecutor } from './client.js';

export function deterministicUuid(seedKey: string): string {
  const hash = crypto.createHash('sha256').update(`pc-tienda:seed:${seedKey}`).digest();
  // Format as valid RFC 4122 v4-compatible UUID
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x40;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export const SEED_SUPPLIER_IDS = {
  LOCAL_TIENDA: deterministicUuid('supplier:LOCAL_TIENDA'),
  CT_INTERNACIONAL: deterministicUuid('supplier:CT_INTERNACIONAL'),
  CVA_BACKUP: deterministicUuid('supplier:CVA_BACKUP'),
} as const;

interface SeedProductDef {
  key: string;
  slug: string;
  mpn: string;
  ean: string;
  satCode: string;
  name: string;
  brand: string;
  category:
    | 'CPU'
    | 'MOTHERBOARD'
    | 'RAM'
    | 'GPU'
    | 'STORAGE'
    | 'PSU'
    | 'CASE'
    | 'COOLER'
    | 'SERVICE';
  shortDescription: string;
  specs: Record<string, unknown>;
  tdpWatts: number;
  localStockOnHand: number;
  ctWarehouseCode: string;
  ctCostCents: number;
  ctStockRaw: number;
  cvaCostCents?: number;
  cvaStockRaw?: number;
  retailPriceCents: number;
  warrantyMonths: number;
  weightGrams: number;
}

const SEED_PRODUCTS: SeedProductDef[] = [
  {
    key: 'prod_cpu_7800x3d',
    slug: 'amd-ryzen-7-7800x3d-am5',
    mpn: '100-100000910WOF',
    ean: '0730143314930',
    satCode: '43201503',
    name: 'AMD Ryzen 7 7800X3D 8-Core AM5',
    brand: 'AMD',
    category: 'CPU',
    shortDescription: '8 núcleos, 16 hilos, 96MB caché L3 3D V-Cache para gaming y productividad.',
    specs: { socket: 'AM5', tdpWatts: 120 },
    tdpWatts: 120,
    localStockOnHand: 4,
    ctWarehouseCode: '01A',
    ctCostCents: 615000,
    ctStockRaw: 12,
    cvaCostCents: 628000,
    cvaStockRaw: 7,
    retailPriceCents: 849900,
    warrantyMonths: 36,
    weightGrams: 450,
  },
  {
    key: 'prod_cpu_5700x3d',
    slug: 'amd-ryzen-7-5700x3d-am4',
    mpn: '100-100001503WOF',
    ean: '0730143316002',
    satCode: '43201503',
    name: 'AMD Ryzen 7 5700X3D 8-Core AM4',
    brand: 'AMD',
    category: 'CPU',
    shortDescription: 'Actualización tope AM4 con tecnología 3D V-Cache y soporte DDR4.',
    specs: { socket: 'AM4', tdpWatts: 105 },
    tdpWatts: 105,
    localStockOnHand: 2,
    ctWarehouseCode: '09A',
    ctCostCents: 345000,
    ctStockRaw: 9,
    retailPriceCents: 489900,
    warrantyMonths: 36,
    weightGrams: 400,
  },
  {
    key: 'prod_cpu_14600k',
    slug: 'intel-core-i5-14600k-lga1700',
    mpn: 'BX8071514600K',
    ean: '5032037278584',
    satCode: '43201503',
    name: 'Intel Core i5-14600K 14-Core LGA1700',
    brand: 'Intel',
    category: 'CPU',
    shortDescription: '14 núcleos (6P+8E) hasta 5.3 GHz desbloqueado para creación y gaming.',
    specs: { socket: 'LGA1700', tdpWatts: 125 },
    tdpWatts: 125,
    localStockOnHand: 0,
    ctWarehouseCode: '01A',
    ctCostCents: 445000,
    ctStockRaw: 8,
    cvaCostCents: 459000,
    cvaStockRaw: 5,
    retailPriceCents: 629900,
    warrantyMonths: 36,
    weightGrams: 400,
  },
  {
    key: 'prod_mb_b650_tuf',
    slug: 'asus-tuf-gaming-b650-plus-wifi',
    mpn: '90MB1BY0-M0AAY0',
    ean: '4711081904663',
    satCode: '43201513',
    name: 'ASUS TUF Gaming B650-PLUS WiFi ATX (AM5 / DDR5)',
    brand: 'ASUS',
    category: 'MOTHERBOARD',
    shortDescription: 'Chipset AMD B650 ATX, 4x DDR5, PCIe 5.0 M.2, WiFi 6 y Ethernet 2.5Gb.',
    specs: { socket: 'AM5', chipset: 'B650', formFactor: 'ATX', ramType: 'DDR5', ramSlots: 4 },
    tdpWatts: 0,
    localStockOnHand: 3,
    ctWarehouseCode: '01A',
    ctCostCents: 315000,
    ctStockRaw: 10,
    retailPriceCents: 449900,
    warrantyMonths: 36,
    weightGrams: 1500,
  },
  {
    key: 'prod_mb_b550_msi',
    slug: 'msi-pro-b550m-vc-wifi-am4',
    mpn: 'PRO-B550M-VC-WIFI',
    ean: '4719072971328',
    satCode: '43201513',
    name: 'MSI PRO B550M-VC WiFi Micro-ATX (AM4 / DDR4)',
    brand: 'MSI',
    category: 'MOTHERBOARD',
    shortDescription: 'Plataforma AM4 compacta Micro-ATX con 4 ranuras DDR4 y doble M.2.',
    specs: { socket: 'AM4', chipset: 'B550', formFactor: 'MICRO_ATX', ramType: 'DDR4', ramSlots: 4 },
    tdpWatts: 0,
    localStockOnHand: 2,
    ctWarehouseCode: '09A',
    ctCostCents: 185000,
    ctStockRaw: 14,
    retailPriceCents: 269900,
    warrantyMonths: 36,
    weightGrams: 1100,
  },
  {
    key: 'prod_mb_z790_aorus',
    slug: 'gigabyte-z790-aorus-elite-ax',
    mpn: 'Z790-AORUS-ELITE-AX',
    ean: '4719331849672',
    satCode: '43201513',
    name: 'Gigabyte Z790 AORUS Elite AX ATX (LGA1700 / DDR5)',
    brand: 'Gigabyte',
    category: 'MOTHERBOARD',
    shortDescription: 'VRM robusto 16+1+2 fases para Intel Core 13a/14a Gen y DDR5.',
    specs: { socket: 'LGA1700', chipset: 'Z790', formFactor: 'ATX', ramType: 'DDR5', ramSlots: 4 },
    tdpWatts: 0,
    localStockOnHand: 0,
    ctWarehouseCode: '14A',
    ctCostCents: 389000,
    ctStockRaw: 6,
    retailPriceCents: 549900,
    warrantyMonths: 36,
    weightGrams: 1600,
  },
  {
    key: 'prod_ram_ddr5_32',
    slug: 'kingston-fury-beast-32gb-ddr5-6000',
    mpn: 'KF560C36BBEK2-32',
    ean: '0740617331684',
    satCode: '32101602',
    name: 'Kingston FURY Beast 32GB (2x16GB) DDR5 6000MHz',
    brand: 'Kingston',
    category: 'RAM',
    shortDescription: 'Kit dual-channel DDR5 EXPO/XMP 6000 MT/s CL36.',
    specs: { ramType: 'DDR5', ramModules: 2, ramCapacityGb: 32, ramSpeedMhz: 6000 },
    tdpWatts: 0,
    localStockOnHand: 5,
    ctWarehouseCode: '01A',
    ctCostCents: 162000,
    ctStockRaw: 20,
    retailPriceCents: 234900,
    warrantyMonths: 36,
    weightGrams: 150,
  },
  {
    key: 'prod_ram_ddr4_32',
    slug: 'corsair-vengeance-lpx-32gb-ddr4-3600',
    mpn: 'CMK32GX4M2D3600C18',
    ean: '0840006608554',
    satCode: '32101602',
    name: 'Corsair Vengeance LPX 32GB (2x16GB) DDR4 3600MHz',
    brand: 'Corsair',
    category: 'RAM',
    shortDescription: 'Perfil bajo 3600MHz DDR4 ideal para AM4 y disipadores de doble torre.',
    specs: { ramType: 'DDR4', ramModules: 2, ramCapacityGb: 32, ramSpeedMhz: 3600 },
    tdpWatts: 0,
    localStockOnHand: 6,
    ctWarehouseCode: '09A',
    ctCostCents: 109000,
    ctStockRaw: 16,
    retailPriceCents: 159900,
    warrantyMonths: 36,
    weightGrams: 140,
  },
  {
    key: 'prod_gpu_4070s',
    slug: 'asus-dual-rtx-4070-super-12gb',
    mpn: 'DUAL-RTX4070S-O12G',
    ean: '4711387447321',
    satCode: '43201401',
    name: 'ASUS Dual GeForce RTX 4070 SUPER OC 12GB GDDR6X',
    brand: 'ASUS',
    category: 'GPU',
    shortDescription: 'DLSS 3.5, 267 mm de largo, doble ventilador Axial-tech.',
    specs: { gpuLengthMm: 267, tdpWatts: 220, recommendedPsuWatts: 650, pciePowerConnectors: '1x 16-pin' },
    tdpWatts: 220,
    localStockOnHand: 1,
    ctWarehouseCode: '01A',
    ctCostCents: 1020000,
    ctStockRaw: 6,
    cvaCostCents: 1045000,
    cvaStockRaw: 4,
    retailPriceCents: 1389900,
    warrantyMonths: 36,
    weightGrams: 1400,
  },
  {
    key: 'prod_gpu_4090',
    slug: 'asus-rog-strix-rtx-4090-24gb',
    mpn: 'ROG-STRIX-RTX4090-O24G',
    ean: '4711081939276',
    satCode: '43201401',
    name: 'ASUS ROG Strix GeForce RTX 4090 OC 24GB GDDR6X',
    brand: 'ASUS',
    category: 'GPU',
    shortDescription: 'GPU insignia 358 mm de largo, 450W TDP para 4K/IA local.',
    specs: { gpuLengthMm: 358, tdpWatts: 450, recommendedPsuWatts: 850, pciePowerConnectors: '1x 16-pin' },
    tdpWatts: 450,
    localStockOnHand: 0,
    ctWarehouseCode: '01A',
    ctCostCents: 2950000,
    ctStockRaw: 5,
    retailPriceCents: 3999900,
    warrantyMonths: 36,
    weightGrams: 2700,
  },
  {
    key: 'prod_ssd_990pro',
    slug: 'samsung-990-pro-1tb-nvme',
    mpn: 'MZ-V9P1T0B/AM',
    ean: '8806094214451',
    satCode: '43201830',
    name: 'Samsung 990 PRO 1TB NVMe M.2 PCIe 4.0',
    brand: 'Samsung',
    category: 'STORAGE',
    shortDescription: 'Hasta 7,450 MB/s de lectura secuencial para sistema operativo y juegos.',
    specs: { storageInterface: 'NVME_GEN4', capacityGb: 1000 },
    tdpWatts: 0,
    localStockOnHand: 8,
    ctWarehouseCode: '01A',
    ctCostCents: 155000,
    ctStockRaw: 25,
    retailPriceCents: 224900,
    warrantyMonths: 60,
    weightGrams: 80,
  },
  {
    key: 'prod_psu_850w',
    slug: 'corsair-rm850e-850w-80-plus-gold',
    mpn: 'CP-9020263-NA',
    ean: '0840006655817',
    satCode: '39121004',
    name: 'Corsair RM850e 850W 80+ Gold ATX 3.0 Modular',
    brand: 'Corsair',
    category: 'PSU',
    shortDescription: 'Certificación ATX 3.0 con cable nativo 12VHPWR PCIe 5.0.',
    specs: { psuWattage: 850, psuEfficiency: '80+ Gold' },
    tdpWatts: 0,
    localStockOnHand: 4,
    ctWarehouseCode: '01A',
    ctCostCents: 189000,
    ctStockRaw: 11,
    retailPriceCents: 274900,
    warrantyMonths: 84,
    weightGrams: 2300,
  },
  {
    key: 'prod_psu_450w',
    slug: 'evga-450-br-450w-80-plus-bronze',
    mpn: '100-BR-0450-K1',
    ean: '0843368052881',
    satCode: '39121004',
    name: 'EVGA 450 BR 450W 80+ Bronze',
    brand: 'EVGA',
    category: 'PSU',
    shortDescription: 'Fuente económica de entrada 450W para equipos de oficina o gráficos integrados.',
    specs: { psuWattage: 450, psuEfficiency: '80+ Bronze' },
    tdpWatts: 0,
    localStockOnHand: 5,
    ctWarehouseCode: '09A',
    ctCostCents: 68000,
    ctStockRaw: 15,
    retailPriceCents: 104900,
    warrantyMonths: 36,
    weightGrams: 1800,
  },
  {
    key: 'prod_case_h5',
    slug: 'nzxt-h5-flow-atx-blanco',
    mpn: 'CC-H51FW-01',
    ean: '5056547202471',
    satCode: '43201601',
    name: 'NZXT H5 Flow Mid-Tower ATX (Soporta GPU 365mm)',
    brand: 'NZXT',
    category: 'CASE',
    shortDescription: 'Panel frontal perforado alto flujo, soporta ATX/mATX/ITX y GPUs hasta 365mm.',
    specs: {
      supportedFormFactors: ['ATX', 'MICRO_ATX', 'MINI_ITX'],
      maxGpuLengthMm: 365,
      maxCoolerHeightMm: 165,
    },
    tdpWatts: 0,
    localStockOnHand: 3,
    ctWarehouseCode: '01A',
    ctCostCents: 149000,
    ctStockRaw: 9,
    retailPriceCents: 229900,
    warrantyMonths: 24,
    weightGrams: 7000,
  },
  {
    key: 'prod_case_q300l',
    slug: 'cooler-master-q300l-micro-atx',
    mpn: 'MCB-Q300L-KANN-S00',
    ean: '4719512065594',
    satCode: '43201601',
    name: 'Cooler Master MasterBox Q300L Micro-ATX (GPU máx 300mm)',
    brand: 'Cooler Master',
    category: 'CASE',
    shortDescription: 'Chasis compacto solo Micro-ATX / Mini-ITX, límite GPU 300mm y cooler 159mm.',
    specs: {
      supportedFormFactors: ['MICRO_ATX', 'MINI_ITX'],
      maxGpuLengthMm: 300,
      maxCoolerHeightMm: 159,
    },
    tdpWatts: 0,
    localStockOnHand: 4,
    ctWarehouseCode: '09A',
    ctCostCents: 84000,
    ctStockRaw: 12,
    retailPriceCents: 134900,
    warrantyMonths: 24,
    weightGrams: 4500,
  },
  {
    key: 'prod_cooler_pa120',
    slug: 'thermalright-peerless-assassin-120-se',
    mpn: 'PA120-SE-BLK',
    ean: '0814256004012',
    satCode: '43201619',
    name: 'Thermalright Peerless Assassin 120 SE (155mm)',
    brand: 'Thermalright',
    category: 'COOLER',
    shortDescription: 'Doble torre 6 heatpipes, 155 mm de altura, compatible AM4/AM5/LGA1700.',
    specs: { coolerHeightMm: 155, coolerTdpRatingWatts: 240, supportedSockets: ['AM4', 'AM5', 'LGA1700'] },
    tdpWatts: 0,
    localStockOnHand: 6,
    ctWarehouseCode: '01A',
    ctCostCents: 65000,
    ctStockRaw: 14,
    retailPriceCents: 99900,
    warrantyMonths: 24,
    weightGrams: 900,
  },
  {
    key: 'prod_cooler_nhd15',
    slug: 'noctua-nh-d15-chromax-black',
    mpn: 'NH-D15-CH-BK',
    ean: '9010018000184',
    satCode: '43201619',
    name: 'Noctua NH-D15 Chromax Black (165mm)',
    brand: 'Noctua',
    category: 'COOLER',
    shortDescription: 'Disipador silencioso de alto rendimiento 165 mm para gabinetes amplios.',
    specs: { coolerHeightMm: 165, coolerTdpRatingWatts: 250, supportedSockets: ['AM4', 'AM5', 'LGA1700'] },
    tdpWatts: 0,
    localStockOnHand: 0,
    ctWarehouseCode: '01A',
    ctCostCents: 185000,
    ctStockRaw: 5,
    retailPriceCents: 264900,
    warrantyMonths: 72,
    weightGrams: 1300,
  },
  {
    key: 'prod_service_assembly',
    slug: 'servicio-armado-pc-y-stress-test',
    mpn: 'SRV-LOCAL-PC-ASSEMBLY',
    ean: '7500000000018',
    satCode: '81111800',
    name: 'Servicio de Armado Profesional, Gestión de Cables y Stress Test 24h',
    brand: 'PC Tienda Taller',
    category: 'SERVICE',
    shortDescription: 'Ensamblaje en banco antiestático, actualización BIOS, curvas de ventiladores y reporte térmico.',
    specs: {},
    tdpWatts: 0,
    localStockOnHand: 99,
    ctWarehouseCode: 'LOCAL',
    ctCostCents: 45000,
    ctStockRaw: 0,
    retailPriceCents: 99900,
    warrantyMonths: 3,
    weightGrams: 0,
  },
];

export async function seedInitialCatalogAndFlags(
  executor: DbQueryExecutor,
  options?: { includeDemoProducts?: boolean | undefined }
): Promise<{ suppliersSeeded: number; productsSeeded: number }> {
  const includeDemoProducts = options?.includeDemoProducts ?? true;
  const suppliers = [
    {
      id: SEED_SUPPLIER_IDS.LOCAL_TIENDA,
      code: 'LOCAL_TIENDA',
      name: 'PC Tienda (Sin Stock Físico)',
      adapterType: 'LOCAL',
      priorityRank: 2,
      enabled: includeDemoProducts,
    },
    {
      id: SEED_SUPPLIER_IDS.CT_INTERNACIONAL,
      code: 'CT_INTERNACIONAL',
      name: 'CT Internacional (CT-Connect + FTP)',
      adapterType: 'REST_API',
      priorityRank: 1,
      enabled: true,
    },
    ...(includeDemoProducts
      ? [
          {
            id: SEED_SUPPLIER_IDS.CVA_BACKUP,
            code: 'CVA_BACKUP',
            name: 'CVA Mayorista (Respaldo)',
            adapterType: 'MOCK',
            priorityRank: 3,
            enabled: true,
          },
        ]
      : []),
  ];

  for (const sup of suppliers) {
    await executor.query(
      `INSERT INTO public.suppliers (id, code, name, adapter_type, is_enabled)
       VALUES ($1::uuid, $2::text, $3::text, $4::text, $5::boolean)
       ON CONFLICT (code) DO UPDATE
       SET name = EXCLUDED.name,
           is_enabled = EXCLUDED.is_enabled`,
      [sup.id, sup.code, sup.name, sup.adapterType, sup.enabled]
    );

    await executor.query(
      `INSERT INTO public.supplier_health (supplier_id, circuit_state, failure_count, rejection_rate_bps, priority_rank, sla_score)
       SELECT id, 'CLOSED', 0, 0, $2::integer, 100
       FROM public.suppliers
       WHERE code = $1::text
       ON CONFLICT (supplier_id) DO NOTHING`,
      [sup.code, sup.priorityRank]
    );
  }

  await executor.query(
    `INSERT INTO public.system_runtime_flags (flag_key, flag_value)
     VALUES
       ('dropshipping.enabled', '{"enabled": true}'::jsonb),
       ('dropshipping.safety_buffers', '{"default": 2, "gpu": 3}'::jsonb),
       ('dropshipping.margin_policy', '{"minMarginBps": 800, "targetMarginBps": 1400}'::jsonb)
     ON CONFLICT (flag_key) DO NOTHING`
  );

  await executor.query(
    `INSERT INTO public.system_currency_rates (base_currency, quote_currency, rate_micros, spread_bps, source)
     VALUES ('USD', 'MXN', 19820000, 150, 'SEED_DEFAULT')
     ON CONFLICT (base_currency, quote_currency) DO NOTHING`
  );

  let productsSeeded = 0;

  const productsToSeed = includeDemoProducts
    ? SEED_PRODUCTS
    : SEED_PRODUCTS.filter((p) => p.category === 'SERVICE');

  for (const item of productsToSeed) {
    const prodId = deterministicUuid(item.key);
    const safetyBuffer = item.category === 'GPU' ? 3 : 2;
    const ctAvail = item.category === 'SERVICE' ? 0 : Math.max(0, item.ctStockRaw - safetyBuffer);
    const cvaAvail =
      item.cvaStockRaw !== undefined ? Math.max(0, item.cvaStockRaw - safetyBuffer) : 0;
    const dropshipQty = ctAvail + cvaAvail;
    const isSellable = item.category === 'SERVICE' || item.localStockOnHand > 0 || dropshipQty > 0;

    const insertedProd = await executor.query<{ id: string }>(
      `INSERT INTO public.master_products (
         id, slug, mpn, brand, ean, upc, codigo_sat, name, category,
         short_description, description_sanitized, retail_price_cents, currency,
         dropship_available_qty, is_sellable, is_active, warranty_months, weight_grams
       )
       VALUES (
         $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text, $8::text, $9::text,
         $10::text, $11::text, $12::bigint, 'MXN', $13::integer, $14::boolean, true, $15::integer, $16::integer
       )
       ON CONFLICT (slug) DO UPDATE
       SET name = EXCLUDED.name,
           codigo_sat = EXCLUDED.codigo_sat
       RETURNING id`,
      [
        prodId,
        item.slug,
        item.mpn,
        item.brand,
        item.ean,
        item.ean.slice(0, 12),
        item.satCode,
        item.name,
        item.category,
        item.shortDescription,
        `${item.shortDescription} Garantía directa verificada por número de serie en tienda y fabricante.`,
        item.retailPriceCents,
        dropshipQty,
        isSellable,
        item.warrantyMonths,
        item.weightGrams,
      ]
    );
    const actualProdId = insertedProd.rows[0]?.id ?? prodId;
    productsSeeded += 1;

    await executor.query(
      `INSERT INTO public.pc_component_specs (master_product_id, component_type, specs, tdp_watts)
       VALUES ($1::uuid, $2::text, $3::jsonb, $4::integer)
       ON CONFLICT (master_product_id) DO UPDATE
       SET specs = EXCLUDED.specs,
           tdp_watts = EXCLUDED.tdp_watts`,
      [actualProdId, item.category, JSON.stringify(item.specs), item.tdpWatts]
    );

    await executor.query(
      `INSERT INTO public.local_inventory (master_product_id, stock_on_hand, stock_reserved, reorder_point)
       VALUES ($1::uuid, $2::integer, 0, 2)
       ON CONFLICT (master_product_id) DO NOTHING`,
      [actualProdId, item.localStockOnHand]
    );

    if (item.category !== 'SERVICE') {
      const ctFloor = Math.round(item.ctCostCents * 1.15);
      await executor.query(
        `INSERT INTO public.supplier_offers (
           supplier_id, master_product_id, supplier_sku, warehouse_code,
           cost_cents, currency, raw_stock, safety_buffer, floor_price_cents, retail_price_cents, is_sellable
         )
         SELECT
           s.id, $1::uuid, $2::text, $3::text,
           $4::bigint, 'MXN', $5::integer, $6::integer, $7::bigint, $8::bigint, true
         FROM public.suppliers s
         WHERE s.code = 'CT_INTERNACIONAL'
         ON CONFLICT (supplier_id, supplier_sku, warehouse_code) DO NOTHING`,
        [
          actualProdId,
          item.mpn,
          item.ctWarehouseCode,
          item.ctCostCents,
          item.ctStockRaw,
          safetyBuffer,
          ctFloor,
          item.retailPriceCents,
        ]
      );

      if (item.cvaCostCents !== undefined && item.cvaStockRaw !== undefined) {
        const cvaFloor = Math.round(item.cvaCostCents * 1.15);
        await executor.query(
          `INSERT INTO public.supplier_offers (
             supplier_id, master_product_id, supplier_sku, warehouse_code,
             cost_cents, currency, raw_stock, safety_buffer, floor_price_cents, retail_price_cents, is_sellable
           )
           SELECT
             s.id, $1::uuid, $2::text, 'GDL-01',
             $3::bigint, 'MXN', $4::integer, $5::integer, $6::bigint, $7::bigint, true
           FROM public.suppliers s
           WHERE s.code = 'CVA_BACKUP'
           ON CONFLICT (supplier_id, supplier_sku, warehouse_code) DO NOTHING`,
          [
            actualProdId,
            `CVA-${item.mpn}`,
            item.cvaCostCents,
            item.cvaStockRaw,
            safetyBuffer,
            cvaFloor,
            item.retailPriceCents,
          ]
        );
      }
    }
  }

  return { suppliersSeeded: suppliers.length, productsSeeded };
}
