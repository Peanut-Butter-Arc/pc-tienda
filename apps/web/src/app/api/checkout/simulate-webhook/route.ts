import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { DomainError, VerifiedWebhookEventSchema } from '@/lib/contracts';
import { getRequestCorrelationId, jsonErrorResponse } from '@/lib/http';

/**
 * R-PAY-01 / R-PAY-02 / R-SEC-04 (Error Mortal #1):
 * Lee SIEMPRE el raw Buffer antes de parsear JSON, verifica firma HMAC en tiempo
 * constante y ventana anti-replay <= 300s, y procesa de manera idempotente.
 */
export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const rawBuffer = Buffer.from(await req.arrayBuffer());
    const signatureHeader =
      req.headers.get('x-webhook-signature') ?? req.headers.get('stripe-signature');

    const verification = bffClient.security.verifyHmacWebhook({
      rawBody: rawBuffer,
      signatureHeader,
      toleranceSeconds: 300,
    });

    if (!verification.valid) {
      throw new DomainError(
        'UNAUTHORIZED',
        `Firma webhook rechazada (${verification.reason ?? 'inválida'}).`,
        401
      );
    }

    const parsedJson = JSON.parse(rawBuffer.toString('utf8')) as unknown;
    const event = VerifiedWebhookEventSchema.parse(parsedJson);

    const result = await bffClient.checkout.processVerifiedWebhook(event, correlationId);
    return NextResponse.json({ ...result, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
