import { NextResponse } from 'next/server';
import { z } from 'zod';
import { bffClient } from '@/lib/bff-client';
import { FulfillmentStatusSchema } from '@/lib/contracts';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

const AdminOrderActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('REVIEW_FRAUD'),
    orderId: z.string().min(1),
    decision: z.enum(['APPROVE', 'REJECT']),
  }),
  z.object({
    action: z.literal('ADVANCE_FULFILLMENT'),
    fulfillmentId: z.string().min(1),
    nextStatus: FulfillmentStatusSchema,
  }),
  z.object({
    action: z.literal('REPLAY_DLQ'),
    dlqId: z.string().min(1),
  }),
]);

export async function GET() {
  const correlationId = await getRequestCorrelationId();
  try {
    bffClient.security.requireStaffWithMFA(await getRequestSession(), ['admin', 'warehouse']);
    const data = await bffClient.admin.listOrders();
    return NextResponse.json({ ...data, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    const staff = bffClient.security.requireStaffWithMFA(await getRequestSession(), [
      'admin',
      'warehouse',
    ]);
    const body = await req.json();
    const parsed = AdminOrderActionSchema.parse(body);

    if (parsed.action === 'REVIEW_FRAUD') {
      const order = await bffClient.admin.reviewFraudOrder(
        parsed.orderId,
        parsed.decision,
        staff,
        correlationId
      );
      return NextResponse.json({ order, correlationId });
    }

    if (parsed.action === 'ADVANCE_FULFILLMENT') {
      const fulfillment = await bffClient.admin.advanceFulfillment(
        parsed.fulfillmentId,
        parsed.nextStatus,
        staff,
        correlationId
      );
      return NextResponse.json({ fulfillment, correlationId });
    }

    const dlqJob = await bffClient.admin.replayDlq(parsed.dlqId, staff, correlationId);
    return NextResponse.json({ dlqJob, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
