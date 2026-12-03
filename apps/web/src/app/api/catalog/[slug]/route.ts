import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { DomainError } from '@/lib/contracts';
import { getClientIpKey, getRequestCorrelationId, jsonErrorResponse } from '@/lib/http';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  const correlationId = await getRequestCorrelationId();
  try {
    bffClient.security.enforceRateLimit(getClientIpKey(req), 'PUBLIC_CATALOG');
    const { slug } = await params;
    const product = await bffClient.catalog.getBySlug(slug);
    if (!product) {
      throw new DomainError('NOT_FOUND', `Producto "${slug}" no encontrado`, 404);
    }
    return NextResponse.json({ product, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
