import { NextResponse } from 'next/server';
import { z } from 'zod';
import { bffClient, SessionUser } from '@/lib/bff-client';
import { DomainError } from '@/lib/contracts';
import {
  getClientIpKey,
  getRequestCorrelationId,
  getRequestSession,
  isSandboxEnabled,
  jsonErrorResponse,
} from '@/lib/http';

const PERSONAS: Record<string, Omit<SessionUser, 'exp'>> = {
  cliente_a: {
    userId: 'usr_cliente_a',
    displayName: 'Carlos M. (Cliente A)',
    email: 'carlos.mendoza@ejemplo.mx',
    appMetadata: { role: 'customer' },
    aal: 'aal1',
  },
  cliente_b: {
    userId: 'usr_cliente_b',
    displayName: 'Ana L. (Cliente B)',
    email: 'ana.lopez@ejemplo.mx',
    appMetadata: { role: 'customer' },
    aal: 'aal1',
  },
  staff_sin_mfa: {
    userId: 'usr_staff_nomfa',
    displayName: 'Cuenta Técnica (Sin MFA aal1)',
    email: 'sinmfa@pctienda.mx',
    appMetadata: { role: 'technician' },
    aal: 'aal1',
  },
  tech_mfa: {
    userId: 'usr_tech_1',
    displayName: 'Ing. Sofía Hernández (Técnico MFA)',
    email: 'sofia.hdz@pctienda.mx',
    appMetadata: { role: 'technician' },
    aal: 'aal2',
  },
  admin_mfa: {
    userId: 'usr_admin_1',
    displayName: 'Luis Ortega (Admin MFA)',
    email: 'admin@pctienda.mx',
    appMetadata: { role: 'admin' },
    aal: 'aal2',
  },
};

const SwitchPersonaSchema = z.object({
  persona: z.enum(['cliente_a', 'cliente_b', 'staff_sin_mfa', 'tech_mfa', 'admin_mfa']),
});

export async function GET() {
  const correlationId = await getRequestCorrelationId();
  const session = await getRequestSession();
  return NextResponse.json({
    session,
    sandboxMode: isSandboxEnabled(),
    correlationId,
  });
}

export async function POST(req: Request) {
  const correlationId = await getRequestCorrelationId();
  try {
    if (!isSandboxEnabled()) {
      throw new DomainError(
        'FORBIDDEN',
        'Demo session switcher deshabilitado fuera de SANDBOX_MODE.',
        403
      );
    }

    await bffClient.security.enforceRateLimit(getClientIpKey(req), 'AUTH_LOGIN');
    const body = await req.json();
    const { persona } = SwitchPersonaSchema.parse(body);
    const profile = PERSONAS[persona];
    if (!profile) {
      throw new DomainError('NOT_FOUND', 'Persona sandbox no encontrada', 404);
    }

    const token = bffClient.security.signSessionToken(profile);
    const res = NextResponse.json({ session: profile, correlationId });
    res.cookies.set(bffClient.security.SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 8,
    });
    return res;
  } catch (error) {
    return jsonErrorResponse(error, correlationId);
  }
}

export async function DELETE() {
  const correlationId = await getRequestCorrelationId();
  const res = NextResponse.json({ session: null, correlationId });
  res.cookies.delete(bffClient.security.SESSION_COOKIE_NAME);
  return res;
}
