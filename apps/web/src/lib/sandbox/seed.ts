import {
  MasterProductDTO,
  MoneyCents,
  OrderStatusDTO,
  FulfillmentStatusDTO,
  RepairTicketDTO,
  LedgerEntryDTO,
  RmaClaimDTO,
} from '../contracts';
import { calculateSafeRetailPrice, toMoneyCents } from '../domain';

export interface SupplierHealthRecord {
  supplierCode: 'CT_INTERNACIONAL' | 'CVA_BACKUP';
  supplierName: string;
  healthScore: number;
  rejectionRatePct: number;
  avgLatencyMs: number;
  circuitOpen: boolean;
  killSwitchActive: boolean;
  warehouses: Array<{ code: string; label: string; active: boolean }>;
  lastSyncAt: string;
}

export interface SystemRuntimeFlags {
  dropshippingEnabled: boolean;
  defaultSafetyBuffer: number;
  gpuSafetyBuffer: number;
  minMarginBps: number;
  usdToMxnRate: number;
  currencySpreadBps: number;
  simulateSupplierOutage: boolean;
  simulatePriceSpikePct: number;
}

export interface DeadLetterJobRecord {
  id: string;
  topic: 'ORDER_PAID_DISPATCH' | 'SUBORDER_FAILED_REFUND' | 'REPAIR_PART_REQUESTED';
  referenceId: string;
  supplierCode: string;
  attempts: number;
  lastError: string;
  status: 'PENDING_REPLAY' | 'REPLAYED';
  createdAt: string;
  replayedAt: string | null;
}

export interface AuditLogEntry {
  id: string;
  actorId: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  correlationId: string;
  createdAt: string;
}

export interface InventoryReservationRecord {
  id: string;
  orderId: string;
  productId: string;
  quantity: number;
  source: 'LOCAL' | 'DROPSHIP';
  status: 'ACTIVE' | 'COMMITTED' | 'EXPIRED';
  expiresAt: string;
}

export interface SandboxState {
  products: MasterProductDTO[];
  orders: OrderStatusDTO[];
  fulfillmentOrders: FulfillmentStatusDTO[];
  reservations: InventoryReservationRecord[];
  processedWebhookEvents: string[];
  ledgerEntries: LedgerEntryDTO[];
  repairTickets: RepairTicketDTO[];
  repairOtpCodes: Record<string, string>;
  rmaClaims: RmaClaimDTO[];
  serialRegistry?: Array<{
    id: string;
    fulfillmentItemId: string;
    repairTicketId: string | null;
    masterProductId: string | null;
    serialNumber: string;
    sourceType: 'LOCAL' | 'DROPSHIP' | 'WORKSHOP_INSTALLED';
    supplierId: string | null;
    supplierOrderId: string | null;
    supplierSku: string | null;
    warrantyExpiresAtIso: string | null;
    registeredByStaffId: string;
    registeredAtIso: string;
  }>;
  suppliers: SupplierHealthRecord[];
  runtimeFlags: SystemRuntimeFlags;
  dlqJobs: DeadLetterJobRecord[];
  auditLogs: AuditLogEntry[];
  taxProfiles?: Array<{
    id: string;
    customerId: string;
    countryCode: 'MX' | 'US' | 'OTHER';
    taxId: string;
    legalName: string;
    taxRegime: string;
    defaultUsoCfdi: string;
    fiscalPostalCode: string;
    fiscalState: string;
    fiscalEmail: string | null;
    isDefault: boolean;
    isActive: boolean;
    createdAtIso: string;
    updatedAtIso: string;
  }>;
  nextSupplierNumericRef: number;
  nextOrderSeq: number;
}

export const PRODUCT_IMAGE_BY_ID: Record<string, string> = {
  prod_cpu_7800x3d: '/images/products/prod_cpu_7800x3d.webp',
  prod_cpu_5700x3d: '/images/products/prod_cpu_5700x3d.jpg',
  prod_cpu_14600k: '/images/products/prod_cpu_14600k.png',
  prod_mb_b650_tuf: '/images/products/prod_mb_b650_tuf.png',
  prod_mb_b550_msi: '/images/products/prod_mb_b550_msi.webp',
  prod_mb_z790_aorus: '/images/products/prod_mb_z790_aorus.png',
  prod_ram_ddr5_32: '/images/products/prod_ram_ddr5_32.webp',
  prod_ram_ddr4_32: '/images/products/prod_ram_ddr4_32.webp',
  prod_gpu_4070s: '/images/products/prod_gpu_4070s.png',
  prod_gpu_4090: '/images/products/prod_gpu_4090.png',
  prod_ssd_990pro: '/images/products/prod_ssd_990pro.webp',
  prod_psu_850w: '/images/products/prod_psu_850w.webp',
  prod_psu_450w: '/images/products/prod_psu_450w.webp',
  prod_case_h5: '/images/products/prod_case_h5.jpg',
  prod_case_q300l: '/images/products/prod_case_q300l.webp',
  prod_cooler_pa120: '/images/products/prod_cooler_pa120.png',
  prod_cooler_nhd15: '/images/products/prod_cooler_nhd15.jpg',
  prod_mouse_m90: '/images/products/prod_mouse_m90.webp',
  prod_kb_k120: '/images/products/prod_kb_k120.webp',
  prod_kit_stylos: '/images/products/prod_kit_stylos.webp',
  prod_wifi_tplink: '/images/products/prod_wifi_tplink.webp',
  prod_usb_kingston_128: '/images/products/prod_usb_kingston_128.webp',
  prod_ssd_kingston_960: '/images/products/prod_ssd_kingston_960.webp',
};

function buildSeedProduct(params: {
  id: string;
  slug: string;
  mpn: string;
  ean: string;
  satCode: string;
  name: string;
  brand: string;
  category: MasterProductDTO['category'];
  shortDescription: string;
  imageEmojiOrCode: string;
  imageUrl?: string;
  specs: MasterProductDTO['specs'];
  localStockOnHand: number;
  ctWarehouseCode?: string;
  ctWarehouseLabel?: string;
  ctCostCents: number;
  ctStockRaw: number;
  cvaCostCents?: number;
  cvaStockRaw?: number;
  shippingCents?: number;
  warrantyMonths?: number;
  weightKg?: number;
  targetRetailCents?: number;
}): MasterProductDTO {
  const now = '2026-12-01T14:00:00.000Z';
  const safetyBuffer = params.category === 'GPU' ? 3 : 2;
  const ctAvailable = Math.max(0, params.ctStockRaw - safetyBuffer);
  const shippingCents = toMoneyCents(params.shippingCents ?? 18900);
  const pricing = calculateSafeRetailPrice({
    supplierCostCents: toMoneyCents(params.ctCostCents),
    estimatedShippingCents: shippingCents,
    paymentFeeBps: 360,
    paymentFixedFeeCents: toMoneyCents(300),
    taxBps: 1600,
    rmaReserveBps: 200,
    targetMarginBps: 1400,
    minMarginBps: 800,
  });

  const retailPriceCents = params.targetRetailCents
    ? toMoneyCents(Math.max(params.targetRetailCents, pricing.floorPriceCents))
    : pricing.recommendedRetailCents;

  const offers: MasterProductDTO['offers'] = [
    {
      offerId: `off_ct_${params.id}`,
      supplierId: 'sup_ct',
      supplierCode: 'CT_INTERNACIONAL',
      supplierName: 'CT Internacional',
      warehouseCode: params.ctWarehouseCode ?? '01A',
      warehouseLabel: params.ctWarehouseLabel ?? 'CT CDMX (01A)',
      supplierSku: `CT-${params.mpn}`,
      costCents: toMoneyCents(params.ctCostCents),
      currency: 'MXN',
      stockRaw: params.ctStockRaw,
      safetyBuffer,
      availableStock: ctAvailable,
      estimatedShippingCents: shippingCents,
      etaDays: 2,
      isCircuitOpen: false,
      isKillSwitched: false,
      updatedAt: now,
    },
  ];

  if (params.cvaCostCents && params.cvaStockRaw !== undefined) {
    const cvaAvail = Math.max(0, params.cvaStockRaw - safetyBuffer);
    offers.push({
      offerId: `off_cva_${params.id}`,
      supplierId: 'sup_cva',
      supplierCode: 'CVA_BACKUP',
      supplierName: 'CVA Mayorista (Respaldo)',
      warehouseCode: 'GDL-01',
      warehouseLabel: 'CVA Guadalajara (GDL-01)',
      supplierSku: `CVA-${params.mpn}`,
      costCents: toMoneyCents(params.cvaCostCents),
      currency: 'MXN',
      stockRaw: params.cvaStockRaw,
      safetyBuffer,
      availableStock: cvaAvail,
      estimatedShippingCents: toMoneyCents(21900),
      etaDays: 3,
      isCircuitOpen: false,
      isKillSwitched: false,
      updatedAt: now,
    });
  }

  const dropshipAvailableQty = offers.reduce((acc, o) => acc + o.availableStock, 0);
  const localAvailable = params.localStockOnHand;
  const bestFulfillmentSource: MasterProductDTO['bestFulfillmentSource'] =
    localAvailable > 0 ? 'LOCAL' : dropshipAvailableQty > 0 ? 'DROPSHIP' : 'UNAVAILABLE';
  const availabilityStatus: MasterProductDTO['availabilityStatus'] =
    localAvailable > 0
      ? localAvailable <= 2
        ? 'LOW_STOCK'
        : 'IN_STOCK_LOCAL'
      : dropshipAvailableQty > 0
        ? 'IN_STOCK_DROPSHIP'
        : 'OUT_OF_STOCK';

  return {
    id: params.id,
    slug: params.slug,
    mpn: params.mpn,
    ean: params.ean,
    upc: params.ean.slice(0, 12),
    satCode: params.satCode,
    name: params.name,
    brand: params.brand,
    category: params.category,
    shortDescription: params.shortDescription,
    descriptionSafe: `${params.shortDescription} Garantía directa verificada por número de serie en tienda y fabricante.`,
    imageEmojiOrCode: params.imageEmojiOrCode,
    imageUrl: params.imageUrl ?? PRODUCT_IMAGE_BY_ID[params.id],
    specs: params.specs,
    localStockOnHand: params.localStockOnHand,
    localStockReserved: 0,
    localAvailableQty: localAvailable,
    dropshipAvailableQty,
    retailPriceCents,
    floorPriceCents: pricing.floorPriceCents,
    currency: 'MXN',
    isSellable: bestFulfillmentSource !== 'UNAVAILABLE',
    availabilityStatus,
    bestFulfillmentSource,
    warrantyMonths: params.warrantyMonths ?? 36,
    weightKg: params.weightKg ?? 1.2,
    offers,
    updatedAt: now,
  };
}

export function createInitialSandboxState(): SandboxState {
  const now = '2026-12-01T14:30:00.000Z';

  const products: MasterProductDTO[] = [
    buildSeedProduct({
      id: 'prod_cpu_7800x3d',
      slug: 'amd-ryzen-7-7800x3d-am5',
      mpn: '100-100000910WOF',
      ean: '0730143314930',
      satCode: '43201503',
      name: 'AMD Ryzen 7 7800X3D 8-Core AM5',
      brand: 'AMD',
      category: 'CPU',
      shortDescription: '8 núcleos, 16 hilos, 96MB caché L3 3D V-Cache para gaming y productividad.',
      imageEmojiOrCode: 'CPU-AM5',
      specs: { socket: 'AM5', tdpWatts: 120 },
      localStockOnHand: 4,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 615000,
      ctStockRaw: 12,
      cvaCostCents: 628000,
      cvaStockRaw: 7,
      targetRetailCents: 849900,
      weightKg: 0.45,
    }),
    buildSeedProduct({
      id: 'prod_cpu_5700x3d',
      slug: 'amd-ryzen-7-5700x3d-am4',
      mpn: '100-100001503WOF',
      ean: '0730143316002',
      satCode: '43201503',
      name: 'AMD Ryzen 7 5700X3D 8-Core AM4',
      brand: 'AMD',
      category: 'CPU',
      shortDescription: 'Actualización tope AM4 con tecnología 3D V-Cache y soporte DDR4.',
      imageEmojiOrCode: 'CPU-AM4',
      specs: { socket: 'AM4', tdpWatts: 105 },
      localStockOnHand: 2,
      ctWarehouseCode: '09A',
      ctWarehouseLabel: 'CT Guadalajara (09A)',
      ctCostCents: 345000,
      ctStockRaw: 9,
      targetRetailCents: 489900,
      weightKg: 0.4,
    }),
    buildSeedProduct({
      id: 'prod_cpu_14600k',
      slug: 'intel-core-i5-14600k-lga1700',
      mpn: 'BX8071514600K',
      ean: '5032037278584',
      satCode: '43201503',
      name: 'Intel Core i5-14600K 14-Core LGA1700',
      brand: 'Intel',
      category: 'CPU',
      shortDescription: '14 núcleos (6P+8E) hasta 5.3 GHz desbloqueado para creación y gaming.',
      imageEmojiOrCode: 'CPU-1700',
      specs: { socket: 'LGA1700', tdpWatts: 125 },
      localStockOnHand: 0,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 445000,
      ctStockRaw: 8,
      cvaCostCents: 459000,
      cvaStockRaw: 5,
      targetRetailCents: 629900,
      weightKg: 0.4,
    }),
    buildSeedProduct({
      id: 'prod_mb_b650_tuf',
      slug: 'asus-tuf-gaming-b650-plus-wifi',
      mpn: '90MB1BY0-M0AAY0',
      ean: '4711081904663',
      satCode: '43201513',
      name: 'ASUS TUF Gaming B650-PLUS WiFi ATX (AM5 / DDR5)',
      brand: 'ASUS',
      category: 'MOTHERBOARD',
      shortDescription: 'Chipset AMD B650 ATX, 4x DDR5, PCIe 5.0 M.2, WiFi 6 y Ethernet 2.5Gb.',
      imageEmojiOrCode: 'MB-AM5',
      specs: {
        socket: 'AM5',
        chipset: 'B650',
        formFactor: 'ATX',
        ramType: 'DDR5',
        ramSlots: 4,
      },
      localStockOnHand: 3,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 315000,
      ctStockRaw: 10,
      targetRetailCents: 449900,
      weightKg: 1.5,
    }),
    buildSeedProduct({
      id: 'prod_mb_b550_msi',
      slug: 'msi-pro-b550m-vc-wifi-am4',
      mpn: 'PRO-B550M-VC-WIFI',
      ean: '4719072971328',
      satCode: '43201513',
      name: 'MSI PRO B550M-VC WiFi Micro-ATX (AM4 / DDR4)',
      brand: 'MSI',
      category: 'MOTHERBOARD',
      shortDescription: 'Plataforma AM4 compacta Micro-ATX con 4 ranuras DDR4 y doble M.2.',
      imageEmojiOrCode: 'MB-AM4',
      specs: {
        socket: 'AM4',
        chipset: 'B550',
        formFactor: 'MICRO_ATX',
        ramType: 'DDR4',
        ramSlots: 4,
      },
      localStockOnHand: 2,
      ctWarehouseCode: '09A',
      ctWarehouseLabel: 'CT Guadalajara (09A)',
      ctCostCents: 185000,
      ctStockRaw: 14,
      targetRetailCents: 269900,
      weightKg: 1.1,
    }),
    buildSeedProduct({
      id: 'prod_mb_z790_aorus',
      slug: 'gigabyte-z790-aorus-elite-ax',
      mpn: 'Z790-AORUS-ELITE-AX',
      ean: '4719331849672',
      satCode: '43201513',
      name: 'Gigabyte Z790 AORUS Elite AX ATX (LGA1700 / DDR5)',
      brand: 'Gigabyte',
      category: 'MOTHERBOARD',
      shortDescription: 'VRM robusto 16+1+2 fases para Intel Core 13a/14a Gen y DDR5.',
      imageEmojiOrCode: 'MB-1700',
      specs: {
        socket: 'LGA1700',
        chipset: 'Z790',
        formFactor: 'ATX',
        ramType: 'DDR5',
        ramSlots: 4,
      },
      localStockOnHand: 0,
      ctWarehouseCode: '14A',
      ctWarehouseLabel: 'CT Monterrey (14A)',
      ctCostCents: 389000,
      ctStockRaw: 6,
      targetRetailCents: 549900,
      weightKg: 1.6,
    }),
    buildSeedProduct({
      id: 'prod_ram_ddr5_32',
      slug: 'kingston-fury-beast-32gb-ddr5-6000',
      mpn: 'KF560C36BBEK2-32',
      ean: '0740617331684',
      satCode: '32101602',
      name: 'Kingston FURY Beast 32GB (2x16GB) DDR5 6000MHz',
      brand: 'Kingston',
      category: 'RAM',
      shortDescription: 'Kit dual-channel DDR5 EXPO/XMP 6000 MT/s CL36.',
      imageEmojiOrCode: 'RAM-DDR5',
      specs: { ramType: 'DDR5', ramModules: 2, ramCapacityGb: 32, ramSpeedMhz: 6000 },
      localStockOnHand: 5,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 162000,
      ctStockRaw: 20,
      targetRetailCents: 234900,
      weightKg: 0.15,
    }),
    buildSeedProduct({
      id: 'prod_ram_ddr4_32',
      slug: 'corsair-vengeance-lpx-32gb-ddr4-3600',
      mpn: 'CMK32GX4M2D3600C18',
      ean: '0840006608554',
      satCode: '32101602',
      name: 'Corsair Vengeance LPX 32GB (2x16GB) DDR4 3600MHz',
      brand: 'Corsair',
      category: 'RAM',
      shortDescription: 'Perfil bajo 3600MHz DDR4 ideal para AM4 y disipadores de doble torre.',
      imageEmojiOrCode: 'RAM-DDR4',
      specs: { ramType: 'DDR4', ramModules: 2, ramCapacityGb: 32, ramSpeedMhz: 3600 },
      localStockOnHand: 6,
      ctWarehouseCode: '09A',
      ctWarehouseLabel: 'CT Guadalajara (09A)',
      ctCostCents: 109000,
      ctStockRaw: 16,
      targetRetailCents: 159900,
      weightKg: 0.14,
    }),
    buildSeedProduct({
      id: 'prod_gpu_4070s',
      slug: 'asus-dual-rtx-4070-super-12gb',
      mpn: 'DUAL-RTX4070S-O12G',
      ean: '4711387447321',
      satCode: '43201401',
      name: 'ASUS Dual GeForce RTX 4070 SUPER OC 12GB GDDR6X',
      brand: 'ASUS',
      category: 'GPU',
      shortDescription: 'DLSS 3.5, 267 mm de largo, doble ventilador Axial-tech. Última pieza en tienda.',
      imageEmojiOrCode: 'GPU-4070S',
      specs: { gpuLengthMm: 267, tdpWatts: 220, recommendedPsuWatts: 650, pciePowerConnectors: '1x 16-pin' },
      localStockOnHand: 1,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 1020000,
      ctStockRaw: 6,
      cvaCostCents: 1045000,
      cvaStockRaw: 4,
      shippingCents: 24900,
      targetRetailCents: 1389900,
      weightKg: 1.4,
    }),
    buildSeedProduct({
      id: 'prod_gpu_4090',
      slug: 'asus-rog-strix-rtx-4090-24gb',
      mpn: 'ROG-STRIX-RTX4090-O24G',
      ean: '4711081939276',
      satCode: '43201401',
      name: 'ASUS ROG Strix GeForce RTX 4090 OC 24GB GDDR6X',
      brand: 'ASUS',
      category: 'GPU',
      shortDescription: 'GPU insignia 358 mm de largo, 450W TDP para 4K/IA local.',
      imageEmojiOrCode: 'GPU-4090',
      specs: { gpuLengthMm: 358, tdpWatts: 450, recommendedPsuWatts: 850, pciePowerConnectors: '1x 16-pin' },
      localStockOnHand: 0,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 2950000,
      ctStockRaw: 5,
      shippingCents: 35000,
      targetRetailCents: 3999900,
      weightKg: 2.7,
    }),
    buildSeedProduct({
      id: 'prod_ssd_990pro',
      slug: 'samsung-990-pro-1tb-nvme',
      mpn: 'MZ-V9P1T0B/AM',
      ean: '8806094214451',
      satCode: '43201830',
      name: 'Samsung 990 PRO 1TB NVMe M.2 PCIe 4.0',
      brand: 'Samsung',
      category: 'STORAGE',
      shortDescription: 'Hasta 7,450 MB/s de lectura secuencial para sistema operativo y juegos.',
      imageEmojiOrCode: 'SSD-GEN4',
      specs: { storageInterface: 'NVME_GEN4', capacityGb: 1000 },
      localStockOnHand: 8,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 155000,
      ctStockRaw: 25,
      targetRetailCents: 224900,
      weightKg: 0.08,
    }),
    buildSeedProduct({
      id: 'prod_psu_850w',
      slug: 'corsair-rm850e-850w-80-plus-gold',
      mpn: 'CP-9020263-NA',
      ean: '0840006655817',
      satCode: '39121004',
      name: 'Corsair RM850e 850W 80+ Gold ATX 3.0 Modular',
      brand: 'Corsair',
      category: 'PSU',
      shortDescription: 'Certificación ATX 3.0 con cable nativo 12VHPWR PCIe 5.0.',
      imageEmojiOrCode: 'PSU-850W',
      specs: { psuWattage: 850, psuEfficiency: '80+ Gold' },
      localStockOnHand: 4,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 189000,
      ctStockRaw: 11,
      shippingCents: 22000,
      targetRetailCents: 274900,
      weightKg: 2.3,
    }),
    buildSeedProduct({
      id: 'prod_psu_450w',
      slug: 'evga-450-br-450w-80-plus-bronze',
      mpn: '100-BR-0450-K1',
      ean: '0843368052881',
      satCode: '39121004',
      name: 'EVGA 450 BR 450W 80+ Bronze',
      brand: 'EVGA',
      category: 'PSU',
      shortDescription: 'Fuente económica de entrada 450W para equipos de oficina o gráficos integrados.',
      imageEmojiOrCode: 'PSU-450W',
      specs: { psuWattage: 450, psuEfficiency: '80+ Bronze' },
      localStockOnHand: 5,
      ctWarehouseCode: '09A',
      ctWarehouseLabel: 'CT Guadalajara (09A)',
      ctCostCents: 68000,
      ctStockRaw: 15,
      targetRetailCents: 104900,
      weightKg: 1.8,
    }),
    buildSeedProduct({
      id: 'prod_case_h5',
      slug: 'nzxt-h5-flow-atx-blanco',
      mpn: 'CC-H51FW-01',
      ean: '5056547202471',
      satCode: '43201601',
      name: 'NZXT H5 Flow Mid-Tower ATX (Soporta GPU 365mm)',
      brand: 'NZXT',
      category: 'CASE',
      shortDescription: 'Panel frontal perforado alto flujo, soporta ATX/mATX/ITX y GPUs hasta 365mm.',
      imageEmojiOrCode: 'CASE-ATX',
      specs: {
        supportedFormFactors: ['ATX', 'MICRO_ATX', 'MINI_ITX'],
        maxGpuLengthMm: 365,
        maxCoolerHeightMm: 165,
      },
      localStockOnHand: 3,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 149000,
      ctStockRaw: 9,
      shippingCents: 29900,
      targetRetailCents: 229900,
      weightKg: 7.0,
    }),
    buildSeedProduct({
      id: 'prod_case_q300l',
      slug: 'cooler-master-q300l-micro-atx',
      mpn: 'MCB-Q300L-KANN-S00',
      ean: '4719512065594',
      satCode: '43201601',
      name: 'Cooler Master MasterBox Q300L Micro-ATX (GPU máx 300mm)',
      brand: 'Cooler Master',
      category: 'CASE',
      shortDescription: 'Chasis compacto solo Micro-ATX / Mini-ITX, límite GPU 300mm y cooler 159mm.',
      imageEmojiOrCode: 'CASE-MATX',
      specs: {
        supportedFormFactors: ['MICRO_ATX', 'MINI_ITX'],
        maxGpuLengthMm: 300,
        maxCoolerHeightMm: 159,
      },
      localStockOnHand: 4,
      ctWarehouseCode: '09A',
      ctWarehouseLabel: 'CT Guadalajara (09A)',
      ctCostCents: 84000,
      ctStockRaw: 12,
      shippingCents: 24900,
      targetRetailCents: 134900,
      weightKg: 4.5,
    }),
    buildSeedProduct({
      id: 'prod_cooler_pa120',
      slug: 'thermalright-peerless-assassin-120-se',
      mpn: 'PA120-SE-BLK',
      ean: '0814256004012',
      satCode: '43201619',
      name: 'Thermalright Peerless Assassin 120 SE (155mm)',
      brand: 'Thermalright',
      category: 'COOLER',
      shortDescription: 'Doble torre 6 heatpipes, 155 mm de altura, compatible AM4/AM5/LGA1700.',
      imageEmojiOrCode: 'CLR-155',
      specs: {
        coolerHeightMm: 155,
        coolerTdpRatingWatts: 240,
        supportedSockets: ['AM4', 'AM5', 'LGA1700'],
      },
      localStockOnHand: 6,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 65000,
      ctStockRaw: 14,
      targetRetailCents: 99900,
      weightKg: 0.9,
    }),
    buildSeedProduct({
      id: 'prod_cooler_nhd15',
      slug: 'noctua-nh-d15-chromax-black',
      mpn: 'NH-D15-CH-BK',
      ean: '9010018000184',
      satCode: '43201619',
      name: 'Noctua NH-D15 Chromax Black (165mm)',
      brand: 'Noctua',
      category: 'COOLER',
      shortDescription: 'Disipador silencioso de alto rendimiento 165 mm para gabinetes amplios.',
      imageEmojiOrCode: 'CLR-165',
      specs: {
        coolerHeightMm: 165,
        coolerTdpRatingWatts: 250,
        supportedSockets: ['AM4', 'AM5', 'LGA1700'],
      },
      localStockOnHand: 0,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 185000,
      ctStockRaw: 5,
      targetRetailCents: 264900,
      weightKg: 1.3,
    }),
    buildSeedProduct({
      id: 'prod_mouse_m90',
      slug: 'logitech-m90-mouse-optico-usb',
      mpn: '910-001793',
      ean: '0097855068651',
      satCode: '43211708',
      name: 'Mouse Óptico Logitech M90 USB Cableado',
      brand: 'Logitech',
      category: 'PERIPHERAL',
      shortDescription: 'Sensor óptico de 1000 DPI de precisión plug-and-play para oficina, estudio y hogar.',
      imageEmojiOrCode: 'MSE-M90',
      specs: {},
      localStockOnHand: 18,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 8500,
      ctStockRaw: 40,
      shippingCents: 0,
      targetRetailCents: 11500,
      weightKg: 0.12,
    }),
    buildSeedProduct({
      id: 'prod_kb_k120',
      slug: 'logitech-k120-teclado-usb',
      mpn: '920-004422',
      ean: '0097855089243',
      satCode: '43211706',
      name: 'Teclado USB Logitech K120 Resistente a Salpicaduras',
      brand: 'Logitech',
      category: 'PERIPHERAL',
      shortDescription: 'Teclado de tamaño completo con teclado numérico, teclas silenciosas y diseño duradero.',
      imageEmojiOrCode: 'KB-K120',
      specs: {},
      localStockOnHand: 14,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 16500,
      ctStockRaw: 35,
      shippingCents: 0,
      targetRetailCents: 22900,
      weightKg: 0.55,
    }),
    buildSeedProduct({
      id: 'prod_kit_stylos',
      slug: 'kit-teclado-mouse-stylos-usb',
      mpn: 'STPKC1B',
      ean: '7501483123456',
      satCode: '43211706',
      name: 'Kit Teclado y Mouse Stylos USB Español',
      brand: 'Stylos',
      category: 'PERIPHERAL',
      shortDescription: 'Combo de teclado en español con tecla Ñ y mouse óptico listo para conectar por USB.',
      imageEmojiOrCode: 'KIT-STYLOS',
      specs: {},
      localStockOnHand: 10,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 19500,
      ctStockRaw: 25,
      shippingCents: 0,
      targetRetailCents: 26900,
      weightKg: 0.65,
    }),
    buildSeedProduct({
      id: 'prod_wifi_tplink',
      slug: 'tp-link-tl-wn725n-adaptador-wifi-nano',
      mpn: 'TL-WN725N',
      ean: '6935364050719',
      satCode: '43222608',
      name: 'Adaptador Wi-Fi USB Nano TP-Link TL-WN725N 150Mbps',
      brand: 'TP-Link',
      category: 'PERIPHERAL',
      shortDescription: 'Mini adaptador inalámbrico N 150Mbps ultracompacto ideal para laptop y PC de escritorio.',
      imageEmojiOrCode: 'WIFI-NANO',
      specs: {},
      localStockOnHand: 12,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 13500,
      ctStockRaw: 30,
      shippingCents: 0,
      targetRetailCents: 18900,
      weightKg: 0.05,
    }),
    buildSeedProduct({
      id: 'prod_usb_kingston_128',
      slug: 'kingston-datatraveler-exodia-128gb-usb',
      mpn: 'DTX/128GB',
      ean: '0740617309829',
      satCode: '43202010',
      name: 'Memoria USB Kingston DataTraveler Exodia 128GB USB 3.2',
      brand: 'Kingston',
      category: 'STORAGE',
      shortDescription: 'Almacenamiento portátil rápido USB 3.2 Gen 1 con llavero práctico para documentos y respaldos.',
      imageEmojiOrCode: 'USB-128G',
      specs: { capacityGb: 128 },
      localStockOnHand: 22,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 14500,
      ctStockRaw: 45,
      shippingCents: 0,
      targetRetailCents: 19900,
      weightKg: 0.03,
    }),
    buildSeedProduct({
      id: 'prod_ssd_kingston_960',
      slug: 'kingston-a400-960gb-sata-ssd',
      mpn: 'SA400S37/960G',
      ean: '0740617263466',
      satCode: '43201830',
      name: 'SSD Kingston A400 960GB SATA 3 2.5"',
      brand: 'Kingston',
      category: 'STORAGE',
      shortDescription: 'Unidad de estado sólido 10x más rápida que un disco duro tradicional para acelerar tu equipo.',
      imageEmojiOrCode: 'SSD-960G',
      specs: { storageInterface: 'SATA_25', capacityGb: 960 },
      localStockOnHand: 7,
      ctWarehouseCode: '01A',
      ctWarehouseLabel: 'CT CDMX (01A)',
      ctCostCents: 89000,
      ctStockRaw: 18,
      shippingCents: 0,
      targetRetailCents: 119900,
      weightKg: 0.09,
    }),
    buildSeedProduct({
      id: 'prod_service_assembly',
      slug: 'servicio-armado-pc-y-stress-test',
      mpn: 'SRV-LOCAL-PC-ASSEMBLY',
      ean: '7500000000018',
      satCode: '81111800',
      name: 'Servicio de Armado Profesional, Gestión de Cables y Stress Test 24h',
      brand: 'PC Tienda Taller',
      category: 'SERVICE',
      shortDescription: 'Ensamblaje en banco antiestático, actualización BIOS, curvas de ventiladores y reporte térmico.',
      imageEmojiOrCode: 'SRV-TALLER',
      specs: {},
      localStockOnHand: 99,
      ctWarehouseCode: 'LOCAL',
      ctWarehouseLabel: 'Taller Local Tienda',
      ctCostCents: 45000,
      ctStockRaw: 99,
      shippingCents: 0,
      targetRetailCents: 149900,
      warrantyMonths: 12,
      weightKg: 0,
    }),
  ];

  const orders: OrderStatusDTO[] = [
    {
      id: 'ord_demo_104',
      orderNumber: 'ORD-2026-0104',
      customerId: 'usr_cliente_a',
      status: 'FULFILLMENT_IN_PROGRESS',
      paymentStatus: 'captured',
      gateway: 'stripe',
      paymentMethodKind: 'card',
      fraudRiskScore: 10,
      fraudRiskLevel: 'LOW',
      fraudTriggeredRules: [],
      subtotalCents: toMoneyCents(2239800),
      shippingTotalCents: toMoneyCents(24900),
      taxTotalCents: toMoneyCents(312397),
      totalCents: toMoneyCents(2264700),
      currency: 'MXN',
      reservationExpiresAt: now,
      shippingCityState: 'Benito Juárez, CDMX (CP 03100)',
      createdAt: '2026-12-01T11:15:00.000Z',
      updatedAt: now,
    },
    {
      id: 'ord_demo_105',
      orderNumber: 'ORD-2026-0105',
      customerId: 'usr_cliente_b',
      status: 'MANUAL_FRAUD_REVIEW',
      paymentStatus: 'authorized',
      gateway: 'stripe',
      paymentMethodKind: 'card',
      fraudRiskScore: 75,
      fraudRiskLevel: 'HIGH',
      fraudTriggeredRules: [
        'HIGH_TICKET_FIRST_ORDER_BILLING_MISMATCH',
        'MULTIPLE_ACCOUNTS_SAME_ADDRESS_24H',
      ],
      subtotalCents: toMoneyCents(3999900),
      shippingTotalCents: toMoneyCents(35000),
      taxTotalCents: toMoneyCents(556538),
      totalCents: toMoneyCents(4034900),
      currency: 'MXN',
      reservationExpiresAt: now,
      shippingCityState: 'Zapopan, Jalisco (CP 45050)',
      createdAt: '2026-12-01T13:20:00.000Z',
      updatedAt: now,
    },
  ];

  const fulfillmentOrders: FulfillmentStatusDTO[] = [
    {
      id: 'ful_demo_104_a',
      orderId: 'ord_demo_104',
      sourceType: 'LOCAL_WAREHOUSE',
      supplierCode: 'LOCAL_TIENDA',
      warehouseCode: 'TIENDA-CDMX',
      warehouseLabel: 'Bodega Tienda Local',
      supplierNumericRef: null,
      supplierOrderFolio: null,
      status: 'READY_FOR_PICKUP_OR_COURIER',
      shippingCostCents: toMoneyCents(0),
      carrier: 'Entrega Mostrador / Mensajería Local',
      trackingNumber: 'LOC-CDMX-4401',
      etaLabel: 'Hoy mismo / 24h',
      linkedRepairTicketId: null,
      items: [
        {
          id: 'fi_104_1',
          productId: 'prod_cpu_7800x3d',
          productName: 'AMD Ryzen 7 7800X3D 8-Core AM5',
          mpn: '100-100000910WOF',
          quantity: 1,
          unitRetailCents: toMoneyCents(849900),
          supplierSkuSnapshot: 'LOCAL-7800X3D',
          serialNumbers: ['SN-AMD-992014881'],
        },
      ],
      updatedAt: now,
    },
    {
      id: 'ful_demo_104_b',
      orderId: 'ord_demo_104',
      sourceType: 'DROPSHIP_SUPPLIER',
      supplierCode: 'CT_INTERNACIONAL',
      warehouseCode: '01A',
      warehouseLabel: 'CT CDMX (01A)',
      supplierNumericRef: 10042,
      supplierOrderFolio: 'W01-004821',
      status: 'IN_TRANSIT',
      shippingCostCents: toMoneyCents(24900),
      carrier: 'Estafeta Terrestre',
      trackingNumber: 'EST805599201122',
      etaLabel: '2 días hábiles',
      linkedRepairTicketId: null,
      items: [
        {
          id: 'fi_104_2',
          productId: 'prod_gpu_4070s',
          productName: 'ASUS Dual GeForce RTX 4070 SUPER OC 12GB GDDR6X',
          mpn: 'DUAL-RTX4070S-O12G',
          quantity: 1,
          unitRetailCents: toMoneyCents(1389900),
          supplierSkuSnapshot: 'CT-DUAL-RTX4070S-O12G',
          serialNumbers: ['SN-ASUS-4070S-77102'],
        },
      ],
      updatedAt: now,
    },
    {
      id: 'ful_demo_105_a',
      orderId: 'ord_demo_105',
      sourceType: 'DROPSHIP_SUPPLIER',
      supplierCode: 'CT_INTERNACIONAL',
      warehouseCode: '01A',
      warehouseLabel: 'CT CDMX (01A)',
      supplierNumericRef: 10043,
      supplierOrderFolio: null,
      status: 'PENDING_ROUTING',
      shippingCostCents: toMoneyCents(35000),
      carrier: null,
      trackingNumber: null,
      etaLabel: 'En espera de validación antifraude',
      linkedRepairTicketId: null,
      items: [
        {
          id: 'fi_105_1',
          productId: 'prod_gpu_4090',
          productName: 'ASUS ROG Strix GeForce RTX 4090 OC 24GB GDDR6X',
          mpn: 'ROG-STRIX-RTX4090-O24G',
          quantity: 1,
          unitRetailCents: toMoneyCents(3999900),
          supplierSkuSnapshot: 'CT-ROG-STRIX-RTX4090-O24G',
          serialNumbers: [],
        },
      ],
      updatedAt: now,
    },
  ];

  const repairTickets: RepairTicketDTO[] = [
    {
      id: 'tkt_rep_8841',
      trackingCode: 'REP-8841',
      customerId: 'usr_cliente_a',
      customerAlias: 'Carlos M. (Cliente A)',
      deviceType: 'LAPTOP',
      deviceModel: 'ASUS ROG Zephyrus G14 (GA402)',
      reportedIssue: 'Sobrecalentamiento a 96°C y ruido metálico en ventilador derecho de GPU.',
      capturedSerials: ['SN-ROG-G14-8829104', 'SN-NVME-SM991-0021'],
      intakeChecklist: [
        { item: 'Chasis y bisagras sin fisuras', passed: true },
        { item: 'Pantalla sin píxeles muertos ni rayones', passed: true },
        { item: 'Cargador original 240W incluido', passed: true },
        { item: 'Prueba de encendido inicial', passed: true },
      ],
      intakeMedia: [
        {
          id: 'med_1',
          label: 'Vista superior y pantalla encendida',
          capturedAt: '2026-12-01T10:05:00.000Z',
          sha256Hash: '8a4f2d9c1b0e73...91f2',
          previewTone: 'blue',
        },
        {
          id: 'med_2',
          label: 'Etiqueta de serie inferior y puertos',
          capturedAt: '2026-12-01T10:06:00.000Z',
          sha256Hash: '3e91c4a07d2f18...44a8',
          previewTone: 'slate',
        },
      ],
      status: 'QUOTED_AWAITING_APPROVAL',
      assignedTechnician: 'Ing. Sofía Hernández',
      linkedFulfillmentOrderId: null,
      quotes: [
        {
          id: 'qte_8841_v1',
          version: 1,
          status: 'PENDING_APPROVAL',
          lines: [
            {
              id: 'ql_1',
              lineType: 'PART_DROPSHIP',
              description: 'Módulo Ventilador OEM GPU + Disipador (Pedido directo CT CDMX 01A)',
              productId: 'prod_cooler_pa120',
              quantity: 1,
              unitPriceCents: toMoneyCents(99900),
              taxCents: toMoneyCents(15984),
              lineTotalCents: toMoneyCents(115884),
              warrantyDays: 365,
            },
            {
              id: 'ql_2',
              lineType: 'PART_LOCAL',
              description: 'Aplicación Metal Líquido / Pasta PTM7950 Bodega Local',
              productId: null,
              quantity: 1,
              unitPriceCents: toMoneyCents(28000),
              taxCents: toMoneyCents(4480),
              lineTotalCents: toMoneyCents(32480),
              warrantyDays: 90,
            },
            {
              id: 'ql_3',
              lineType: 'LABOR',
              description: 'Mano de obra: Desarme, limpieza ultrasónica, montaje y stress test 4h',
              productId: null,
              quantity: 1,
              unitPriceCents: toMoneyCents(75000),
              taxCents: toMoneyCents(12000),
              lineTotalCents: toMoneyCents(87000),
              warrantyDays: 90,
            },
          ],
          partsSubtotalCents: toMoneyCents(127900),
          laborSubtotalCents: toMoneyCents(75000),
          taxTotalCents: toMoneyCents(32464),
          totalCents: toMoneyCents(235364),
          currency: 'MXN',
          createdByTechnician: 'Ing. Sofía Hernández',
          approvedAt: null,
          createdAt: '2026-12-01T12:10:00.000Z',
        },
      ],
      qaNotes: null,
      timeline: [
        {
          status: 'CHECKED_IN',
          note: 'Equipo recibido con 2 fotografías firmadas y checklist completo (R-REP-01).',
          at: '2026-12-01T10:08:00.000Z',
          actorRole: 'technician',
        },
        {
          status: 'DIAGNOSING',
          note: 'Rodamiento de fan derecho bloqueado; throttling térmico detectado a los 40s.',
          at: '2026-12-01T11:20:00.000Z',
          actorRole: 'technician',
        },
        {
          status: 'QUOTED_AWAITING_APPROVAL',
          note: 'Cotización v1 enviada. Requiere aprobación OTP del cliente (R-REP-02).',
          at: '2026-12-01T12:10:00.000Z',
          actorRole: 'technician',
        },
      ],
      createdAt: '2026-12-01T10:05:00.000Z',
      updatedAt: '2026-12-01T12:10:00.000Z',
    },
    {
      id: 'tkt_rep_8842',
      trackingCode: 'REP-8842',
      customerId: 'usr_cliente_b',
      customerAlias: 'Ana L. (Cliente B)',
      deviceType: 'DESKTOP_PC',
      deviceModel: 'Workstation Ryzen 9 + RTX 4080',
      reportedIssue: 'No da video tras corte de luz; LED VGA encendido en motherboard.',
      capturedSerials: ['SN-WS-2026-5510'],
      intakeChecklist: [
        { item: 'Cristal templado lateral íntegro', passed: true },
        { item: 'GPU sujeta sin flexión PCIe', passed: true },
        { item: 'Sin olor a quemado en fuente', passed: true },
      ],
      intakeMedia: [
        {
          id: 'med_3',
          label: 'Interior torre y cableado PCIe',
          capturedAt: '2026-12-01T13:00:00.000Z',
          sha256Hash: '7c12a8b19f3d20...10b4',
          previewTone: 'amber',
        },
        {
          id: 'med_4',
          label: 'Panel trasero I/O y fuente',
          capturedAt: '2026-12-01T13:01:00.000Z',
          sha256Hash: '1d08e2f66a90b1...87c3',
          previewTone: 'emerald',
        },
      ],
      status: 'DIAGNOSING',
      assignedTechnician: 'Ing. Mateo Ruiz',
      linkedFulfillmentOrderId: null,
      quotes: [],
      qaNotes: null,
      timeline: [
        {
          status: 'CHECKED_IN',
          note: 'Ingreso verificado con evidencia fotográfica.',
          at: '2026-12-01T13:02:00.000Z',
          actorRole: 'technician',
        },
        {
          status: 'DIAGNOSING',
          note: 'Pruebas en banco de voltajes de riel +12V y CMOS.',
          at: '2026-12-01T13:30:00.000Z',
          actorRole: 'technician',
        },
      ],
      createdAt: '2026-12-01T13:00:00.000Z',
      updatedAt: '2026-12-01T13:30:00.000Z',
    },
  ];

  const suppliers: SupplierHealthRecord[] = [
    {
      supplierCode: 'CT_INTERNACIONAL',
      supplierName: 'CT Internacional (API-CONNECT 1.0.11)',
      healthScore: 98,
      rejectionRatePct: 1.1,
      avgLatencyMs: 420,
      circuitOpen: false,
      killSwitchActive: false,
      warehouses: [
        { code: '01A', label: '01A — CDMX Matriz', active: true },
        { code: '09A', label: '09A — Guadalajara', active: true },
        { code: '14A', label: '14A — Monterrey', active: true },
      ],
      lastSyncAt: now,
    },
    {
      supplierCode: 'CVA_BACKUP',
      supplierName: 'CVA Mayorista (Respaldo)',
      healthScore: 95,
      rejectionRatePct: 2.4,
      avgLatencyMs: 680,
      circuitOpen: false,
      killSwitchActive: false,
      warehouses: [{ code: 'GDL-01', label: 'GDL-01 — Guadalajara Hub', active: true }],
      lastSyncAt: now,
    },
  ];

  const dlqJobs: DeadLetterJobRecord[] = [
    {
      id: 'dlq_ct_0098',
      topic: 'ORDER_PAID_DISPATCH',
      referenceId: 'ORD-2026-0098',
      supplierCode: 'CT_INTERNACIONAL',
      attempts: 5,
      lastError: 'HTTP 503 Maintenance Window en POST /pedido (sandbox.ctonline.mx)',
      status: 'PENDING_REPLAY',
      createdAt: '2026-12-01T08:40:00.000Z',
      replayedAt: null,
    },
  ];

  return {
    products,
    orders,
    fulfillmentOrders,
    reservations: [],
    processedWebhookEvents: ['stripe:evt_seed_104'],
    ledgerEntries: [
      {
        id: 'le_seed_104_1',
        transactionId: 'ltx_seed_104',
        referenceType: 'ORDER_PAYMENT',
        referenceId: 'ord_demo_104',
        accountCode: 'CASH_CLEARING',
        direction: 'DEBIT',
        amountCents: 2264700 as unknown as LedgerEntryDTO['amountCents'],
        currency: 'MXN',
        createdAt: '2026-12-01T11:15:30.000Z',
      },
      {
        id: 'le_seed_104_2',
        transactionId: 'ltx_seed_104',
        referenceType: 'ORDER_PAYMENT',
        referenceId: 'ord_demo_104',
        accountCode: 'REVENUE_HARDWARE',
        direction: 'CREDIT',
        amountCents: 1952303 as unknown as LedgerEntryDTO['amountCents'],
        currency: 'MXN',
        createdAt: '2026-12-01T11:15:30.000Z',
      },
      {
        id: 'le_seed_104_3',
        transactionId: 'ltx_seed_104',
        referenceType: 'ORDER_PAYMENT',
        referenceId: 'ord_demo_104',
        accountCode: 'TAX_PAYABLE_IVA',
        direction: 'CREDIT',
        amountCents: 312397 as unknown as LedgerEntryDTO['amountCents'],
        currency: 'MXN',
        createdAt: '2026-12-01T11:15:30.000Z',
      },
    ],
    repairTickets,
    repairOtpCodes: {
      tkt_rep_8841: '482910',
    },
    rmaClaims: [],
    suppliers,
    runtimeFlags: {
      dropshippingEnabled: true,
      defaultSafetyBuffer: 2,
      gpuSafetyBuffer: 3,
      minMarginBps: 800,
      usdToMxnRate: 18.65,
      currencySpreadBps: 150,
      simulateSupplierOutage: false,
      simulatePriceSpikePct: 0,
    },
    dlqJobs,
    auditLogs: [
      {
        id: 'aud_seed_1',
        actorId: 'usr_admin_1',
        actorRole: 'admin',
        action: 'SYSTEM_BOOT_SANDBOX',
        entityType: 'system',
        entityId: 'sandbox',
        summary: 'Estado sandbox inicializado con catálogo CT Internacional (MXN) y 2 tickets de taller.',
        correlationId: 'seed-0001',
        createdAt: now,
      },
    ],
    taxProfiles: [
      {
        id: 'taxprof_cliente_a_1',
        customerId: 'usr_cliente_a',
        countryCode: 'MX',
        taxId: 'MEGC9204151B2',
        legalName: 'CARLOS MENDOZA GARCIA',
        taxRegime: '612',
        defaultUsoCfdi: 'G01',
        fiscalPostalCode: '03230',
        fiscalState: 'CDMX',
        fiscalEmail: 'carlos@ejemplo.mx',
        isDefault: true,
        isActive: true,
        createdAtIso: now,
        updatedAtIso: now,
      },
    ],
    nextSupplierNumericRef: 10044,
    nextOrderSeq: 106,
  };
}
