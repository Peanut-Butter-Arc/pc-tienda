import Stripe from 'stripe';
import {
  DomainError,
  type MoneyCents,
  type PaymentStatus,
  type StorefrontCurrency,
  type VerifiedWebhookEvent,
} from '@repo/contracts';
import { toMoneyCents } from '@repo/domain';
import type {
  CaptureGatewayPaymentResult,
  CreateGatewayIntentInput,
  CreateGatewayIntentResult,
  ParsedGatewayWebhook,
  PaymentGatewayAdapter,
  RefundGatewayPaymentInput,
  RefundGatewayPaymentResult,
} from '../ports/payment-gateway.interface.js';

export interface StripeAdapterConfig {
  secretKey: string;
  webhookSecret?: string | undefined;
  stripeClient?: Stripe | undefined;
}

function mapStripeIntentStatus(status: Stripe.PaymentIntent.Status): PaymentStatus {
  switch (status) {
    case 'succeeded':
      return 'captured';
    case 'requires_capture':
      return 'authorized';
    case 'requires_action':
    case 'requires_confirmation':
    case 'requires_payment_method':
      return 'requires_action';
    case 'canceled':
      return 'cancelled';
    default:
      return 'created';
  }
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

export class StripePaymentAdapter implements PaymentGatewayAdapter {
  public readonly gateway = 'stripe' as const;
  private readonly stripe: Stripe;
  private readonly webhookSecret?: string | undefined;

  constructor(config: StripeAdapterConfig) {
    if (!config.secretKey && !config.stripeClient) {
      throw new DomainError('VALIDATION_ERROR', 'STRIPE_SECRET_KEY requerido para StripePaymentAdapter', 500);
    }
    this.stripe = config.stripeClient ?? new Stripe(config.secretKey);
    this.webhookSecret = config.webhookSecret;
  }

  public async createPaymentIntent(
    input: CreateGatewayIntentInput,
  ): Promise<CreateGatewayIntentResult> {
    const paymentMethodTypes =
      input.paymentMethodKind === 'oxxo' ? ['oxxo'] : ['card'];

    const intent = await this.stripe.paymentIntents.create(
      {
        amount: input.amountCents,
        currency: input.currency.toLowerCase(),
        capture_method: input.captureMode === 'manual' ? 'manual' : 'automatic',
        payment_method_types: paymentMethodTypes,
        metadata: {
          orderId: input.orderId,
          orderNumber: input.orderNumber,
          userId: input.userId,
          correlationId: input.correlationId,
        },
        description: `PC Tienda y Reparación — Orden ${input.orderNumber}`,
      },
      {
        idempotencyKey: input.idempotencyKey,
      },
    );

    if (!intent.client_secret) {
      throw new DomainError(
        'SUPPLIER_UNAVAILABLE',
        'Stripe no devolvió client_secret para el PaymentIntent',
        502,
      );
    }

    return {
      gateway: 'stripe',
      gatewayPaymentId: intent.id,
      clientSecret: intent.client_secret,
      status: mapStripeIntentStatus(intent.status),
      offlineInstructions: null,
    };
  }

  public async capturePayment(input: {
    gatewayPaymentId: string;
    amountToCaptureCents?: MoneyCents | undefined;
    idempotencyKey: string;
    correlationId: string;
  }): Promise<CaptureGatewayPaymentResult> {
    const captured = await this.stripe.paymentIntents.capture(
      input.gatewayPaymentId,
      input.amountToCaptureCents !== undefined
        ? { amount_to_capture: input.amountToCaptureCents }
        : undefined,
      { idempotencyKey: input.idempotencyKey },
    );

    return {
      gatewayPaymentId: captured.id,
      capturedCents: toMoneyCents(captured.amount_received ?? captured.amount),
      status: mapStripeIntentStatus(captured.status),
    };
  }

  public async createRefund(
    input: RefundGatewayPaymentInput,
  ): Promise<RefundGatewayPaymentResult> {
    const reason =
      input.reason === 'FRAUD_REJECTED'
        ? 'fraudulent'
        : input.reason === 'CUSTOMER_CANCELLED'
          ? 'requested_by_customer'
          : undefined;

    const refund = await this.stripe.refunds.create(
      {
        payment_intent: input.gatewayPaymentId,
        amount: input.amountCents,
        ...(reason ? { reason } : {}),
        metadata: {
          internalReason: input.reason,
          correlationId: input.correlationId,
        },
      },
      {
        idempotencyKey: input.idempotencyKey,
      },
    );

    return {
      gatewayRefundId: refund.id,
      refundedCents: toMoneyCents(refund.amount),
    };
  }

  public async verifyAndParseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<ParsedGatewayWebhook> {
    if (!Buffer.isBuffer(rawBody)) {
      throw new DomainError(
        'UNAUTHORIZED',
        'rawBody debe ser Buffer crudo antes de verificar Stripe-Signature',
        401,
      );
    }
    const signature = readHeader(headers, 'stripe-signature');
    if (!signature) {
      throw new DomainError('UNAUTHORIZED', 'Falta cabecera stripe-signature', 401);
    }
    if (!this.webhookSecret) {
      throw new DomainError('VALIDATION_ERROR', 'STRIPE_WEBHOOK_SECRET no configurado', 500);
    }

    let stripeEvent: Stripe.Event;
    try {
      stripeEvent = this.stripe.webhooks.constructEvent(
        rawBody,
        signature,
        this.webhookSecret,
        300,
      );
    } catch (err) {
      throw new DomainError(
        'UNAUTHORIZED',
        `Firma Stripe rechazada: ${err instanceof Error ? err.message : 'inválida'}`,
        401,
      );
    }

    const mapped = this.mapStripeEvent(stripeEvent);
    return {
      event: mapped,
      rawPayload: stripeEvent as unknown as Record<string, unknown>,
    };
  }

  private mapStripeEvent(stripeEvent: Stripe.Event): VerifiedWebhookEvent {
    const obj = stripeEvent.data.object as unknown as Record<string, unknown>;
    const metadata = (obj['metadata'] as Record<string, unknown> | undefined) ?? {};
    const orderId = typeof metadata['orderId'] === 'string' ? metadata['orderId'] : '';

    if (!orderId) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Evento Stripe ${stripeEvent.id} (${stripeEvent.type}) sin metadata.orderId`,
        400,
      );
    }

    const currencyRaw = String(obj['currency'] ?? 'mxn').toUpperCase();
    if (currencyRaw !== 'MXN') {
      throw new DomainError('VALIDATION_ERROR', `Moneda no soportada en webhook Stripe: ${currencyRaw}`, 400);
    }
    const currency: StorefrontCurrency = 'MXN';
    const rawAmount =
      typeof obj['amount_received'] === 'number' && obj['amount_received'] > 0
        ? obj['amount_received']
        : typeof obj['amount_refunded'] === 'number' && stripeEvent.type === 'charge.refunded'
          ? obj['amount_refunded']
          : Number(obj['amount'] ?? 0);

    const gatewayPaymentId =
      typeof obj['payment_intent'] === 'string'
        ? obj['payment_intent']
        : typeof obj['id'] === 'string'
          ? obj['id']
          : stripeEvent.id;

    let eventType: VerifiedWebhookEvent['eventType'];
    switch (stripeEvent.type) {
      case 'payment_intent.succeeded':
        eventType = 'payment_intent.succeeded';
        break;
      case 'payment_intent.amount_capturable_updated':
        eventType = 'payment_intent.amount_capturable_updated';
        break;
      case 'payment_intent.requires_action':
        eventType = 'payment_intent.requires_action';
        break;
      case 'payment_intent.payment_failed':
        eventType = 'payment_intent.payment_failed';
        break;
      case 'payment_intent.canceled':
        eventType = 'payment_intent.canceled';
        break;
      case 'charge.refunded':
        eventType = 'charge.refunded';
        break;
      case 'charge.dispute.created':
        eventType = 'charge.dispute.created';
        break;
      default:
        eventType = 'payment_intent.created';
        break;
    }

    return {
      provider: 'stripe',
      providerEventId: stripeEvent.id,
      eventType,
      orderId,
      gatewayPaymentId,
      amountCents: toMoneyCents(Math.max(0, Math.trunc(rawAmount))),
      currency,
      occurredAtUnix: stripeEvent.created,
    };
  }
}
