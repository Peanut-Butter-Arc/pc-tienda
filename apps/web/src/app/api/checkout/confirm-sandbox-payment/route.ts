import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { bffClient } from '@/lib/bff-client';
import { DomainError, VerifiedWebhookEventSchema } from '@/lib/contracts';
import {
  getRequestCorrelationId,
  getRequestSession,
  isSandboxEnabled,
  jsonErrorResponse,
} from '@/lib/http';

const SandboxPaymentConfirmSchema = z.object({
  orderId: z.string().min(1),
  paymentMethodToken: z.string().min(4),
  providerEventId: z.string().min(4).optional(),
});

/**
 * Simulador server-side de pasarela (solo SANDBOX_MODE):
 * Recibe un token de método de pago (nunca PAN/CVV, R-SEC-01), lee el monto oficial
 * de la orden en servidor, firma un evento webhook HMAC-SHA256 y lo procesa vía
 * el mismo verificador criptográfico que producción (R-PAY-01).
 */
export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    if (!isSandboxEnabled()) {
      throw new DomainError('FORBIDDEN', 'Simulador deshabilitado fuera de sandbox.', 403);
    }

    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession());
    const body = await req.json();
    const { orderId, providerEventId } = SandboxPaymentConfirmSchema.parse(body);

    const data = await bffClient.orders.getWithFulfillments(orderId, session);
    if (!data) {
      throw new DomainError('NOT_FOUND', 'Orden no encontrada', 404);
    }

    const eventPayload = VerifiedWebhookEventSchema.parse({
      provider: data.order.gateway,
      providerEventId: providerEventId ?? `evt_sbx_${crypto.randomUUID().slice(0, 10)}`,
      eventType: 'payment_intent.succeeded',
      orderId: data.order.id,
      amountCents: data.order.totalCents,
      currency: data.order.currency,
      occurredAtUnix: Math.floor(Date.now() / 1000),
    });

    const rawBody = Buffer.from(JSON.stringify(eventPayload), 'utf8');
    const signatureHeader = bffClient.security.signWebhookPayload(rawBody);
    const check = bffClient.security.verifyHmacWebhook({ rawBody, signatureHeader });
    if (!check.valid) {
      throw new DomainError('UNAUTHORIZED', 'Fallo de verificación HMAC interna', 401);
    }

    const processed = await bffClient.checkout.processVerifiedWebhook(eventPayload, correlationId);
    return NextResponse.json({
      ...processed,
      webhookEventId: eventPayload.providerEventId,
      correlationId,
    });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
