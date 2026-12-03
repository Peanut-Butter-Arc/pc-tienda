import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { DomainError } from '@/lib/contracts';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const correlationId = await getRequestCorrelationId();
  try {
    const session = await getRequestSession();
    const { id } = await params;
    const result = await bffClient.orders.getWithFulfillments(id, session);
    if (!result) {
      throw new DomainError('NOT_FOUND', 'Orden no encontrada', 404);
    }
    return NextResponse.json({ ...result, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
