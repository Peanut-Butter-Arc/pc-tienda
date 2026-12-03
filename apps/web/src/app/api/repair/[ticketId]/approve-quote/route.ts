import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { ApproveRepairQuoteRequestSchema } from '@/lib/contracts';
import {
  getClientIpKey,
  getRequestCorrelationId,
  getRequestSession,
  jsonErrorResponse,
} from '@/lib/http';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ ticketId: string }> }
) {
  const correlationId = await getRequestCorrelationId();
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession(req));
    await bffClient.security.enforceRateLimit(
      `${session.userId}:${getClientIpKey(req)}`,
      'REPAIR_QUOTE_OTP'
    );

    const { ticketId } = await params;
    const body = await req.json();
    const parsed = ApproveRepairQuoteRequestSchema.parse(body);

    const ticket = await bffClient.repair.approveQuote(ticketId, parsed, session, correlationId);
    return NextResponse.json({ ticket, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
