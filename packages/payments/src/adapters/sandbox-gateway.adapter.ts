import crypto from 'node:crypto';
import {
  DomainError,
  VerifiedWebhookEventSchema,
  type MoneyCents,
  type PaymentGateway,
} from '@repo/contracts';
import { toMoneyCents } from '@repo/domain';
import { verifyHmacWebhookSafe } from '@repo/security';
import type {
  CaptureGatewayPaymentResult,
  CreateGatewayIntentInput,
  CreateGatewayIntentResult,
  ParsedGatewayWebhook,
  PaymentGatewayAdapter,
  RefundGatewayPaymentInput,
  RefundGatewayPaymentResult,
} from '../ports/payment-gateway.interface.js';

export class SandboxPaymentAdapter implements PaymentGatewayAdapter {
  constructor(
    public readonly gateway: PaymentGateway,
    private readonly webhookSecret?: string | undefined,
  ) {}

  public async createPaymentIntent(
    input: CreateGatewayIntentInput,
  ): Promise<CreateGatewayIntentResult> {
    const gatewayPaymentId = `pi_sbx_${this.gateway}_${input.orderId.slice(0, 8)}_${input.idempotencyKey.slice(0, 6)}`;
    const expiresAt = new Date(Date.now() + 48 * 3_600_000).toISOString();

    const offlineInstructions =
      input.paymentMethodKind === 'spei'
        ? {
            kind: 'spei' as const,
            referenceCode: `SPEI-${input.orderNumber}`,
            clabe: '646180110400991234',
            expiresAt,
            warning:
              'R-CT-05 / R-PAY-01: El apartado al mayorista se envía solo al confirmar acreditación SPEI.',
          }
        : input.paymentMethodKind === 'oxxo'
          ? {
              kind: 'oxxo' as const,
              referenceCode: `9300-4821-${input.orderNumber}`,
              expiresAt,
              warning:
                'R-CT-05 / R-PAY-01: El ticket OXXO dispara el despacho solo tras confirmación webhook.',
            }
          : null;

    return {
      gateway: this.gateway,
      gatewayPaymentId,
      clientSecret: `${gatewayPaymentId}_secret_${crypto.randomBytes(4).toString('hex')}`,
      status: input.paymentMethodKind === 'card' ? 'created' : 'requires_action',
      offlineInstructions,
    };
  }

  public async capturePayment(input: {
    gatewayPaymentId: string;
    amountToCaptureCents?: MoneyCents | undefined;
    idempotencyKey: string;
    correlationId: string;
  }): Promise<CaptureGatewayPaymentResult> {
    return {
      gatewayPaymentId: input.gatewayPaymentId,
      capturedCents: input.amountToCaptureCents ?? toMoneyCents(0),
      status: 'captured',
    };
  }

  public async createRefund(
    input: RefundGatewayPaymentInput,
  ): Promise<RefundGatewayPaymentResult> {
    return {
      gatewayRefundId: `re_sbx_${crypto.randomUUID().slice(0, 10)}`,
      refundedCents: input.amountCents,
    };
  }

  public async verifyAndParseWebhook(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<ParsedGatewayWebhook> {
    const sigRaw = headers['x-webhook-signature'] ?? headers['stripe-signature'];
    const signatureHeader = Array.isArray(sigRaw) ? sigRaw[0] : sigRaw;

    const check = verifyHmacWebhookSafe({
      rawBody,
      signatureHeader,
      secret: this.webhookSecret,
      toleranceSeconds: 300,
    });

    if (!check.valid) {
      throw new DomainError(
        'UNAUTHORIZED',
        `Firma webhook sandbox rechazada (${check.reason ?? 'inválida'})`,
        401,
      );
    }

    const parsedJson = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
    const event = VerifiedWebhookEventSchema.parse(parsedJson);
    return {
      event,
      rawPayload: parsedJson,
    };
  }
}
