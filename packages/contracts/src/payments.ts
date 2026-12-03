import { z } from 'zod';
import {
  CorrelationIdSchema,
  IdempotencyKeySchema,
  MoneyCentsSchema,
  StorefrontCurrencySchema,
} from './money.js';

/**
 * Pasarelas confirmadas para México: Stripe (principal tarjetas/3DS2) + MercadoPago (SPEI/OXXO/MSI).
 */
export const PaymentGatewaySchema = z.enum(['stripe', 'mercadopago']);
export type PaymentGateway = z.infer<typeof PaymentGatewaySchema>;

export const PaymentMethodKindSchema = z.enum([
  'card',
  'spei',
  'oxxo',
  'msi',
  'apple_pay',
  'google_pay',
]);
export type PaymentMethodKind = z.infer<typeof PaymentMethodKindSchema>;

export const PaymentCaptureModeSchema = z.enum(['automatic', 'manual']);
export type PaymentCaptureMode = z.infer<typeof PaymentCaptureModeSchema>;

/**
 * R-PAY-03: Máquina de estados monotónica de pagos.
 */
export const PaymentStatusSchema = z.enum([
  'created',
  'requires_action',
  'authorized',
  'captured',
  'partially_refunded',
  'refunded',
  'disputed',
  'cancelled',
  'failed',
]);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

/**
 * R-SEC-01: Cero campos de tarjeta (PAN, CVV, expiración) en esquemas Zod.
 * Solo se reciben tokens hospedados o referencias de sesión de la pasarela.
 */
export const PaymentIntentRequestSchema = z.object({
  orderId: z.string().min(1),
  userId: z.string().min(1),
  gateway: PaymentGatewaySchema,
  paymentMethodKind: PaymentMethodKindSchema,
  captureMode: PaymentCaptureModeSchema,
  correlationId: CorrelationIdSchema,
  idempotencyKey: IdempotencyKeySchema,
  gatewayTokenRef: z.string().min(4).optional(),
});
export type PaymentIntentRequest = z.infer<typeof PaymentIntentRequestSchema>;

export const PaymentClientInitDTOSchema = z.object({
  paymentIntentId: z.string().min(1),
  clientSecret: z.string().min(1),
  gateway: PaymentGatewaySchema,
  captureMode: PaymentCaptureModeSchema,
  amountCents: MoneyCentsSchema,
  currency: StorefrontCurrencySchema,
});
export type PaymentClientInitDTO = z.infer<typeof PaymentClientInitDTOSchema>;

export const VerifiedWebhookEventSchema = z.object({
  provider: PaymentGatewaySchema,
  providerEventId: z.string().min(1),
  eventType: z.enum([
    'payment_intent.created',
    'payment_intent.requires_action',
    'payment_intent.amount_capturable_updated',
    'payment_intent.succeeded',
    'payment_intent.payment_failed',
    'payment_intent.canceled',
    'charge.refunded',
    'charge.dispute.created',
  ]),
  orderId: z.string().min(1),
  gatewayPaymentId: z.string().min(1),
  amountCents: MoneyCentsSchema,
  currency: StorefrontCurrencySchema,
  occurredAtUnix: z.number().int().positive(),
});
export type VerifiedWebhookEvent = z.infer<typeof VerifiedWebhookEventSchema>;

/**
 * R-PAY-04: Catálogo de cuentas del libro contable de doble partida.
 */
export const LedgerAccountSchema = z.enum([
  'CASH_CLEARING',
  'REVENUE_HARDWARE',
  'REVENUE_SERVICE',
  'SHIPPING_REVENUE',
  'COGS_SUPPLIER',
  'SHIPPING_COST',
  'TAX_PAYABLE_IVA',
  'GATEWAY_FEES',
  'RMA_RESERVE',
  'REFUNDS_PAYABLE',
]);
export type LedgerAccount = z.infer<typeof LedgerAccountSchema>;

export const LedgerDirectionSchema = z.enum(['DEBIT', 'CREDIT']);
export type LedgerDirection = z.infer<typeof LedgerDirectionSchema>;

export const LedgerEntryDTOSchema = z.object({
  id: z.string().min(1).optional(),
  transactionId: z.string().min(1).optional(),
  referenceType: z.string().min(1),
  referenceId: z.string().min(1),
  accountCode: LedgerAccountSchema,
  direction: LedgerDirectionSchema,
  amountCents: MoneyCentsSchema.refine((v) => v > 0, 'El asiento debe ser mayor a 0 centavos'),
  currency: StorefrontCurrencySchema,
  createdAt: z.string().datetime().optional(),
});
export type LedgerEntryDTO = z.infer<typeof LedgerEntryDTOSchema>;

export const BalancedLedgerTransactionSchema = z
  .object({
    referenceType: z.string().min(1),
    referenceId: z.string().min(1),
    currency: StorefrontCurrencySchema,
    entries: z
      .array(
        z.object({
          accountCode: LedgerAccountSchema,
          direction: LedgerDirectionSchema,
          amountCents: MoneyCentsSchema.refine((v) => v > 0, 'Monto de asiento debe ser > 0'),
        }),
      )
      .min(2, 'Una transacción de doble partida requiere al menos 2 asientos'),
  })
  .refine(
    (tx) => {
      let debitSum = 0n;
      let creditSum = 0n;
      for (const entry of tx.entries) {
        if (entry.direction === 'DEBIT') {
          debitSum += BigInt(entry.amountCents);
        } else {
          creditSum += BigInt(entry.amountCents);
        }
      }
      return debitSum === creditSum && debitSum > 0n;
    },
    { message: 'R-PAY-04: La suma de DEBIT y CREDIT debe balancear exactamente a cero' },
  );
export type BalancedLedgerTransaction = z.infer<typeof BalancedLedgerTransactionSchema>;

export const RefundReasonSchema = z.enum([
  'SUPPLIER_OUT_OF_STOCK',
  'FRAUD_REJECTED',
  'CUSTOMER_CANCELLED',
  'RMA_DEFECTIVE',
  'SHIPPING_DAMAGE',
  'PARTIAL_FULFILLMENT_FAILED',
]);
export type RefundReason = z.infer<typeof RefundReasonSchema>;

export const RefundDTOSchema = z.object({
  id: z.string().min(1),
  orderId: z.string().min(1),
  fulfillmentOrderId: z.string().nullable(),
  paymentId: z.string().min(1),
  amountCents: MoneyCentsSchema,
  currency: StorefrontCurrencySchema,
  reason: RefundReasonSchema,
  gatewayRefundId: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type RefundDTO = z.infer<typeof RefundDTOSchema>;
