import { NextResponse } from 'next/server';
import { bffClient } from '@/lib/bff-client';
import {
  getRequestCorrelationId,
  getRequestSession,
  isSandboxEnabled,
} from '@/lib/http';
import { createSupabaseServerClient, getSupabasePublicEnv } from '@/lib/supabase/server';

export async function GET(req?: Request) {
  const correlationId = await getRequestCorrelationId(req);
  const session = await getRequestSession(req);
  return NextResponse.json({
    session,
    sandboxMode: isSandboxEnabled(),
    supabaseConfigured: getSupabasePublicEnv() !== null,
    correlationId,
  });
}

export async function DELETE(req?: Request) {
  const correlationId = await getRequestCorrelationId(req);
  const supabase = await createSupabaseServerClient();
  if (supabase) {
    await supabase.auth.signOut().catch(() => undefined);
  }
  const response = NextResponse.json({ ok: true, correlationId });
  response.cookies.delete(bffClient.security.SESSION_COOKIE_NAME);
  return response;
}
