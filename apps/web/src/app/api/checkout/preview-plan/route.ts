import { NextResponse } from 'next/server';
import { z } from 'zod';
import { bffClient } from '@/lib/bff-client';
import { AddressDTOSchema, CartItemInputSchema } from '@/lib/contracts';
import { getRequestCorrelationId, jsonErrorResponse } from '@/lib/http';

const PreviewPlanSchema = z.object({
  items: z.array(CartItemInputSchema).min(1),
  shippingAddress: AddressDTOSchema.partial().extend({
    postalCode: z.string().regex(/^\d{5}$/).default('03100'),
  }),
  includeAssembly: z.boolean().default(false),
});

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    const body = await req.json();
    const parsed = PreviewPlanSchema.parse(body);

    const plan = await bffClient.checkout.previewSplitPlan(
      parsed.items,
      {
        fullName: parsed.shippingAddress.fullName ?? 'Preview',
        phone: parsed.shippingAddress.phone ?? '5512345678',
        street: parsed.shippingAddress.street ?? 'Av. Universidad',
        extNumber: parsed.shippingAddress.extNumber ?? '100',
        neighborhood: parsed.shippingAddress.neighborhood ?? 'Del Valle',
        city: parsed.shippingAddress.city ?? 'Ciudad de México',
        state: parsed.shippingAddress.state ?? 'CDMX',
        postalCode: parsed.shippingAddress.postalCode,
      },
      parsed.includeAssembly
    );

    return NextResponse.json({ splitPlan: plan, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
