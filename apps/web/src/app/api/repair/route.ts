import { NextRequest, NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { CreateRepairAppointmentSchema } from '@/lib/contracts';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

export async function GET(req: NextRequest) {
  const correlationId = await getRequestCorrelationId();
  try {
    const session = await getRequestSession();
    const code = req.nextUrl.searchParams.get('code') ?? undefined;
    const tickets = await bffClient.repair.listTickets(session, code);
    return NextResponse.json({ tickets, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession());
    const body = await req.json();
    const parsed = CreateRepairAppointmentSchema.parse(body);
    const ticket = await bffClient.repair.createAppointment(parsed, session, correlationId);
    return NextResponse.json({ ticket, correlationId }, { status: 201 });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
