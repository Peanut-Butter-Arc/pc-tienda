import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { OpenRmaClaimRequestSchema } from '@/lib/contracts';
import {
  getClientIpKey,
  getRequestCorrelationId,
  getRequestSession,
  jsonErrorResponse,
} from '@/lib/http';

export async function GET(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession(req));
    const rmaClaims = await bffClient.repair.listRmaClaims(session);
    return NextResponse.json({ rmaClaims, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession(req));
    await bffClient.security.enforceRateLimit(
      `${session.userId}:${getClientIpKey(req)}`,
      'REPAIR_QUOTE_OTP',
    );
    const body = await req.json();
    const parsed = OpenRmaClaimRequestSchema.parse(body);
    const rmaClaim = await bffClient.repair.openRmaClaim(parsed, session, correlationId);
    return NextResponse.json({ rmaClaim, correlationId }, { status: 201 });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
