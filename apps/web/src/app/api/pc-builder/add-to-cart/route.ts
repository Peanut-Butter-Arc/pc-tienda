import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { IncompatibleBuildError, PcBuildValidateRequestSchema } from '@/lib/contracts';
import { getRequestCorrelationId, jsonErrorResponse } from '@/lib/http';

/**
 * addPcBuildToCartAction (R-DROP-05 & R-ARCH-03):
 * Valida compatibilidad autoritativamente en servidor, asigna build_group_id
 * y opcionalmente incluye SKU LOCAL_PC_ASSEMBLY.
 */
export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    const body = await req.json();
    const parsed = PcBuildValidateRequestSchema.parse(body);
    const { report, components, estimatedSubtotalCents } = await bffClient.pcBuilder.validate(
      parsed.componentIds,
      parsed.includeAssembly
    );

    if (!report.compatible) {
      throw new IncompatibleBuildError(
        'No se puede agregar un armado con incompatibilidades críticas al carrito.',
        { blockers: report.blockers }
      );
    }

    const buildGroupId = `build_${crypto.randomUUID().slice(0, 8)}`;
    const itemsToAdd = components.map((c) => ({
      productId: c.id,
      quantity: 1,
      buildGroupId,
    }));

    if (parsed.includeAssembly) {
      const { products } = await bffClient.catalog.list();
      const assemblyProd = products.find(
        (p) => p.id === 'prod_service_assembly' || p.category === 'SERVICE',
      );
      itemsToAdd.push({
        productId: assemblyProd?.id ?? 'prod_service_assembly',
        quantity: 1,
        buildGroupId,
      });
    }

    return NextResponse.json({
      buildGroupId,
      items: itemsToAdd,
      report,
      estimatedSubtotalCents,
      correlationId,
    });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
