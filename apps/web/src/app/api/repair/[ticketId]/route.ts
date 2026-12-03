import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { DomainError } from '@/lib/contracts';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ ticketId: string }> }
) {
  const correlationId = await getRequestCorrelationId();
  try {
    const session = await getRequestSession();
    const { ticketId } = await params;
    const ticket = await bffClient.repair.getTicket(ticketId, session);
    if (!ticket) {
      throw new DomainError('NOT_FOUND', 'Ticket de reparación no encontrado', 404);
    }
    return NextResponse.json({ ticket, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
