import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { DomainError } from '@/lib/contracts';
import { getRequestCorrelationId, jsonErrorResponse } from '@/lib/http';

function headersToRecord(headers: Headers): Record<string, string | string[] | undefined> {
  const record: Record<string, string | string[] | undefined> = {};
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value;
  });
  return record;
}

/**
 * Webhook oficial de Stripe (R-PAY-01 / R-SEC-04):
 * - Lee SIEMPRE `rawBuffer` sin parsear JSON antes de validar firma `stripe-signature`
 * - Delega en `@repo/payments` -> `commitPaymentWebhook` + Double-Entry Ledger + Outbox
 */
export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const rawBody = Buffer.from(await req.arrayBuffer());
    const signature = req.headers.get('stripe-signature');
    if (!signature) {
      throw new DomainError(
        'UNAUTHORIZED',
        'Cabecera stripe-signature faltante en webhook de Stripe.',
        401,
      );
    }

    const result = await bffClient.payments.handleRawGatewayWebhook(
      'stripe',
      rawBody,
      headersToRecord(req.headers),
    );

    return NextResponse.json({
      received: true,
      alreadyProcessed: result.alreadyProcessed,
      orderId: result.orderId,
      eventType: result.event.eventType,
      nextOrderStatus: result.nextOrderStatus,
      correlationId,
    });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
