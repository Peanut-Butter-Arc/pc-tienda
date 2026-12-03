import { NextResponse } from 'next/server';
import { z } from 'zod';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

const AdjustInventorySchema = z.object({
  productId: z.string().min(1),
  delta: z.number().int().min(-50).max(50),
});

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    const staff = bffClient.security.requireStaffWithMFA(await getRequestSession(), [
      'admin',
      'warehouse',
    ]);
    const body = await req.json();
    const parsed = AdjustInventorySchema.parse(body);
    const product = await bffClient.admin.adjustLocalStock(
      parsed.productId,
      parsed.delta,
      staff,
      correlationId
    );
    return NextResponse.json({ product, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
