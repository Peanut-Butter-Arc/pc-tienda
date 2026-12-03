import { NextResponse, type NextRequest } from 'next/server';
import {
  resolveSessionFromRequest,
  SESSION_COOKIE_NAME,
  StaffRoleSchema,
  UnauthorizedError,
  type SessionUser,
} from '@repo/security';
import {
  createSupabaseMiddlewareClient,
  extractSessionFromSupabaseClient,
  getSupabasePublicEnv,
} from '@/lib/supabase/server';

function buildCspHeader(): string {
  const sbEnv = getSupabasePublicEnv();
  const extraConnectSources: string[] = [];
  const extraImgSources: string[] = [];

  if (sbEnv) {
    try {
      const origin = new URL(sbEnv.url).origin;
      const wsOrigin = origin.replace(/^http/i, 'ws');
      extraConnectSources.push(origin, wsOrigin);
      extraImgSources.push(origin);
    } catch {
      // Ignore malformed env url in CSP helper
    }
  }

  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com https://sdk.mercadopago.com",
    "style-src 'self' 'unsafe-inline'",
    ["img-src 'self' data: blob:", ...extraImgSources].join(' '),
    "font-src 'self' data:",
    "frame-src 'self' https://js.stripe.com https://hooks.stripe.com https://www.mercadopago.com",
    [
      "connect-src 'self' https://api.stripe.com https://api.mercadopago.com",
      ...extraConnectSources,
    ].join(' '),
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function applySecurityHeaders(response: NextResponse, correlationId: string): NextResponse {
  response.headers.set('x-correlation-id', correlationId);
  response.headers.set('Content-Security-Policy', buildCspHeader());
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  return response;
}

/**
 * R-SEC-06 / R-ARCH-06: Middleware unificado Next.js 16+ (proxy.ts).
 * - Inyecta x-correlation-id y CSP dinámica (Stripe, MercadoPago y Supabase HTTPS/WSS)
 * - Refresca cookies SSR de Supabase Auth
 * - Exige rol staff + MFA (aal2) para /api/admin/** y rutas /admin/** en producción
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const incomingCorrelationId = request.headers.get('x-correlation-id');
  const correlationId =
    incomingCorrelationId && incomingCorrelationId.length >= 8
      ? incomingCorrelationId
      : crypto.randomUUID();

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-correlation-id', correlationId);

  let response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  const pathname = request.nextUrl.pathname;
  const sandboxMode = process.env.SANDBOX_MODE !== 'false';
  const sessionCookie = sandboxMode
    ? request.cookies.get(SESSION_COOKIE_NAME)?.value
    : undefined;
  const authorizationHeader = request.headers.get('authorization');

  let session: SessionUser | null = null;
  let bearerAuthFailed = false;
  try {
    session = await resolveSessionFromRequest({
      authorizationHeader,
      sessionCookie,
    });
  } catch (err) {
    if (err instanceof UnauthorizedError || pathname.startsWith('/api/admin')) {
      bearerAuthFailed = true;
    }
  }

  // Si no vino Bearer JWT ni cookie sandbox, verificamos y refrescamos sesión Supabase SSR
  if (!bearerAuthFailed) {
    const supabase = createSupabaseMiddlewareClient(
      request,
      () => response,
      (nextRes) => {
        response = nextRes;
      },
      NextResponse,
    );
    if (supabase && !session) {
      session = await extractSessionFromSupabaseClient(supabase);
    }
  }

  // Bloqueo rápido en borde para /api/admin/** sin sesión staff + MFA (aal2)
  if (pathname.startsWith('/api/admin')) {
    if (bearerAuthFailed || !session) {
      return applySecurityHeaders(
        NextResponse.json(
          {
            error: {
              code: 'UNAUTHORIZED',
              message: 'Sesión requerida para acceder a endpoints administrativos.',
            },
            correlationId,
          },
          { status: 401 },
        ),
        correlationId,
      );
    }

    const staffRoleCheck = StaffRoleSchema.safeParse(session.appMetadata.role);
    if (!staffRoleCheck.success || session.aal !== 'aal2') {
      return applySecurityHeaders(
        NextResponse.json(
          {
            error: {
              code: !staffRoleCheck.success ? 'FORBIDDEN' : 'MFA_REQUIRED',
              message:
                'R-SEC-06: Se requiere rol interno verificado en app_metadata y MFA activo (aal2).',
            },
            correlationId,
          },
          { status: 403 },
        ),
        correlationId,
      );
    }
  }

  // En modo live (SANDBOX_MODE=false), proteger páginas /admin con redirección a /login o MFA
  if (!sandboxMode && pathname.startsWith('/admin')) {
    if (!session) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/login';
      loginUrl.searchParams.set('next', pathname);
      return applySecurityHeaders(NextResponse.redirect(loginUrl), correlationId);
    }
    const staffRoleCheck = StaffRoleSchema.safeParse(session.appMetadata.role);
    if (!staffRoleCheck.success) {
      const homeUrl = request.nextUrl.clone();
      homeUrl.pathname = '/';
      homeUrl.search = '';
      return applySecurityHeaders(NextResponse.redirect(homeUrl), correlationId);
    }
    if (session.aal !== 'aal2') {
      const mfaUrl = request.nextUrl.clone();
      mfaUrl.pathname = '/cuenta/seguridad';
      mfaUrl.searchParams.set('mfaRequired', '1');
      mfaUrl.searchParams.set('next', pathname);
      return applySecurityHeaders(NextResponse.redirect(mfaUrl), correlationId);
    }
  }

  return applySecurityHeaders(response, correlationId);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
