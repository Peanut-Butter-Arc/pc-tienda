import type {
  MoneyCents,
  PaymentCaptureMode,
  PaymentGateway,
  PaymentMethodKind,
  PaymentStatus,
  RefundReason,
  StorefrontCurrency,
  VerifiedWebhookEvent,
} from '@repo/contracts';

export interface CreateGatewayIntentInput {
  orderId: string;
  orderNumber: string;
  userId: string;
  userEmail?: string | undefined;
  amountCents: MoneyCents;
  currency: StorefrontCurrency;
  paymentMethodKind: PaymentMethodKind;
  captureMode: PaymentCaptureMode;
  idempotencyKey: string;
  correlationId: string;
  gatewayTokenRef?: string | undefined;
}

export interface GatewayOfflineInstructions {
  kind: 'spei' | 'oxxo';
  referenceCode: string;
  clabe?: string | undefined;
  ticketUrl?: string | undefined;
  expiresAt: string;
  warning: string;
}

export interface CreateGatewayIntentResult {
  gateway: PaymentGateway;
  gatewayPaymentId: string;
  clientSecret: string;
  status: PaymentStatus;
  offlineInstructions: GatewayOfflineInstructions | null;
}

export interface CaptureGatewayPaymentResult {
  gatewayPaymentId: string;
  capturedCents: MoneyCents;
  status: PaymentStatus;
}

export interface RefundGatewayPaymentInput {
  gatewayPaymentId: string;
  amountCents: MoneyCents;
  currency: StorefrontCurrency;
  reason: RefundReason;
  idempotencyKey: string;
  correlationId: string;
}

export interface RefundGatewayPaymentResult {
  gatewayRefundId: string;
  refundedCents: MoneyCents;
}

export interface ParsedGatewayWebhook {
  event: VerifiedWebhookEvent;
  rawPayload: Record<string, unknown>;
}

/**
 * Puerto unificado de pasarelas de pago (Stripe / MercadoPago / Sandbox) (Equipo 4).
 */
export interface PaymentGatewayAdapter {
  readonly gateway: PaymentGateway;
  createPaymentIntent(input: CreateGatewayIntentInput): Promise<CreateGatewayIntentResult>;
  capturePayment(input: {
    gatewayPaymentId: string;
    amountToCaptureCents?: MoneyCents | undefined;
    idempotencyKey: string;
    correlationId: string;
  }): Promise<CaptureGatewayPaymentResult>;
  createRefund(input: RefundGatewayPaymentInput): Promise<RefundGatewayPaymentResult>;
  verifyAndParseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<ParsedGatewayWebhook>;
}

export interface PersistedOrderForPayment {
  id: string;
  orderNumber: string;
  customerId: string;
  status: string;
  currency: StorefrontCurrency;
  totalCents: MoneyCents;
  shippingCents: MoneyCents;
  taxCents: MoneyCents;
  fraudRiskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  correlationId: string;
}

export interface PersistedPaymentRecord {
  id: string;
  orderId: string;
  gateway: PaymentGateway;
  gatewayPaymentId: string | null;
  paymentMethodKind: PaymentMethodKind;
  captureMode: PaymentCaptureMode;
  status: PaymentStatus;
  amountCents: MoneyCents;
  capturedCents: MoneyCents;
  refundedCents: MoneyCents;
  currency: StorefrontCurrency;
  attemptNumber: number;
  idempotencyKey: string;
}

export interface PersistedFulfillmentForRefund {
  id: string;
  orderId: string;
  shippingCents: MoneyCents;
  items: Array<{
    id: string;
    qty: number;
    unitRetailCents: MoneyCents;
  }>;
}

export interface PaymentRepositoryPort {
  getOrderForPayment(orderId: string): Promise<PersistedOrderForPayment | null>;
  getLatestPaymentForOrder(orderId: string): Promise<PersistedPaymentRecord | null>;
  countPaymentsForOrder(orderId: string): Promise<number>;
  createPaymentRecord(input: {
    orderId: string;
    gateway: PaymentGateway;
    gatewayPaymentId: string;
    paymentMethodKind: PaymentMethodKind;
    captureMode: PaymentCaptureMode;
    status: PaymentStatus;
    amountCents: MoneyCents;
    currency: StorefrontCurrency;
    attemptNumber: number;
    idempotencyKey: string;
  }): Promise<PersistedPaymentRecord>;
  markPaymentAuthorized(input: {
    gatewayPaymentId: string;
    orderId: string;
  }): Promise<void>;
  markPaymentCaptured(input: {
    paymentId: string;
    capturedCents: MoneyCents;
  }): Promise<void>;
  markPaymentFailedOrCancelled(input: {
    gatewayPaymentId: string;
    status: 'failed' | 'cancelled';
  }): Promise<void>;
  commitPaymentWebhook(input: {
    provider: PaymentGateway;
    providerEventId: string;
    orderId: string;
    amountCents: MoneyCents;
    currency: StorefrontCurrency;
    rawPayload: Record<string, unknown>;
  }): Promise<{
    alreadyProcessed: boolean;
    orderId: string;
    ledgerTransactionId?: string | undefined;
    outboxEventId?: string | undefined;
    nextOrderStatus?: string | undefined;
  }>;
  getFulfillmentForRefund(fulfillmentOrderId: string): Promise<PersistedFulfillmentForRefund | null>;
  recordPartialRefund(input: {
    paymentId: string;
    orderId: string;
    fulfillmentOrderId: string;
    gatewayRefundId: string;
    amountCents: MoneyCents;
    currency: StorefrontCurrency;
    reason: RefundReason;
    idempotencyKey: string;
    actorId: string;
    correlationId: string;
  }): Promise<{ refundId: string; createdAtIso: string }>;
}
