import { z } from 'zod';
import {
  PcSpecsDTOSchema,
  ProductCategorySchema,
  SupplierCodeSchema,
} from './catalog.js';
import {
  IdempotencyKeySchema,
  MoneyCentsSchema,
  StorefrontCurrencySchema,
} from './money.js';

/**
 * R-ARCH-03: El cliente únicamente envía SKU/productId y cantidad.
 * Precios, descuentos, envío e impuestos se calculan autoritativamente en servidor.
 */
export const CartItemInputSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().min(1).max(20),
  buildGroupId: z.string().min(1).optional(),
});
export type CartItemInput = z.infer<typeof CartItemInputSchema>;

export const PcBuildComponentInputSchema = z.object({
  productId: z.string().min(1),
  name: z.string().min(1),
  category: ProductCategorySchema,
  specs: PcSpecsDTOSchema,
  retailPriceCents: MoneyCentsSchema.optional(),
});
export type PcBuildComponentInput = z.infer<typeof PcBuildComponentInputSchema>;

export const PcBuildCartInputSchema = z.object({
  components: z.array(PcBuildComponentInputSchema).min(1, 'Selecciona al menos un componente'),
  includeAssembly: z.boolean().default(false),
  buildGroupId: z.string().min(1).optional(),
});
export type PcBuildCartInput = z.infer<typeof PcBuildCartInputSchema>;

export const CompatibilityIssueSchema = z.object({
  code: z.string().min(1),
  severity: z.literal('BLOCKER'),
  categories: z.array(z.string().min(1)).min(1),
  message: z.string().min(1),
});
export type CompatibilityIssue = z.infer<typeof CompatibilityIssueSchema>;

export const CompatibilityWarningSchema = z.object({
  code: z.string().min(1),
  severity: z.literal('WARNING'),
  categories: z.array(z.string().min(1)).min(1),
  message: z.string().min(1),
});
export type CompatibilityWarning = z.infer<typeof CompatibilityWarningSchema>;

export const CompatibilityReportSchema = z.object({
  compatible: z.boolean(),
  blockers: z.array(CompatibilityIssueSchema),
  warnings: z.array(CompatibilityWarningSchema),
  estimatedPeakWattage: z.number().int().nonnegative(),
  recommendedPsuWattage: z.number().int().nonnegative(),
});
export type CompatibilityReport = z.infer<typeof CompatibilityReportSchema>;

/**
 * Dirección de entrega México (R-CT: código postal siempre string de 5 dígitos para preservar ceros iniciales).
 */
export const AddressDTOSchema = z.object({
  fullName: z.string().min(3, 'Nombre completo requerido'),
  phone: z.string().regex(/^\d{10}$/, 'Teléfono a 10 dígitos requerido'),
  street: z.string().min(3, 'Calle requerida'),
  extNumber: z.string().min(1, 'Número exterior requerido'),
  intNumber: z.string().default(''),
  neighborhood: z.string().min(2, 'Colonia requerida'),
  city: z.string().min(2, 'Ciudad o alcaldía requerida'),
  state: z.string().min(2, 'Estado requerido'),
  postalCode: z.string().regex(/^\d{5}$/, 'Código Postal debe tener exactamente 5 dígitos'),
  countryCode: z.literal('MX').default('MX'),
  references: z.string().max(180).optional(),
});
export type AddressDTO = z.infer<typeof AddressDTOSchema>;

/**
 * Sección 3.2A: Máquina de estados de la Orden Padre.
 */
export const OrderStatusSchema = z.enum([
  'DRAFT_CART',
  'RESERVED_PENDING_PAYMENT',
  'PAYMENT_ACTION_REQUIRED',
  'EXPIRED_RELEASED',
  'PAID_VERIFYING_FRAUD',
  'MANUAL_FRAUD_REVIEW',
  'FULFILLMENT_IN_PROGRESS',
  'PARTIALLY_FULFILLED',
  'COMPLETED',
  'PARTIALLY_REFUNDED',
  'CANCELLED_REFUNDED',
  'REFUNDED',
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

/**
 * Sección 3.2B: Máquina de estados de Sub-orden de Despacho (fulfillment_orders).
 */
export const FulfillmentStatusSchema = z.enum([
  'PENDING_ROUTING',
  'QUEUED_FOR_SUPPLIER',
  'PICKING_LOCAL',
  'WAITING_BUILD_BENCH',
  'SUPPLIER_ACCEPTED',
  'SUPPLIER_FAILED_RETRY',
  'REROUTING_BACKUP_SUPPLIER',
  'FAILED_REQUIRES_REFUND',
  'READY_FOR_PICKUP_OR_COURIER',
  'IN_TRANSIT',
  'DELIVERED',
  'RMA_OPENED',
]);
export type FulfillmentStatus = z.infer<typeof FulfillmentStatusSchema>;

export const FulfillmentSourceTypeSchema = z.enum(['LOCAL', 'DROPSHIP', 'WORKSHOP_BUILD']);
export type FulfillmentSourceType = z.infer<typeof FulfillmentSourceTypeSchema>;

export const CarrierCodeSchema = z.enum([
  'fedex',
  'dhl',
  'estafeta',
  'ups',
  'paquetexpress',
  'local_courier',
]);
export type CarrierCode = z.infer<typeof CarrierCodeSchema>;

export const OrderLineInputSchema = z.object({
  productId: z.string().min(1),
  mpn: z.string().min(1),
  productName: z.string().min(1),
  quantity: z.number().int().positive(),
  unitRetailCents: MoneyCentsSchema,
  taxIncludedCents: MoneyCentsSchema,
  isAssemblyService: z.boolean().default(false),
});
export type OrderLineInput = z.infer<typeof OrderLineInputSchema>;

export const SplitOrderGroupSchema = z.object({
  groupKey: z.string().min(1),
  sourceType: FulfillmentSourceTypeSchema,
  supplierCode: SupplierCodeSchema,
  warehouseCode: z.string().min(1),
  warehouseLabel: z.string().min(1),
  shippingCostCents: MoneyCentsSchema,
  etaLabel: z.string().min(1),
  items: z.array(
    z.object({
      productId: z.string().min(1),
      mpn: z.string().min(1),
      productName: z.string().min(1),
      quantity: z.number().int().positive(),
      unitRetailCents: MoneyCentsSchema,
      lineTotalCents: MoneyCentsSchema,
      taxIncludedCents: MoneyCentsSchema,
    }),
  ).min(1),
});
export type SplitOrderGroup = z.infer<typeof SplitOrderGroupSchema>;

export const SplitOrderPlanDTOSchema = z.object({
  groups: z.array(SplitOrderGroupSchema).min(1),
  subtotalExTaxCents: MoneyCentsSchema,
  taxIncludedTotalCents: MoneyCentsSchema,
  shippingTotalCents: MoneyCentsSchema,
  grandTotalCents: MoneyCentsSchema,
  currency: StorefrontCurrencySchema,
});
export type SplitOrderPlanDTO = z.infer<typeof SplitOrderPlanDTOSchema>;

export const PrepareCheckoutInputSchema = z.object({
  items: z.array(CartItemInputSchema).min(1, 'El carrito no puede estar vacío'),
  shippingAddress: AddressDTOSchema,
  gateway: z.enum(['stripe', 'mercadopago']),
  paymentMethodKind: z.enum(['card', 'spei', 'oxxo', 'msi']),
  isPcBuild: z.boolean().default(false),
  includeAssembly: z.boolean().default(false),
  billingSameAsShipping: z.boolean().default(true),
  couponCode: z.string().trim().min(2).max(32).optional(),
  idempotencyKey: IdempotencyKeySchema.optional(),
});
export type PrepareCheckoutInput = z.infer<typeof PrepareCheckoutInputSchema>;

export const PreparedCheckoutDTOSchema = z.object({
  orderId: z.string().min(1),
  orderNumber: z.string().min(1),
  paymentIntentId: z.string().min(1),
  clientSecret: z.string().min(1),
  gateway: z.enum(['stripe', 'mercadopago']),
  paymentMethodKind: z.enum(['card', 'spei', 'oxxo', 'msi']),
  captureMode: z.enum(['automatic', 'manual']),
  reservationExpiresAt: z.string().datetime(),
  splitPlan: SplitOrderPlanDTOSchema,
  offlineInstructions: z
    .object({
      kind: z.enum(['spei', 'oxxo']),
      referenceCode: z.string().min(1),
      clabe: z.string().optional(),
      expiresAt: z.string().datetime(),
      warning: z.string().min(1),
    })
    .nullable(),
});
export type PreparedCheckoutDTO = z.infer<typeof PreparedCheckoutDTOSchema>;

export const FulfillmentItemDTOSchema = z.object({
  id: z.string().min(1),
  productId: z.string().min(1),
  mpn: z.string().min(1),
  productName: z.string().min(1),
  quantity: z.number().int().positive(),
  unitRetailCents: MoneyCentsSchema,
  supplierSkuSnapshot: z.string().nullable(),
  serialNumbers: z.array(z.string()),
});
export type FulfillmentItemDTO = z.infer<typeof FulfillmentItemDTOSchema>;

export const FulfillmentStatusDTOSchema = z.object({
  id: z.string().min(1),
  orderId: z.string().min(1),
  sourceType: FulfillmentSourceTypeSchema,
  supplierCode: SupplierCodeSchema,
  warehouseCode: z.string().min(1),
  supplierNumericRef: z.number().int().positive().nullable(),
  supplierOrderFolio: z.string().nullable(),
  status: FulfillmentStatusSchema,
  shippingCostCents: MoneyCentsSchema,
  carrier: CarrierCodeSchema.nullable(),
  trackingNumber: z.string().nullable(),
  etaLabel: z.string(),
  linkedRepairTicketId: z.string().nullable(),
  items: z.array(FulfillmentItemDTOSchema),
  updatedAt: z.string().datetime(),
});
export type FulfillmentStatusDTO = z.infer<typeof FulfillmentStatusDTOSchema>;

export const OrderStatusDTOSchema = z.object({
  id: z.string().min(1),
  orderNumber: z.string().min(1),
  customerId: z.string().min(1),
  status: OrderStatusSchema,
  subtotalExTaxCents: MoneyCentsSchema,
  taxIncludedTotalCents: MoneyCentsSchema,
  shippingTotalCents: MoneyCentsSchema,
  totalCents: MoneyCentsSchema,
  currency: StorefrontCurrencySchema,
  reservationExpiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type OrderStatusDTO = z.infer<typeof OrderStatusDTOSchema>;
