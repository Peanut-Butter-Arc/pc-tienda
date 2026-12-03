import { z } from 'zod';
import {
  BasisPointsSchema,
  CurrencyISOSchema,
  MoneyCentsSchema,
  StorefrontCurrencySchema,
} from './money.js';

export const ProductCategorySchema = z.enum([
  'CPU',
  'MOTHERBOARD',
  'RAM',
  'GPU',
  'STORAGE',
  'PSU',
  'CASE',
  'COOLER',
  'MONITOR',
  'LAPTOP',
  'PERIPHERAL',
  'SERVICE',
]);
export type ProductCategory = z.infer<typeof ProductCategorySchema>;

/**
 * Códigos iniciales de proveedor: Inventario Local, CT Internacional y Mock Sandbox,
 * con soporte extensible para futuros mayoristas sin romper contratos.
 */
export const KnownSupplierCodeSchema = z.enum(['local', 'ct_online', 'mock_sandbox']);
export type KnownSupplierCode = z.infer<typeof KnownSupplierCodeSchema>;

export const KNOWN_SUPPLIER_CODES = {
  LOCAL: 'local',
  CT_ONLINE: 'ct_online',
  MOCK_SANDBOX: 'mock_sandbox',
} as const satisfies Record<string, KnownSupplierCode>;

const SUPPLIER_SLUG_REGEX = /^[a-z][a-z0-9_]{1,31}$/;

export const SupplierCodeSchema = z
  .string()
  .regex(SUPPLIER_SLUG_REGEX, 'Código de proveedor debe ser slug lowercase (2-32 chars)')
  .transform((val) => val as SupplierCode);
export type SupplierCode = KnownSupplierCode | (string & {});

export const FormFactorSchema = z.enum(['E_ATX', 'ATX', 'MICRO_ATX', 'MINI_ITX']);
export type FormFactor = z.infer<typeof FormFactorSchema>;

export const RamGenerationSchema = z.enum(['DDR4', 'DDR5']);
export type RamGeneration = z.infer<typeof RamGenerationSchema>;

export const StorageInterfaceSchema = z.enum([
  'NVME_GEN5',
  'NVME_GEN4',
  'NVME_GEN3',
  'SATA_25',
  'SATA_35',
]);
export type StorageInterface = z.infer<typeof StorageInterfaceSchema>;

export const PcSpecsDTOSchema = z.object({
  socket: z.string().min(1).optional(),
  chipset: z.string().min(1).optional(),
  formFactor: FormFactorSchema.optional(),
  supportedFormFactors: z.array(FormFactorSchema).optional(),
  ramType: RamGenerationSchema.optional(),
  ramSlots: z.number().int().positive().optional(),
  ramModules: z.number().int().positive().optional(),
  ramCapacityGb: z.number().int().positive().optional(),
  maxRamCapacityGb: z.number().int().positive().optional(),
  ramSpeedMhz: z.number().int().positive().optional(),
  tdpWatts: z.number().int().nonnegative().optional(),
  gpuLengthMm: z.number().int().positive().optional(),
  pciePowerConnectors: z.string().min(1).optional(),
  requires12Vhpwr: z.boolean().optional(),
  recommendedPsuWatts: z.number().int().positive().optional(),
  psuWattage: z.number().int().positive().optional(),
  psuEfficiency: z.string().min(1).optional(),
  has12Vhpwr: z.boolean().optional(),
  maxGpuLengthMm: z.number().int().positive().optional(),
  maxCoolerHeightMm: z.number().int().positive().optional(),
  coolerHeightMm: z.number().int().positive().optional(),
  radiatorSizeMm: z.number().int().positive().optional(),
  supportedRadiatorSizesMm: z.array(z.number().int().positive()).optional(),
  coolerTdpRatingWatts: z.number().int().positive().optional(),
  supportedSockets: z.array(z.string().min(1)).optional(),
  storageInterface: StorageInterfaceSchema.optional(),
  m2Slots: z.number().int().nonnegative().optional(),
  sataBays: z.number().int().nonnegative().optional(),
  capacityGb: z.number().int().positive().optional(),
  isLaptopRam: z.boolean().optional(),
  isCaseFanOnly: z.boolean().optional(),
  isExternalStorage: z.boolean().optional(),
  gpuChipset: z.string().optional(),
  vramGb: z.number().int().positive().optional(),
  ctSku: z.string().optional(),
  ctCategory: z.string().optional(),
  ctSubcategory: z.string().optional(),
});
export type PcSpecsDTO = z.infer<typeof PcSpecsDTOSchema>;

export const AvailabilityStatusSchema = z.enum([
  'IN_STOCK_LOCAL',
  'IN_STOCK_DROPSHIP',
  'LOW_STOCK',
  'OUT_OF_STOCK',
  'KILL_SWITCHED',
]);
export type AvailabilityStatus = z.infer<typeof AvailabilityStatusSchema>;

/**
 * R-DROP-01: Catálogo maestro desacoplado de las ofertas individuales de proveedores.
 */
export const MasterProductDTOSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  mpn: z.string().min(1),
  brand: z.string().min(1),
  ean: z.string().min(8).max(14).nullable(),
  upc: z.string().min(8).max(14).nullable(),
  satCode: z.string().min(1).nullable(),
  name: z.string().min(1),
  category: ProductCategorySchema,
  shortDescription: z.string(),
  descriptionSafe: z.string(),
  specs: PcSpecsDTOSchema,
  weightKg: z.number().nonnegative().nullable(),
  lengthCm: z.number().nonnegative().nullable(),
  heightCm: z.number().nonnegative().nullable(),
  widthCm: z.number().nonnegative().nullable(),
  warrantyMonths: z.number().int().nonnegative(),
  safetyBuffer: z.number().int().nonnegative(),
  targetMarginBps: BasisPointsSchema,
  minMarginBps: BasisPointsSchema,
  rmaReserveBps: BasisPointsSchema,
  isActive: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type MasterProductDTO = z.infer<typeof MasterProductDTOSchema>;

export const SupplierOfferDTOSchema = z.object({
  id: z.string().min(1),
  supplierId: z.string().min(1),
  supplierCode: SupplierCodeSchema,
  supplierSku: z.string().min(1),
  masterProductId: z.string().min(1),
  warehouseCode: z.string().min(1),
  costCents: MoneyCentsSchema,
  currency: CurrencyISOSchema,
  exchangeRateUsed: z.number().positive().nullable(),
  promoPriceCents: MoneyCentsSchema.nullable(),
  promoStartsAt: z.string().datetime().nullable(),
  promoEndsAt: z.string().datetime().nullable(),
  stockRaw: z.number().int().nonnegative(),
  safetyBuffer: z.number().int().nonnegative(),
  availableStock: z.number().int().nonnegative(),
  estimatedShippingCents: MoneyCentsSchema,
  floorPriceCents: MoneyCentsSchema,
  recommendedRetailCents: MoneyCentsSchema,
  retailCurrency: StorefrontCurrencySchema,
  isSellable: z.boolean(),
  isCircuitOpen: z.boolean().default(false),
  isKillSwitched: z.boolean().default(false),
  satCode: z.string().min(1).nullable(),
  lastSyncedAt: z.string().datetime(),
});
export type SupplierOfferDTO = z.infer<typeof SupplierOfferDTOSchema>;

/**
 * R-DB-04: Canal público Realtime emite ÚNICAMENTE disponibilidad y precio MXN.
 * Zero PII y cero costos internos de mayorista.
 */
export const PublicAvailabilityEventSchema = z.object({
  productId: z.string().min(1),
  slug: z.string().min(1),
  availabilityStatus: AvailabilityStatusSchema,
  localAvailableQty: z.number().int().nonnegative(),
  dropshipAvailableQty: z.number().int().nonnegative(),
  displayPriceCents: MoneyCentsSchema,
  currency: StorefrontCurrencySchema,
  isSellable: z.boolean(),
  updatedAt: z.string().datetime(),
});
export type PublicAvailabilityEvent = z.infer<typeof PublicAvailabilityEventSchema>;

/**
 * R-CT-03: Snapshot de tipo de cambio con colchón cambiario en basis points.
 */
export const ExchangeRateSnapshotSchema = z.object({
  baseCurrency: z.literal('USD'),
  quoteCurrency: StorefrontCurrencySchema,
  rate: z.number().positive(),
  spreadBps: BasisPointsSchema,
  fetchedAt: z.string().datetime(),
});
export type ExchangeRateSnapshot = z.infer<typeof ExchangeRateSnapshotSchema>;
