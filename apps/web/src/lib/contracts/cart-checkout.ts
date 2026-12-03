import { z } from 'zod';
import { CurrencyISOSchema, MoneyCentsSchema } from './money';
import { PcSpecsDTOSchema, ProductCategorySchema } from './catalog';

export const CartItemInputSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().min(1).max(20),
  buildGroupId: z.string().optional(),
});
export type CartItemInput = z.infer<typeof CartItemInputSchema>;

export const AddressDTOSchema = z.object({
  fullName: z.string().min(3, 'Nombre completo requerido'),
  phone: z.string().regex(/^\d{10}$/, 'Teléfono a 10 dígitos requerido'),
  street: z.string().min(3, 'Calle requerida'),
  extNumber: z.string().min(1, 'Número exterior requerido'),
  intNumber: z.string().optional(),
  neighborhood: z.string().min(2, 'Colonia requerida'),
  city: z.string().min(2, 'Ciudad/Municipio requerido'),
  state: z.string().min(2, 'Estado requerido'),
  postalCode: z.string().regex(/^\d{5}$/, 'Código Postal de 5 dígitos requerido'),
  references: z.string().max(180).optional(),
});
export type AddressDTO = z.infer<typeof AddressDTOSchema>;

export const PcBuildComponentInputSchema = z.object({
  productId: z.string().min(1),
  name: z.string().min(1),
  category: ProductCategorySchema,
  specs: PcSpecsDTOSchema,
  retailPriceCents: MoneyCentsSchema.optional(),
});
export type PcBuildComponentInput = z.infer<typeof PcBuildComponentInputSchema>;

export const PcBuildValidateRequestSchema = z.object({
  componentIds: z.array(z.string().min(1)).min(1, 'Selecciona al menos un componente'),
  includeAssembly: z.boolean().default(false),
});
export type PcBuildValidateRequest = z.infer<typeof PcBuildValidateRequestSchema>;

export interface CompatibilityIssue {
  code: string;
  severity: 'BLOCKER';
  categories: string[];
  message: string;
}

export interface CompatibilityWarning {
  code: string;
  severity: 'WARNING';
  categories: string[];
  message: string;
}

export interface CompatibilityReport {
  compatible: boolean;
  blockers: CompatibilityIssue[];
  warnings: CompatibilityWarning[];
  estimatedPeakWattage: number;
  recommendedPsuWattage: number;
}

export const OrderStatusSchema = z.enum([
  'DRAFT_CART',
  'RESERVED_PENDING_PAYMENT',
  'PAYMENT_ACTION_REQUIRED',
  'EXPIRED_RELEASED',
  'PAID_VERIFYING_FRAUD',
  'MANUAL_FRAUD_REVIEW',
  'FULFILLMENT_IN_PROGRESS',
  'PARTIALLY_FULFILLED',
  'PARTIALLY_REFUNDED',
  'COMPLETED',
  'CANCELLED_REFUNDED',
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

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

export const FulfillmentItemDTOSchema = z.object({
  id: z.string(),
  productId: z.string(),
  productName: z.string(),
  mpn: z.string(),
  quantity: z.number().int().positive(),
  unitRetailCents: MoneyCentsSchema,
  supplierSkuSnapshot: z.string().nullable(),
  serialNumbers: z.array(z.string()),
});
export type FulfillmentItemDTO = z.infer<typeof FulfillmentItemDTOSchema>;

export const FulfillmentStatusDTOSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  sourceType: z.enum(['LOCAL_WAREHOUSE', 'DROPSHIP_SUPPLIER', 'LOCAL_ASSEMBLY']),
  supplierCode: z.enum(['LOCAL_TIENDA', 'CT_INTERNACIONAL', 'CVA_BACKUP']),
  warehouseCode: z.string(),
  warehouseLabel: z.string(),
  supplierNumericRef: z.number().int().nullable(),
  supplierOrderFolio: z.string().nullable(),
  status: FulfillmentStatusSchema,
  shippingCostCents: MoneyCentsSchema,
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  etaLabel: z.string(),
  linkedRepairTicketId: z.string().nullable(),
  items: z.array(FulfillmentItemDTOSchema),
  updatedAt: z.string(),
});
export type FulfillmentStatusDTO = z.infer<typeof FulfillmentStatusDTOSchema>;

export const SplitOrderPlanDTOSchema = z.object({
  groups: z.array(
    z.object({
      groupKey: z.string(),
      sourceType: z.enum(['LOCAL_WAREHOUSE', 'DROPSHIP_SUPPLIER', 'LOCAL_ASSEMBLY']),
      supplierCode: z.enum(['LOCAL_TIENDA', 'CT_INTERNACIONAL', 'CVA_BACKUP']),
      warehouseCode: z.string(),
      warehouseLabel: z.string(),
      shippingCostCents: MoneyCentsSchema,
      etaLabel: z.string(),
      items: z.array(
        z.object({
          productId: z.string(),
          productName: z.string(),
          mpn: z.string(),
          quantity: z.number().int().positive(),
          unitRetailCents: MoneyCentsSchema,
          lineSubtotalCents: MoneyCentsSchema,
        })
      ),
    })
  ),
  subtotalCents: MoneyCentsSchema,
  shippingTotalCents: MoneyCentsSchema,
  taxTotalCents: MoneyCentsSchema,
  grandTotalCents: MoneyCentsSchema,
  currency: CurrencyISOSchema,
});
export type SplitOrderPlanDTO = z.infer<typeof SplitOrderPlanDTOSchema>;

export const PrepareCheckoutRequestSchema = z.object({
  items: z.array(CartItemInputSchema).min(1, 'El carrito está vacío'),
  shippingAddress: AddressDTOSchema,
  gateway: z.enum(['stripe', 'mercadopago']),
  paymentMethodKind: z.enum(['card', 'spei', 'oxxo']),
  isPcBuild: z.boolean().default(false),
  includeAssembly: z.boolean().default(false),
  billingSameAsShipping: z.boolean().default(true),
  idempotencyKey: z.string().min(8).max(128).optional(),
});
export type PrepareCheckoutRequest = z.infer<typeof PrepareCheckoutRequestSchema>;

export const OrderStatusDTOSchema = z.object({
  id: z.string(),
  orderNumber: z.string(),
  customerId: z.string(),
  status: OrderStatusSchema,
  paymentStatus: z.enum([
    'created',
    'requires_action',
    'authorized',
    'captured',
    'partially_refunded',
    'refunded',
    'disputed',
  ]),
  gateway: z.enum(['stripe', 'mercadopago']),
  paymentMethodKind: z.enum(['card', 'spei', 'oxxo']),
  fraudRiskScore: z.number().int().min(0).max(100),
  fraudRiskLevel: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  fraudTriggeredRules: z.array(z.string()),
  subtotalCents: MoneyCentsSchema,
  shippingTotalCents: MoneyCentsSchema,
  taxTotalCents: MoneyCentsSchema,
  totalCents: MoneyCentsSchema,
  currency: CurrencyISOSchema,
  reservationExpiresAt: z.string(),
  shippingCityState: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OrderStatusDTO = z.infer<typeof OrderStatusDTOSchema>;

export const PreparedCheckoutDTOSchema = z.object({
  orderId: z.string(),
  orderNumber: z.string(),
  paymentIntentId: z.string(),
  clientSecret: z.string(),
  gateway: z.enum(['stripe', 'mercadopago']),
  paymentMethodKind: z.enum(['card', 'spei', 'oxxo']),
  captureMode: z.enum(['automatic', 'manual']),
  reservationExpiresAt: z.string(),
  splitPlan: SplitOrderPlanDTOSchema,
  offlineInstructions: z
    .object({
      kind: z.enum(['spei', 'oxxo']),
      referenceCode: z.string(),
      clabe: z.string().optional(),
      expiresAt: z.string(),
      warning: z.string(),
    })
    .nullable(),
});
export type PreparedCheckoutDTO = z.infer<typeof PreparedCheckoutDTOSchema>;
