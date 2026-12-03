import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { PrepareCheckoutRequestSchema } from '@/lib/contracts';
import {
  getClientIpKey,
  getRequestCorrelationId,
  getRequestSession,
  jsonErrorResponse,
} from '@/lib/http';

/**
 * POST /api/checkout/prepare (prepareCheckoutHandler):
 * Zod -> Rate Limit -> Auth -> Compatibilidad (Equipo 0) ->
 * Live Check (Equipo 2) -> Reserva Atómica (Equipo 3) -> PaymentIntent (Equipo 4).
 */
export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession(req));
    await bffClient.security.enforceRateLimit(
      `${session.userId}:${getClientIpKey(req)}`,
      'CHECKOUT_PREPARE'
    );

    const body = await req.json();
    const parsed = PrepareCheckoutRequestSchema.parse(body);
    const prepared = await bffClient.checkout.prepare(parsed, session, correlationId);

    return NextResponse.json({ ...prepared, correlationId }, { status: 201 });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
