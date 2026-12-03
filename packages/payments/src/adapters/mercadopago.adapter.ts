import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  DomainError,
  type MoneyCents,
  type PaymentStatus,
  type StorefrontCurrency,
  type VerifiedWebhookEvent,
} from '@repo/contracts';
import { decimalToMoneyCents, toMoneyCents } from '@repo/domain';
import type {
  CaptureGatewayPaymentResult,
  CreateGatewayIntentInput,
  CreateGatewayIntentResult,
  GatewayOfflineInstructions,
  ParsedGatewayWebhook,
  PaymentGatewayAdapter,
  RefundGatewayPaymentInput,
  RefundGatewayPaymentResult,
} from '../ports/payment-gateway.interface.js';

export interface MercadoPagoAdapterConfig {
  accessToken: string;
  webhookSecret?: string | undefined;
  apiBaseUrl?: string | undefined;
  fetchFn?: typeof fetch | undefined;
}

interface MpPaymentApiResponse {
  id: number | string;
  status: string;
  status_detail?: string;
  transaction_amount: number;
  currency_id: string;
  external_reference?: string | null;
  date_of_expiration?: string | null;
  point_of_interaction?: {
    transaction_data?: {
      bank_info?: {
        clabe?: string;
        payer?: { account_id?: string };
      };
      ticket_url?: string;
      reference_id?: string;
      e2e_id?: string;
    };
  };
  transaction_details?: {
    external_resource_url?: string;
    verification_code?: string;
  };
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

function mapMpStatus(status: string): PaymentStatus {
  switch (status) {
    case 'approved':
      return 'captured';
    case 'authorized':
      return 'authorized';
    case 'in_process':
    case 'pending':
      return 'requires_action';
    case 'cancelled':
      return 'cancelled';
    case 'rejected':
      return 'failed';
    case 'refunded':
      return 'refunded';
    case 'charged_back':
      return 'disputed';
    default:
      return 'created';
  }
}

export class MercadoPagoPaymentAdapter implements PaymentGatewayAdapter {
  public readonly gateway = 'mercadopago' as const;
  private readonly accessToken: string;
  private readonly webhookSecret?: string | undefined;
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(config: MercadoPagoAdapterConfig) {
    if (!config.accessToken) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'MERCADOPAGO_ACCESS_TOKEN requerido para MercadoPagoPaymentAdapter',
        500,
      );
    }
    this.accessToken = config.accessToken;
    this.webhookSecret = config.webhookSecret;
    this.apiBaseUrl = (config.apiBaseUrl ?? 'https://api.mercadopago.com').replace(/\/+$/, '');
    this.fetchFn = config.fetchFn ?? fetch;
  }

  private async mpRequest<T>(
    path: string,
    init: {
      method: 'GET' | 'POST' | 'PUT';
      idempotencyKey?: string | undefined;
      body?: Record<string, unknown> | undefined;
    },
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.accessToken}`,
      'Content-Type': 'application/json',
    };
    if (init.idempotencyKey) {
      headers['X-Idempotency-Key'] = init.idempotencyKey;
    }

    const res = await this.fetchFn(`${this.apiBaseUrl}${path}`, {
      method: init.method,
      headers,
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new DomainError(
        'SUPPLIER_UNAVAILABLE',
        `MercadoPago respondió HTTP ${res.status}: ${txt.slice(0, 240)}`,
        502,
      );
    }

    return (await res.json()) as T;
  }

  public async createPaymentIntent(
    input: CreateGatewayIntentInput,
  ): Promise<CreateGatewayIntentResult> {
    const amountMxn = Number((input.amountCents / 100).toFixed(2));
    const expiresAt = new Date(Date.now() + 48 * 3_600_000).toISOString();

    const payer = {
      email: input.userEmail ?? `cliente-${input.userId.slice(0, 8)}@pctienda.mx`,
    };

    let body: Record<string, unknown>;
    if (input.paymentMethodKind === 'spei') {
      body = {
        transaction_amount: amountMxn,
        description: `PC Tienda y Reparación — Orden ${input.orderNumber}`,
        payment_method_id: 'clabe',
        external_reference: input.orderId,
        date_of_expiration: expiresAt,
        payer,
      };
    } else if (input.paymentMethodKind === 'oxxo') {
      body = {
        transaction_amount: amountMxn,
        description: `PC Tienda y Reparación — Orden ${input.orderNumber}`,
        payment_method_id: 'oxxo',
        external_reference: input.orderId,
        date_of_expiration: expiresAt,
        payer,
      };
    } else {
      if (!input.gatewayTokenRef) {
        throw new DomainError(
          'VALIDATION_ERROR',
          'Pago con tarjeta MercadoPago requiere token tokenizado desde SDK cliente (R-SEC-01)',
          400,
        );
      }
      body = {
        transaction_amount: amountMxn,
        token: input.gatewayTokenRef,
        description: `PC Tienda y Reparación — Orden ${input.orderNumber}`,
        installments: 1,
        capture: input.captureMode === 'automatic',
        external_reference: input.orderId,
        payer,
      };
    }

    const mp = await this.mpRequest<MpPaymentApiResponse>('/v1/payments', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body,
    });

    const gatewayPaymentId = String(mp.id);
    let offlineInstructions: GatewayOfflineInstructions | null = null;
    if (input.paymentMethodKind === 'spei') {
      const clabe =
        mp.point_of_interaction?.transaction_data?.bank_info?.clabe ??
        mp.point_of_interaction?.transaction_data?.reference_id ??
        '';
      offlineInstructions = {
        kind: 'spei',
        referenceCode:
          mp.point_of_interaction?.transaction_data?.reference_id ?? `MP-${gatewayPaymentId}`,
        clabe: clabe || undefined,
        ticketUrl: mp.point_of_interaction?.transaction_data?.ticket_url,
        expiresAt: mp.date_of_expiration ?? expiresAt,
        warning:
          'R-CT-05 / R-PAY-01: El pedido al mayorista solo se envía cuando MercadoPago confirma el depósito SPEI vía webhook.',
      };
    } else if (input.paymentMethodKind === 'oxxo') {
      offlineInstructions = {
        kind: 'oxxo',
        referenceCode:
          mp.transaction_details?.verification_code ??
          mp.point_of_interaction?.transaction_data?.reference_id ??
          `OXXO-${gatewayPaymentId}`,
        ticketUrl:
          mp.transaction_details?.external_resource_url ??
          mp.point_of_interaction?.transaction_data?.ticket_url,
        expiresAt: mp.date_of_expiration ?? expiresAt,
        warning:
          'R-CT-05 / R-PAY-01: El ticket OXXO tiene vigencia limitada y dispara el despacho solo tras recibir webhook aprobado.',
      };
    }

    return {
      gateway: 'mercadopago',
      gatewayPaymentId,
      clientSecret: `mp_payment_${gatewayPaymentId}`,
      status: mapMpStatus(mp.status),
      offlineInstructions,
    };
  }

  public async capturePayment(input: {
    gatewayPaymentId: string;
    amountToCaptureCents?: MoneyCents | undefined;
    idempotencyKey: string;
    correlationId: string;
  }): Promise<CaptureGatewayPaymentResult> {
    const mp = await this.mpRequest<MpPaymentApiResponse>(
      `/v1/payments/${encodeURIComponent(input.gatewayPaymentId)}`,
      {
        method: 'PUT',
        idempotencyKey: input.idempotencyKey,
        body: {
          capture: true,
          ...(input.amountToCaptureCents !== undefined
            ? { transaction_amount: Number((input.amountToCaptureCents / 100).toFixed(2)) }
            : {}),
        },
      },
    );

    const currencyRaw = String(mp.currency_id ?? 'MXN').toUpperCase();
    if (currencyRaw !== 'MXN') {
      throw new DomainError('VALIDATION_ERROR', `Moneda no soportada en MercadoPago: ${currencyRaw}`, 400);
    }
    const currency: StorefrontCurrency = 'MXN';
    return {
      gatewayPaymentId: String(mp.id),
      capturedCents: decimalToMoneyCents(mp.transaction_amount, currency, 'half-even'),
      status: mapMpStatus(mp.status),
    };
  }

  public async createRefund(
    input: RefundGatewayPaymentInput,
  ): Promise<RefundGatewayPaymentResult> {
    const amountDecimal = Number((input.amountCents / 100).toFixed(2));
    const res = await this.mpRequest<{ id: number | string; amount: number }>(
      `/v1/payments/${encodeURIComponent(input.gatewayPaymentId)}/refunds`,
      {
        method: 'POST',
        idempotencyKey: input.idempotencyKey,
        body: { amount: amountDecimal },
      },
    );

    return {
      gatewayRefundId: String(res.id),
      refundedCents: decimalToMoneyCents(res.amount ?? amountDecimal, input.currency, 'half-even'),
    };
  }

  public async verifyAndParseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<ParsedGatewayWebhook> {
    if (!Buffer.isBuffer(rawBody)) {
      throw new DomainError(
        'UNAUTHORIZED',
        'rawBody debe ser Buffer crudo antes de verificar x-signature de MercadoPago',
        401,
      );
    }

    const payload = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    const dataObj = (payload['data'] as Record<string, unknown> | undefined) ?? {};
    const paymentId =
      typeof dataObj['id'] === 'string' || typeof dataObj['id'] === 'number'
        ? String(dataObj['id'])
        : typeof payload['id'] === 'string' || typeof payload['id'] === 'number'
          ? String(payload['id'])
          : '';

    if (!paymentId) {
      throw new DomainError('VALIDATION_ERROR', 'Webhook MercadoPago sin data.id', 400);
    }

    if (this.webhookSecret) {
      const sigHeader = readHeader(headers, 'x-signature');
      const requestId = readHeader(headers, 'x-request-id') ?? '';
      if (!sigHeader) {
        throw new DomainError('UNAUTHORIZED', 'Falta cabecera x-signature', 401);
      }

      const parts = Object.fromEntries(
        sigHeader.split(',').map((part) => {
          const idx = part.indexOf('=');
          return idx > 0
            ? [part.slice(0, idx).trim(), part.slice(idx + 1).trim()]
            : [part.trim(), ''];
        }),
      );

      const ts = parts['ts'];
      const v1 = parts['v1']?.toLowerCase();
      if (!ts || !v1) {
        throw new DomainError('UNAUTHORIZED', 'x-signature MercadoPago malformada', 401);
      }

      const tsNum = Number(ts);
      const nowSec = Math.floor(Date.now() / 1000);
      const normalizedTsSec = tsNum > 1e12 ? Math.floor(tsNum / 1000) : tsNum;
      if (!Number.isFinite(normalizedTsSec) || Math.abs(nowSec - normalizedTsSec) > 300) {
        throw new DomainError(
          'UNAUTHORIZED',
          'Webhook MercadoPago fuera de ventana anti-replay (300s)',
          401,
        );
      }

      const manifest = `id:${paymentId};request-id:${requestId};ts:${ts};`;
      const expectedHex = createHmac('sha256', this.webhookSecret)
        .update(manifest)
        .digest('hex')
        .toLowerCase();

      const expectedBuf = Buffer.from(expectedHex, 'hex');
      const providedBuf = /^[0-9a-f]+$/.test(v1) ? Buffer.from(v1, 'hex') : Buffer.alloc(0);
      if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
        throw new DomainError('UNAUTHORIZED', 'Firma HMAC MercadoPago inválida', 401);
      }
    }

    // Confirmación autoritativa servidor-a-servidor contra MercadoPago API
    const mp = await this.mpRequest<MpPaymentApiResponse>(
      `/v1/payments/${encodeURIComponent(paymentId)}`,
      { method: 'GET' },
    );

    const orderId = mp.external_reference ?? '';
    if (!orderId) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Pago MercadoPago ${paymentId} sin external_reference (orderId)`,
        400,
      );
    }

    const currencyRaw = String(mp.currency_id ?? 'MXN').toUpperCase();
    if (currencyRaw !== 'MXN') {
      throw new DomainError('VALIDATION_ERROR', `Moneda no soportada en webhook MercadoPago: ${currencyRaw}`, 400);
    }
    const currency: StorefrontCurrency = 'MXN';
    const amountCents = toMoneyCents(
      decimalToMoneyCents(mp.transaction_amount, currency, 'half-even'),
      currency,
    );

    let eventType: VerifiedWebhookEvent['eventType'];
    switch (mp.status) {
      case 'approved':
        eventType = 'payment_intent.succeeded';
        break;
      case 'authorized':
        eventType = 'payment_intent.amount_capturable_updated';
        break;
      case 'in_process':
      case 'pending':
        eventType = 'payment_intent.requires_action';
        break;
      case 'cancelled':
        eventType = 'payment_intent.canceled';
        break;
      case 'rejected':
        eventType = 'payment_intent.payment_failed';
        break;
      case 'refunded':
        eventType = 'charge.refunded';
        break;
      case 'charged_back':
        eventType = 'charge.dispute.created';
        break;
      default:
        eventType = 'payment_intent.created';
        break;
    }

    const providerEventId =
      typeof payload['id'] === 'string' || typeof payload['id'] === 'number'
        ? `mp_evt_${payload['id']}_${mp.status}`
        : `mp_pay_${paymentId}_${mp.status}`;

    return {
      event: {
        provider: 'mercadopago',
        providerEventId,
        eventType,
        orderId,
        gatewayPaymentId: String(mp.id),
        amountCents,
        currency,
        occurredAtUnix: Math.floor(Date.now() / 1000),
      },
      rawPayload: {
        webhook: payload,
        verifiedPayment: mp,
      },
    };
  }
}
