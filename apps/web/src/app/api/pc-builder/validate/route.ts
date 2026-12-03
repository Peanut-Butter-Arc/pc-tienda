import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import { PcBuildValidateRequestSchema } from '@/lib/contracts';
import { getRequestCorrelationId, jsonErrorResponse } from '@/lib/http';

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    const body = await req.json();
    const parsed = PcBuildValidateRequestSchema.parse(body);
    const result = await bffClient.pcBuilder.validate(
      parsed.componentIds,
      parsed.includeAssembly
    );
    return NextResponse.json({ ...result, correlationId });
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}
