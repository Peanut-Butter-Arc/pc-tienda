import { z } from 'zod';

export const CurrencyISOSchema = z.enum(['MXN', 'USD']);
export type CurrencyISO = z.infer<typeof CurrencyISOSchema>;

export type MoneyCents = number & { readonly __brand: 'MoneyCents' };

export const MoneyCentsSchema = z
  .number()
  .int('El monto debe ser entero en centavos (R-ARCH-01)')
  .min(0, 'El monto en centavos no puede ser negativo')
  .refine((val) => Number.isSafeInteger(val), 'El monto debe ser entero seguro')
  .transform((val) => val as MoneyCents);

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

export const PaymentGatewaySchema = z.enum(['stripe', 'mercadopago']);
export type PaymentGateway = z.infer<typeof PaymentGatewaySchema>;

export const RepairStatusSchema = z.enum([
  'INTAKE_DRAFT',
  'CHECKED_IN',
  'DIAGNOSING',
  'QUOTED_AWAITING_APPROVAL',
  'WAITING_PARTS',
  'REPAIR_IN_PROGRESS',
  'QA_STRESS_TESTING',
  'READY_FOR_PAYMENT_AND_PICKUP',
  'DELIVERED_UNDER_WARRANTY',
  'CANCELLED_RETURN_UNREPAIRED',
]);
export type RepairStatus = z.infer<typeof RepairStatusSchema>;

export const LedgerAccountSchema = z.enum([
  'CASH_CLEARING',
  'REVENUE_HARDWARE',
  'REVENUE_SERVICE',
  'COGS_SUPPLIER',
  'TAX_PAYABLE_IVA',
  'GATEWAY_FEES',
  'RMA_RESERVE',
  'REFUNDS_PAYABLE',
]);
export type LedgerAccount = z.infer<typeof LedgerAccountSchema>;

export const AvailabilityStatusSchema = z.enum([
  'IN_STOCK_LOCAL',
  'IN_STOCK_DROPSHIP',
  'LOW_STOCK',
  'OUT_OF_STOCK',
  'KILL_SWITCHED',
]);
export type AvailabilityStatus = z.infer<typeof AvailabilityStatusSchema>;

// Strict zero-PII Realtime payloads (R-DB-04)
export const OrderRealtimeEventSchema = z
  .object({
    orderId: z.string().uuid(),
    orderStatus: OrderStatusSchema,
    fulfillmentUpdates: z
      .array(
        z
          .object({
            fulfillmentId: z.string().uuid(),
            status: FulfillmentStatusSchema,
            trackingNumber: z.string().nullable(),
          })
          .strict()
      )
      .default([]),
    updatedAt: z.string(),
  })
  .strict();
export type OrderRealtimeEvent = z.infer<typeof OrderRealtimeEventSchema>;

export const RepairRealtimeEventSchema = z
  .object({
    ticketId: z.string().uuid(),
    trackingCode: z.string().min(1),
    status: RepairStatusSchema,
    linkedFulfillmentOrderId: z.string().uuid().nullable(),
    hasPendingQuote: z.boolean(),
    updatedAt: z.string(),
  })
  .strict();
export type RepairRealtimeEvent = z.infer<typeof RepairRealtimeEventSchema>;

export const PublicCatalogAvailabilityEventSchema = z
  .object({
    productId: z.string().uuid(),
    slug: z.string().min(1),
    localAvailableQty: z.number().int().nonnegative(),
    dropshipAvailableQty: z.number().int().nonnegative(),
    availabilityStatus: AvailabilityStatusSchema,
    retailPriceCents: MoneyCentsSchema,
    isSellable: z.boolean(),
    updatedAt: z.string(),
  })
  .strict();
export type PublicCatalogAvailabilityEvent = z.infer<typeof PublicCatalogAvailabilityEventSchema>;

export type DomainErrorCode =
  | 'INSUFFICIENT_STOCK'
  | 'INVALID_STATE_TRANSITION'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNBALANCED_LEDGER_TX'
  | 'PAYMENT_AMOUNT_MISMATCH';

export class DomainError extends Error {
  public readonly code: DomainErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: DomainErrorCode,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class InsufficientStockError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INSUFFICIENT_STOCK', message, 409, details);
  }
}

export class InvalidStateTransitionError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INVALID_STATE_TRANSITION', message, 409, details);
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('VALIDATION_ERROR', message, 400, details);
  }
}

export class SecurityConfigError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('FORBIDDEN', message, 403, details);
  }
}

export class UnbalancedLedgerError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('UNBALANCED_LEDGER_TX', message, 422, details);
  }
}
