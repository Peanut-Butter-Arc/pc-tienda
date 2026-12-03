import { z } from 'zod';
import { CurrencyISOSchema, MoneyCentsSchema } from './money';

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

export const FormFactorSchema = z.enum(['E_ATX', 'ATX', 'MICRO_ATX', 'MINI_ITX']);
export type FormFactor = z.infer<typeof FormFactorSchema>;

export const RamGenerationSchema = z.enum(['DDR4', 'DDR5']);
export type RamGeneration = z.infer<typeof RamGenerationSchema>;

export const PcSpecsDTOSchema = z.object({
  socket: z.string().optional(),
  chipset: z.string().optional(),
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
  pciePowerConnectors: z.string().optional(),
  recommendedPsuWatts: z.number().int().positive().optional(),
  psuWattage: z.number().int().positive().optional(),
  psuEfficiency: z.string().optional(),
  maxGpuLengthMm: z.number().int().positive().optional(),
  maxCoolerHeightMm: z.number().int().positive().optional(),
  coolerHeightMm: z.number().int().positive().optional(),
  coolerTdpRatingWatts: z.number().int().positive().optional(),
  supportedSockets: z.array(z.string()).optional(),
  storageInterface: z.enum(['NVME_GEN5', 'NVME_GEN4', 'NVME_GEN3', 'SATA_25', 'SATA_35']).optional(),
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

export const SupplierOfferDTOSchema = z.object({
  offerId: z.string(),
  supplierId: z.string(),
  supplierCode: z.enum(['CT_INTERNACIONAL', 'CVA_BACKUP', 'LOCAL_TIENDA']),
  supplierName: z.string(),
  warehouseCode: z.string(),
  warehouseLabel: z.string(),
  supplierSku: z.string(),
  costCents: MoneyCentsSchema,
  currency: CurrencyISOSchema,
  stockRaw: z.number().int().nonnegative(),
  safetyBuffer: z.number().int().nonnegative(),
  availableStock: z.number().int().nonnegative(),
  estimatedShippingCents: MoneyCentsSchema,
  etaDays: z.number().int().positive(),
  isCircuitOpen: z.boolean().default(false),
  isKillSwitched: z.boolean().default(false),
  updatedAt: z.string(),
});
export type SupplierOfferDTO = z.infer<typeof SupplierOfferDTOSchema>;

export const AvailabilityStatusSchema = z.enum([
  'IN_STOCK_LOCAL',
  'IN_STOCK_DROPSHIP',
  'LOW_STOCK',
  'OUT_OF_STOCK',
  'KILL_SWITCHED',
]);
export type AvailabilityStatus = z.infer<typeof AvailabilityStatusSchema>;

export const MasterProductDTOSchema = z.object({
  id: z.string(),
  slug: z.string(),
  mpn: z.string(),
  ean: z.string().nullable(),
  upc: z.string().nullable(),
  satCode: z.string(),
  name: z.string(),
  brand: z.string(),
  category: ProductCategorySchema,
  ctCategory: z.string().optional(),
  ctSubcategory: z.string().optional(),
  shortDescription: z.string(),
  descriptionSafe: z.string(),
  imageEmojiOrCode: z.string(),
  imageUrl: z.string().optional(),
  specs: PcSpecsDTOSchema,
  localStockOnHand: z.number().int().nonnegative(),
  localStockReserved: z.number().int().nonnegative(),
  localAvailableQty: z.number().int().nonnegative(),
  dropshipAvailableQty: z.number().int().nonnegative(),
  retailPriceCents: MoneyCentsSchema,
  floorPriceCents: MoneyCentsSchema,
  currency: CurrencyISOSchema,
  isSellable: z.boolean(),
  availabilityStatus: AvailabilityStatusSchema,
  bestFulfillmentSource: z.enum(['LOCAL', 'DROPSHIP', 'UNAVAILABLE']),
  warrantyMonths: z.number().int().nonnegative(),
  weightKg: z.number().nonnegative(),
  offers: z.array(SupplierOfferDTOSchema),
  updatedAt: z.string(),
});
export type MasterProductDTO = z.infer<typeof MasterProductDTOSchema>;

/**
 * R-DB-04: Canal público Realtime emite ÚNICAMENTE disponibilidad y precio.
 * Cero PII, cero costos internos de proveedor.
 */
export const PublicAvailabilityEventSchema = z.object({
  productId: z.string(),
  slug: z.string(),
  localAvailableQty: z.number().int().nonnegative(),
  dropshipAvailableQty: z.number().int().nonnegative(),
  availabilityStatus: AvailabilityStatusSchema,
  retailPriceCents: MoneyCentsSchema,
  isSellable: z.boolean(),
  updatedAt: z.string(),
});
export type PublicAvailabilityEvent = z.infer<typeof PublicAvailabilityEventSchema>;
