import { z } from 'zod';
import { CurrencyISOSchema, MoneyCentsSchema, SignedMoneyCentsSchema } from './money';

export const PaymentGatewaySchema = z.enum(['stripe', 'mercadopago']);
export type PaymentGateway = z.infer<typeof PaymentGatewaySchema>;

export const PaymentStatusSchema = z.enum([
  'created',
  'requires_action',
  'authorized',
  'captured',
  'partially_refunded',
  'refunded',
  'disputed',
]);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const PaymentIntentRequestSchema = z.object({
  orderId: z.string().min(1),
  gateway: PaymentGatewaySchema,
  paymentMethodKind: z.enum(['card', 'spei', 'oxxo']),
  paymentMethodToken: z.string().min(4),
  simulate3ds: z.boolean().default(false),
});
export type PaymentIntentRequest = z.infer<typeof PaymentIntentRequestSchema>;

export const VerifiedWebhookEventSchema = z.object({
  provider: PaymentGatewaySchema,
  providerEventId: z.string(),
  eventType: z.enum([
    'payment_intent.succeeded',
    'payment_intent.requires_action',
    'payment_intent.payment_failed',
    'charge.refunded',
  ]),
  orderId: z.string(),
  amountCents: MoneyCentsSchema,
  currency: CurrencyISOSchema,
  occurredAtUnix: z.number().int().positive(),
});
export type VerifiedWebhookEvent = z.infer<typeof VerifiedWebhookEventSchema>;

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

export const LedgerEntryDTOSchema = z.object({
  id: z.string(),
  transactionId: z.string(),
  referenceType: z.string(),
  referenceId: z.string(),
  accountCode: LedgerAccountSchema,
  direction: z.enum(['DEBIT', 'CREDIT']),
  amountCents: SignedMoneyCentsSchema,
  currency: CurrencyISOSchema,
  createdAt: z.string(),
});
export type LedgerEntryDTO = z.infer<typeof LedgerEntryDTOSchema>;
