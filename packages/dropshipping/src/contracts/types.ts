import { z } from 'zod';

export const CurrencyISOSchema = z.enum(['MXN', 'USD']);
export type CurrencyISO = z.infer<typeof CurrencyISOSchema>;

/**
 * R-ARCH-01: Monto monetario entero en centavos (minor units).
 */
export type MoneyCents = number & { readonly __brand: 'MoneyCents' };
export type RoundingMode = 'ceil' | 'half-even' | 'floor';

export const AddressDTOSchema = z.object({
  recipientName: z.string().min(1),
  street: z.string().min(1),
  crossStreets: z.string().optional(),
  exteriorNumber: z.string().min(1),
  interiorNumber: z.string().optional(),
  neighborhood: z.string().min(1),
  city: z.string().min(1),
  state: z.string().min(1),
  postalCode: z.string().regex(/^\d{5}$/, 'El código postal debe tener exactamente 5 dígitos'),
  phone: z.string().min(10),
  countryCode: z.string().length(2).default('MX').optional(),
});

export type AddressDTO = z.infer<typeof AddressDTOSchema>;

export type FulfillmentSourceType =
  | 'LOCAL_WAREHOUSE'
  | 'LOCAL_WORKSHOP'
  | 'DROPSHIP_SUPPLIER';

export type FulfillmentStatus =
  | 'PENDING_ROUTING'
  | 'QUEUED_FOR_SUPPLIER'
  | 'PICKING_LOCAL'
  | 'WAITING_BUILD_BENCH'
  | 'SUPPLIER_ACCEPTED'
  | 'SUPPLIER_FAILED_RETRY'
  | 'REROUTING_BACKUP_SUPPLIER'
  | 'FAILED_REQUIRES_REFUND'
  | 'READY_FOR_PICKUP_OR_COURIER'
  | 'IN_TRANSIT'
  | 'DELIVERED'
  | 'RMA_OPENED';

export interface MasterProductRecord {
  id: string;
  slug?: string | undefined;
  mpn: string;
  brandNormalized: string;
  upc?: string | null | undefined;
  ean?: string | null | undefined;
  name: string;
  category: string;
  isHighRiskCategory?: boolean | undefined;
  competitorPriceCents?: MoneyCents | undefined;
  codigoSat?: string | null | undefined;
}

export interface RawSupplierWarehouseStock {
  warehouseCode: string;
  stock: number;
  promoCostDecimal?: number | null | undefined;
}

export interface RawSupplierProduct {
  supplierId: string;
  supplierSku: string;
  mpn: string;
  brand: string;
  title: string;
  descriptionHtml?: string | undefined;
  category: string;
  upc?: string | null | undefined;
  ean?: string | null | undefined;
  codigoSat?: string | null | undefined;
  imageUrls: string[];
  rawCostDecimal: number;
  currency: CurrencyISO;
  exchangeRate?: number | undefined;
  promoCostDecimal?: number | null | undefined;
  promoValidFrom?: string | undefined;
  promoValidTo?: string | undefined;
  warehouseStocks: RawSupplierWarehouseStock[];
  isHighRiskCategory?: boolean | undefined;
}

export interface NormalizedSupplierOffer {
  supplierId: string;
  supplierSku: string;
  masterProductId: string;
  mpn: string;
  brandNormalized: string;
  upc: string | null;
  ean: string | null;
  codigoSat: string | null;
  sanitizedDescriptionHtml: string;
  validatedImageUrls: string[];
  supplierCostCents: MoneyCents;
  originalCurrency: CurrencyISO;
  exchangeRateUsed: number | null;
  rawStock: number;
  safetyBufferApplied: number;
  publishableStock: number;
  warehouseStocks: Array<{ warehouseCode: string; stock: number }>;
  preferredWarehouseCode: string | null;
  estimatedShippingCents: MoneyCents;
  floorPriceCents: MoneyCents;
  retailPriceCents: MoneyCents;
  projectedMarginBps: number;
  isSellable: boolean;
  updatedAtIso: string;
}

export interface LiveSupplierQuote {
  supplierId: string;
  supplierSku: string;
  warehouseCode: string;
  availableStock: number;
  unitCostCents: MoneyCents;
  originalCurrency: CurrencyISO;
  exchangeRateUsed: number | null;
  estimatedShippingCents: MoneyCents;
  codigoSat: string | null;
  checkedAtIso: string;
  fromCache: boolean;
}

export interface DropshipCheckItem {
  masterProductId: string;
  qty: number;
  preferredSupplierId?: string | undefined;
}

export interface LiveItemVerification {
  masterProductId: string;
  qty: number;
  ok: boolean;
  selectedSupplierId: string | null;
  selectedSupplierSku: string | null;
  selectedWarehouseCode: string | null;
  unitCostCents: MoneyCents | null;
  retailPriceCents: MoneyCents | null;
  floorPriceCents: MoneyCents | null;
  failoverUsed: boolean;
  reason?: string | undefined;
}

export interface LiveVerificationResult {
  allAvailable: boolean;
  items: LiveItemVerification[];
  checkedAtIso: string;
}

export interface PcComponentSpecs {
  category?: string | undefined;
  socket?: string | undefined;
  ramType?: string | undefined;
  ramSlots?: number | undefined;
  ramModules?: number | undefined;
  ramCapacityGb?: number | undefined;
  maxRamCapacityGb?: number | undefined;
  formFactor?: string | undefined;
  supportedFormFactors?: string[] | undefined;
  gpuLengthMm?: number | undefined;
  maxGpuLengthMm?: number | undefined;
  tdpWatts?: number | undefined;
  psuWattage?: number | undefined;
  recommendedPsuWatts?: number | undefined;
  coolerHeightMm?: number | undefined;
  maxCoolerHeightMm?: number | undefined;
  supportedSockets?: string[] | undefined;
}

export interface PcBuildComponentInput {
  masterProductId: string;
  skuName: string;
  qty: number;
  specs: PcComponentSpecs;
}

export interface OrderLineInput {
  orderItemId: string;
  masterProductId: string;
  skuName: string;
  category: string;
  qty: number;
  unitRetailPriceCents: MoneyCents;
  taxBps: number;
  isService?: boolean | undefined;
  buildGroupId?: string | undefined;
  pcSpecs?: PcComponentSpecs | undefined;
}

export interface RoutingCandidateEvaluation {
  sourceType: FulfillmentSourceType;
  supplierId: string | null;
  warehouseCode: string | null;
  landedCostCents: MoneyCents;
  eligible: boolean;
  rejectionReason?: string | undefined;
}

export interface RoutingDecisionSnapshot {
  masterProductId: string;
  chosenSourceType: FulfillmentSourceType;
  chosenSupplierId: string | null;
  chosenWarehouseCode: string | null;
  landedCostCents: MoneyCents;
  estimatedShippingShareCents: MoneyCents;
  slaScore: number;
  rmaRiskBps: number;
  candidatesEvaluated: RoutingCandidateEvaluation[];
  decidedAtIso: string;
}

export interface PlannedFulfillmentItem {
  orderItemId: string;
  masterProductId: string;
  skuName: string;
  qty: number;
  supplierSku: string | null;
  unitCostCents: MoneyCents;
  unitRetailPriceCents: MoneyCents;
  taxCents: MoneyCents;
  originalCurrency: CurrencyISO;
  exchangeRateUsed: number | null;
  codigoSat: string | null;
  routingSnapshot: RoutingDecisionSnapshot;
}

export interface PlannedFulfillmentOrder {
  fulfillmentKey: string;
  sourceType: FulfillmentSourceType;
  supplierId: string | null;
  warehouseCode: string;
  initialStatus: FulfillmentStatus;
  shippingCostCents: MoneyCents;
  items: PlannedFulfillmentItem[];
}

export interface SplitOrderPlanDTO {
  orderId: string;
  totalEstimatedShippingCents: MoneyCents;
  fulfillmentOrders: PlannedFulfillmentOrder[];
  routingDecisions: RoutingDecisionSnapshot[];
  plannedAtIso: string;
}

export interface FulfillmentOrderRecord {
  id: string;
  orderId: string;
  supplierNumericRef: number;
  sourceType: FulfillmentSourceType;
  supplierId: string | null;
  warehouseCode: string | null;
  status: FulfillmentStatus;
  attemptCount: number;
  supplierOrderId: string | null;
  cfdiUuid: string | null;
  shippingAddress: AddressDTO;
  shippingCostCents: MoneyCents;
  linkedRepairTicketId: string | null;
  paymentMode: 'INSTANT_CAPTURED' | 'AUTH_THEN_CAPTURE';
  items: PlannedFulfillmentItem[];
  trackingNumber: string | null;
  carrierName: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface SupplierPurchaseCommand {
  fulfillmentOrderId: string;
  supplierNumericRef: number;
  idempotencyKey: string;
  correlationId: string;
  warehouseCode: string;
  cfdiUse?: string | undefined;
  shippingAddress: AddressDTO;
  autoConfirmOrder: boolean;
  items: Array<{
    masterProductId: string;
    supplierSku: string;
    qty: number;
    expectedUnitCostCents: MoneyCents;
    currency: CurrencyISO;
  }>;
}

export interface SupplierPurchaseAck {
  accepted: boolean;
  supplierOrderId: string;
  confirmed: boolean;
  warehouseCode: string;
  exchangeRateUsed: number | null;
  frozenItems: Array<{
    supplierSku: string;
    confirmedUnitCostCents: MoneyCents;
    currency: CurrencyISO;
  }>;
  rejectionReason?: string | undefined;
  retryable?: boolean | undefined;
  outOfStockSkus?: string[] | undefined;
}

export interface SupplierTrackingUpdate {
  supplierOrderId: string;
  status: 'PENDING' | 'CONFIRMED' | 'IN_TRANSIT' | 'DELIVERED' | 'CANCELLED';
  carrier?: string | undefined;
  trackingNumber?: string | undefined;
  cfdiUuid?: string | null | undefined;
  invoiceNumber?: string | undefined;
  events: Array<{
    occurredAtIso: string;
    status: string;
    description: string;
    location?: string | undefined;
  }>;
}

export interface SupplierRmaCommand {
  supplierOrderId: string;
  supplierSku: string;
  serialNumber: string;
  reason: string;
  correlationId: string;
}

export interface SupplierRmaAck {
  accepted: boolean;
  supplierRmaId: string;
  returnCarrier?: string | undefined;
  returnTrackingNumber?: string | undefined;
  instructions: string;
}

export interface ShippingLabelRequest {
  fulfillmentOrderId: string;
  referenceFolio: string;
  originZip: string;
  destination: AddressDTO;
  preferredCarrier?: 'estafeta' | 'fedex' | 'dhl' | 'paquetexpress' | undefined;
  packages: Array<{
    weightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
  }>;
}

export interface ShippingLabelResult {
  carrier: 'estafeta' | 'fedex' | 'dhl' | 'paquetexpress';
  trackingNumber: string;
  labelPdfBase64: string;
  costCents: MoneyCents;
  currency: CurrencyISO;
}

export interface CatalogSyncSummary {
  supplierId: string;
  correlationId: string;
  processedCount: number;
  matchedCount: number;
  unmatchedCount: number;
  sellableCount: number;
  changedOffersCount: number;
  coalescedRealtimeEvents: number;
  syncedAtIso: string;
}

export interface DispatchResult {
  fulfillmentOrderId: string;
  outcome:
    | 'SUPPLIER_ACCEPTED'
    | 'REROUTED_AND_ACCEPTED'
    | 'RETRY_SCHEDULED'
    | 'PARTIAL_REFUND_TRIGGERED'
    | 'ALREADY_PROCESSED';
  supplierId: string | null;
  supplierOrderId: string | null;
  warehouseCode: string | null;
  refundId?: string | undefined;
  refundedCents?: MoneyCents | undefined;
  message: string;
}

export interface TrackingSyncStats {
  checkedCount: number;
  updatedCount: number;
  deliveredCount: number;
  serialsCapturedCount: number;
  errorsCount: number;
}
