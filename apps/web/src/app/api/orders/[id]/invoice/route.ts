import { NextResponse } from 'next/server';
import { z } from 'zod';
import { SatRegimenFiscalSchema, SatUsoCfdiSchema } from '@repo/tax-billing';
import { bffClient } from '@/lib/bff-client';
import { getRequestCorrelationId, getRequestSession, jsonErrorResponse } from '@/lib/http';

const EmitInvoiceRequestSchema = z
  .object({
    taxProfileId: z.string().min(1).optional(),
    usoCfdi: SatUsoCfdiSchema.optional(),
    taxId: z.string().trim().min(4).max(20).optional(),
    legalName: z.string().trim().min(2).max(254).optional(),
    taxRegime: SatRegimenFiscalSchema.optional(),
    fiscalPostalCode: z.string().trim().min(3).max(12).optional(),
  })
  .default({});

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession(req));
    const { id } = await params;
    const data = await bffClient.taxBilling.listOrderInvoices(id, session);

    const url = new URL(req.url);
    if (url.searchParams.get('download') === 'xml') {
      const targetId = url.searchParams.get('invoiceId');
      const target = targetId
        ? data.invoices.find((inv) => inv.id === targetId)
        : data.invoices[0];
      if (!target) {
        return NextResponse.json(
          { error: { code: 'NOT_FOUND', message: 'CFDI XML no encontrado' }, correlationId },
          { status: 404 },
        );
      }
      return new NextResponse(target.xmlContent, {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Disposition': `attachment; filename="CFDI_${target.invoiceSeries}${target.invoiceFolio}_${target.fiscalUuid}.xml"`,
          'x-correlation-id': correlationId,
        },
      });
    }

    return NextResponse.json({ ...data, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const correlationId = await getRequestCorrelationId(req);
  try {
    const session = bffClient.security.requireAuthenticatedUser(await getRequestSession(req));
    const { id } = await params;
    const rawBody = await req.json().catch(() => ({}));
    const parsed = EmitInvoiceRequestSchema.parse(rawBody);

    const invoice = await bffClient.taxBilling.emitOrderInvoice(id, session, {
      taxProfileId: parsed.taxProfileId,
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

    const data = await bffClient.taxBilling.listOrderInvoices(id, session);
    return NextResponse.json(
      { invoice, ...data, correlationId },
      { status: invoice.alreadyIssued ? 200 : 201 },
    );
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
