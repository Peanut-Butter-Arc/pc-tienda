import { cookies, headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { bffClient, type SessionUser } from './bff-client';
import { DomainError } from './contracts';
import { resolveSupabaseSession } from './supabase/server';

interface DomainErrorLike {
  code: string;
  message: string;
  statusCode: number;
  details?: Record<string, unknown>;
}

function isDomainErrorLike(error: unknown): error is DomainErrorLike {
  if (error instanceof DomainError) {
    return true;
  }
  if (!(error instanceof Error)) {
    return false;
  }
  const candidate = error as Partial<DomainErrorLike>;
  return (
    typeof candidate.code === 'string' &&
    typeof candidate.statusCode === 'number' &&
    candidate.statusCode >= 400 &&
    candidate.statusCode <= 599
  );
}

function extractCookieValueFromHeader(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return undefined;
}

export async function getRequestSession(req?: Request): Promise<SessionUser | null> {
  let authorizationHeader = req?.headers.get('authorization') ?? null;
  let sessionCookie = isSandboxEnabled()
    ? extractCookieValueFromHeader(
        req?.headers.get('cookie') ?? null,
        bffClient.security.SESSION_COOKIE_NAME,
      )
    : undefined;

  if (!req) {
    try {
      const cookieStore = await cookies();
      const headerStore = await headers();
      authorizationHeader = headerStore.get('authorization');
      if (isSandboxEnabled()) {
        sessionCookie = cookieStore.get(bffClient.security.SESSION_COOKIE_NAME)?.value;
      }
    } catch {
      // Called outside Next.js request scope (e.g. unit test without Request arg)
    }
  } else if (!sessionCookie && isSandboxEnabled()) {
    try {
      const cookieStore = await cookies();
      sessionCookie = cookieStore.get(bffClient.security.SESSION_COOKIE_NAME)?.value;
    } catch {
      // Request header cookie already inspected
    }
  }

  const resolved = await bffClient.security.resolveSessionFromRequest({
    authorizationHeader,
    sessionCookie,
  });
  if (resolved) {
    return resolved;
  }

  return resolveSupabaseSession();
}

export async function getRequestCorrelationId(req?: Request): Promise<string> {
  if (req) {
    return req.headers.get('x-correlation-id') ?? crypto.randomUUID();
  }
  try {
    const headerStore = await headers();
    return headerStore.get('x-correlation-id') ?? crypto.randomUUID();
  } catch {
    return crypto.randomUUID();
  }
}

export function getClientIpKey(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0]?.trim() || '127.0.0.1';
  }
  return req.headers.get('x-real-ip') ?? '127.0.0.1';
}

export function jsonErrorResponse(error: unknown, correlationId: string): NextResponse {
  if (isDomainErrorLike(error)) {
    const headersInit: HeadersInit = { 'x-correlation-id': correlationId };
    if (error.code === 'RATE_LIMITED' && typeof error.details?.retryAfterSeconds === 'number') {
      headersInit['Retry-After'] = String(error.details.retryAfterSeconds);
    }
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
        correlationId,
      },
      { status: error.statusCode, headers: headersInit }
    );
  }

  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message: error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
          details: { issues: error.issues },
        },
        correlationId,
      },
      { status: 400, headers: { 'x-correlation-id': correlationId } }
    );
  }

  const msg = error instanceof Error ? error.message : 'Error interno del servidor';
  return NextResponse.json(
    {
      error: {
        code: 'INTERNAL_ERROR',
        message: msg,
      },
      correlationId,
    },
    { status: 500, headers: { 'x-correlation-id': correlationId } }
  );
}

export function isSandboxEnabled(): boolean {
  return process.env.SANDBOX_MODE !== 'false';
}
