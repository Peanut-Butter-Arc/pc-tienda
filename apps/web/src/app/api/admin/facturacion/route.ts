import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  SatCancellationMotiveSchema,
  SatRegimenFiscalSchema,
  SatUsoCfdiSchema,
  TaxDestinationAddressSchema,
  TaxableLineInputSchema,
  type TaxDestinationAddress,
  type TaxableLineInput,
} from '@repo/tax-billing';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

const AdminTaxBillingActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('EMIT_INVOICE'),
    orderId: z.string().min(1),
    taxId: z.string().trim().min(4).max(20).optional(),
    legalName: z.string().trim().min(2).max(254).optional(),
    taxRegime: SatRegimenFiscalSchema.optional(),
    usoCfdi: SatUsoCfdiSchema.optional(),
    fiscalPostalCode: z.string().trim().min(3).max(12).optional(),
  }),
  z.object({
    action: z.literal('CANCEL_INVOICE'),
    invoiceId: z.string().min(1),
    motive: SatCancellationMotiveSchema,
    replacementFiscalUuid: z.string().nullable().optional(),
  }),
  z.object({
    action: z.literal('SIMULATE_TAX'),
    lines: z.array(TaxableLineInputSchema).min(1),
    destinationAddress: TaxDestinationAddressSchema,
    priceIncludesTax: z.boolean().optional(),
    enableMxBorderStimulus: z.boolean().optional(),
  }),
]);

export async function GET(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    bffClient.security.requireStaffWithMFA(await getRequestSession(req), ['admin', 'ops']);
    const snapshot = await bffClient.taxBilling.getAdminSnapshot();
    return NextResponse.json({ ...snapshot, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const staff = bffClient.security.requireStaffWithMFA(await getRequestSession(req), [
      'admin',
      'ops',
    ]);
    const body = await req.json();
    const parsed = AdminTaxBillingActionSchema.parse(body);

    if (parsed.action === 'EMIT_INVOICE') {
      const invoice = await bffClient.taxBilling.emitOrderInvoice(parsed.orderId, staff, {
        usoCfdi: parsed.usoCfdi,
        ...(parsed.taxId
          ? {
              taxProfileOverride: {
                taxId: parsed.taxId,
                legalName: parsed.legalName,
                taxRegime: parsed.taxRegime,
                defaultUsoCfdi: parsed.usoCfdi,
                fiscalPostalCode: parsed.fiscalPostalCode,
              },
            }
          : {}),
        correlationId,
      });
      const snapshot = await bffClient.taxBilling.getAdminSnapshot();
      return NextResponse.json({ invoice, ...snapshot, correlationId });
    }

    if (parsed.action === 'CANCEL_INVOICE') {
      const invoice = await bffClient.taxBilling.cancelOrderInvoice(
        {
          invoiceId: parsed.invoiceId,
          motive: parsed.motive,
          replacementFiscalUuid: parsed.replacementFiscalUuid,
        },
        staff,
        correlationId,
      );
      const snapshot = await bffClient.taxBilling.getAdminSnapshot();
      return NextResponse.json({ invoice, ...snapshot, correlationId });
    }

    const calculation = await bffClient.taxBilling.calculateTaxes(
      parsed.lines as TaxableLineInput[],
      parsed.destinationAddress as TaxDestinationAddress,
      {
        priceIncludesTax: parsed.priceIncludesTax,
        enableMxBorderStimulus: parsed.enableMxBorderStimulus,
      },
    );
    const snapshot = await bffClient.taxBilling.getAdminSnapshot();
    return NextResponse.json({ calculation, ...snapshot, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
