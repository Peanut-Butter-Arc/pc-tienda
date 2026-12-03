import { NextResponse } from 'next/server';
import { z } from 'zod';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

const UpdateSupplierFlagsSchema = z.object({
  action: z.enum(['UPDATE_FLAGS', 'PROBE_CT', 'SYNC_CT_CATALOG']).optional(),
  sampleSku: z.string().trim().min(2).max(60).optional(),
  warehouseCode: z.string().trim().min(2).max(10).optional(),
  dropshippingEnabled: z.boolean().optional(),
  simulateSupplierOutage: z.boolean().optional(),
  simulatePriceSpikePct: z.number().min(0).max(100).optional(),
  minMarginBps: z.number().int().min(100).max(4000).optional(),
  defaultSafetyBuffer: z.number().int().min(0).max(10).optional(),
  toggleSupplierCode: z.enum(['CT_INTERNACIONAL', 'CVA_BACKUP']).optional(),
  supplierKillSwitch: z.boolean().optional(),
  supplierCircuitOpen: z.boolean().optional(),
});

export async function GET() {
  const correlationId = await getRequestCorrelationId();
  try {
    bffClient.security.requireStaffWithMFA(await getRequestSession(), ['admin', 'warehouse']);
    const data = await bffClient.admin.listSuppliersAndFlags();
    return NextResponse.json({ ...data, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const staff = bffClient.security.requireStaffWithMFA(await getRequestSession(req), ['admin']);
    const body = await req.json();
    const parsed = UpdateSupplierFlagsSchema.parse(body);

    if (parsed.action === 'PROBE_CT') {
      const ctProbe = await bffClient.admin.probeCtConnection({
        sampleSku: parsed.sampleSku,
        warehouseCode: parsed.warehouseCode,
      });
      return NextResponse.json({ ctProbe, correlationId });
    }

    if (parsed.action === 'SYNC_CT_CATALOG') {
      const ctSync = await bffClient.admin.syncCtCatalog();
      return NextResponse.json({ ctSync, correlationId });
    }

    const updated = await bffClient.admin.updateSupplierOrRuntimeFlags(
      parsed,
      staff,
      correlationId
    );
    return NextResponse.json({ ...updated, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
