import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

export async function GET() {
  const correlationId = await getRequestCorrelationId();
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession());
    const orders = await bffClient.orders.listForCustomer(session.userId);
    return NextResponse.json({ orders, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
