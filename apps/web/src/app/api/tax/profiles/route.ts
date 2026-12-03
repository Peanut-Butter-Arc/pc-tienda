import { NextResponse } from 'next/server';
import { CustomerTaxProfileInputSchema } from '@repo/tax-billing';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

const UpsertProfileBodySchema = CustomerTaxProfileInputSchema.omit({ customerId: true });

export async function GET(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession(req));
    const profiles = await bffClient.taxBilling.listCustomerProfiles(session.userId);
    return NextResponse.json({ profiles, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession(req));
    const body = await req.json();
    const parsed = UpsertProfileBodySchema.parse(body);
    const profile = await bffClient.taxBilling.upsertCustomerProfile(
      {
        ...parsed,
        customerId: session.userId,
      },
      session,
      correlationId,
    );
    return NextResponse.json({ profile, correlationId }, { status: 201 });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
