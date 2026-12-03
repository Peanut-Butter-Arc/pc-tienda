import { NextResponse } from 'next/server';
import { z } from 'zod';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

const AdminObservabilityActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('RUN_RECONCILIATION'),
    targetDateISO: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    currency: z.enum(['MXN', 'USD']).optional(),
    injectDiscrepancyCents: z.number().int().min(0).max(100_000_000).optional(),
  }),
  z.object({
    action: z.literal('EVALUATE_SUPPLIER_HEALTH'),
    simulateCtStockRejections: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('ACK_ALERT'),
    alertId: z.string().min(1),
  }),
  z.object({
    action: z.literal('TEST_PII_LOG'),
    sampleEmail: z.string().email(),
    samplePhone: z.string().min(8),
  }),
]);

export async function GET() {
  const correlationId = await getRequestCorrelationId();
  try {
    bffClient.security.requireStaffWithMFA(await getRequestSession(), ['admin', 'ops']);
    const snapshot = await bffClient.observability.getSnapshot();
    return NextResponse.json({ ...snapshot, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    const staff = bffClient.security.requireStaffWithMFA(await getRequestSession(), [
      'admin',
      'ops',
    ]);
    const body = await req.json();
    const parsed = AdminObservabilityActionSchema.parse(body);

    if (parsed.action === 'RUN_RECONCILIATION') {
      const report = await bffClient.observability.runDailyReconciliation(
        {
          targetDateISO: parsed.targetDateISO,
          currency: parsed.currency,
          injectDiscrepancyCents: parsed.injectDiscrepancyCents,
        },
        staff,
        correlationId,
      );
      const snapshot = await bffClient.observability.getSnapshot();
      return NextResponse.json({ report, ...snapshot, correlationId });
    }

    if (parsed.action === 'EVALUATE_SUPPLIER_HEALTH') {
      const evaluation = await bffClient.observability.evaluateSupplierHealth(
        { simulateCtStockRejections: parsed.simulateCtStockRejections },
        staff,
        correlationId,
      );
      const snapshot = await bffClient.observability.getSnapshot();
      return NextResponse.json({ evaluation, ...snapshot, correlationId });
    }

    if (parsed.action === 'ACK_ALERT') {
      const alert = await bffClient.observability.acknowledgeAlert(
        parsed.alertId,
        staff,
        correlationId,
      );
      const snapshot = await bffClient.observability.getSnapshot();
      return NextResponse.json({ alert, ...snapshot, correlationId });
    }

    const logEntry = await bffClient.observability.emitTestRedactedLog(
      {
        sampleEmail: parsed.sampleEmail,
        samplePhone: parsed.samplePhone,
      },
      staff,
      correlationId,
    );
    const snapshot = await bffClient.observability.getSnapshot();
    return NextResponse.json({ logEntry, ...snapshot, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
