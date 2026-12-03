import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  TaxDestinationAddressSchema,
  TaxableLineInputSchema,
  type TaxDestinationAddress,
  type TaxableLineInput,
} from '@repo/tax-billing';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, jsonErrorResponse } from '@/lib/http';

const CalculateTaxRequestSchema = z.object({
  lines: z.array(TaxableLineInputSchema).min(1),
  destinationAddress: TaxDestinationAddressSchema,
  priceIncludesTax: z.boolean().optional(),
  enableMxBorderStimulus: z.boolean().optional(),
});

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const body = await req.json();
    const parsed = CalculateTaxRequestSchema.parse(body);
    const calculation = await bffClient.taxBilling.calculateTaxes(
      parsed.lines as TaxableLineInput[],
      parsed.destinationAddress as TaxDestinationAddress,
      {
        priceIncludesTax: parsed.priceIncludesTax,
        enableMxBorderStimulus: parsed.enableMxBorderStimulus,
      },
    );
    return NextResponse.json({ calculation, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
