import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, jsonErrorResponse } from '@/lib/http';

function headersToRecord(headers: Headers): Record<string, string | string[] | undefined> {
  const record: Record<string, string | string[] | undefined> = {};
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value;
  });
  return record;
}

/**
 * Webhook oficial de MercadoPago (R-PAY-01 / R-SEC-04):
 * - Lee raw Buffer, valida HMAC `x-signature` y confirma estado real S2S contra API MercadoPago
 * - Delega en `@repo/payments` -> `commitPaymentWebhook` + Double-Entry Ledger + Outbox
 */
export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const rawBody = Buffer.from(await req.arrayBuffer());
    const result = await bffClient.payments.handleRawGatewayWebhook(
      'mercadopago',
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
