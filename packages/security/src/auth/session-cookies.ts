import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  ForbiddenError,
  MfaRequiredError,
  SessionUserSchema,
  StaffRoleSchema,
  UnauthorizedError,
  UserRoleSchema,
  type SessionUser,
  type StaffRole,
} from '../contracts/index.js';
import {
  getRoleFromAppMetadata,
  resolveOptionalDefaultVerifier,
  verifyBearerJwtToClaims,
  type JwtVerifier,
} from './session-guards.js';

export const SESSION_COOKIE_NAME = 'pc_tienda_session';

const DEV_FALLBACK_SESSION_SECRET = 'dev-sandbox-session-secret-change-in-prod-32chars';

export function getSessionSecret(explicitSecret?: string): string {
  if (explicitSecret && explicitSecret.length >= 16) {
    return explicitSecret;
  }
  const envSecret = process.env['APP_SESSION_SECRET'];
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  if (process.env['NODE_ENV'] === 'production' && process.env['SANDBOX_MODE'] === 'false') {
    throw new UnauthorizedError('APP_SESSION_SECRET debe configurarse en producción (min 16 chars)');
  }
  return DEV_FALLBACK_SESSION_SECRET;
}

/**
 * Firma una cookie de sesión BFF con HMAC-SHA256 sobre payload base64url.
 * Útil en modo sandbox/BFF mientras preserva exactamente el contrato appMetadata + aal.
 */
export function signSessionToken(
  user: Omit<SessionUser, 'exp'>,
  ttlOrOptions:
    | number
    | { ttlSeconds?: number; secret?: string; nowEpochSeconds?: number } = 60 * 60 * 8
): string {
  const opts = typeof ttlOrOptions === 'number' ? { ttlSeconds: ttlOrOptions } : ttlOrOptions;
  const ttlSeconds = opts.ttlSeconds ?? 60 * 60 * 8;
  const now = opts.nowEpochSeconds ?? Math.floor(Date.now() / 1000);

  const payload: SessionUser = SessionUserSchema.parse({
    ...user,
    exp: now + ttlSeconds,
  });

  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getSessionSecret(opts.secret))
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

/**
 * Verifica cookie HMAC de sesión en tiempo constante y lee rol exclusivamente desde appMetadata (R-SEC-02).
 */
export function verifySessionToken(
  token: string | undefined | null,
  secretOrOptions?: string | { secret?: string; nowEpochSeconds?: number }
): SessionUser | null {
  if (!token) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    return null;
  }

  const opts =
    typeof secretOrOptions === 'string' ? { secret: secretOrOptions } : (secretOrOptions ?? {});
  const secret = getSessionSecret(opts.secret);

  const expectedSig = createHmac('sha256', secret).update(encodedPayload).digest('base64url');
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');

  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const rawJson = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as unknown;
    const parsed = SessionUserSchema.safeParse(rawJson);
    if (!parsed.success) {
      return null;
    }
    const now = opts.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
    if (parsed.data.exp < now) {
      return null;
    }
    return {
      ...parsed.data,
      authSource: 'cookie',
    };
  } catch {
    return null;
  }
}

export function assertAuthenticatedSession(session: SessionUser | null): SessionUser {
  if (!session) {
    throw new UnauthorizedError('Debes iniciar sesión para continuar');
  }
  return session;
}

/**
 * Exige rol interno autorizado en app_metadata y MFA AAL2 sobre una sesión ya resuelta (R-SEC-02, R-SEC-06).
 */
export function assertStaffSessionWithMFA(
  session: SessionUser | null,
  allowedRoles: readonly StaffRole[] = ['admin', 'technician', 'warehouse', 'ops']
): SessionUser {
  const user = assertAuthenticatedSession(session);
  const roleParsed = StaffRoleSchema.safeParse(user.appMetadata.role);

  if (!roleParsed.success || !allowedRoles.includes(roleParsed.data)) {
    throw new ForbiddenError(
      'Acceso restringido al personal autorizado de PC Tienda y Reparación',
      { requiredRoles: allowedRoles }
    );
  }

  if (user.aal !== 'aal2') {
    throw new MfaRequiredError(
      'Se requiere verificación MFA (aal2) para acceder al panel interno',
      { currentAal: user.aal }
    );
  }

  return user;
}

export interface HybridSessionRequestContext {
  authorizationHeader?: string | null;
  accessToken?: string | null;
  sessionCookie?: string | null;
  verifier?: JwtVerifier;
  cookieSecret?: string;
  allowCookieFallback?: boolean;
}

/**
 * Resuelve sesión en modo híbrido (R-SEC-02 / R-SEC-06):
 * 1) Si llega Bearer JWT / accessToken y hay verificador o SUPABASE_JWT_SECRET/JWKS, valida firma JWT
 *    (rechazando con 401 si es inválido; jamás degrada silenciosamente a cookie).
 * 2) En caso contrario, valida la cookie HMAC BFF/Sandbox si allowCookieFallback !== false.
 */
export async function resolveSessionFromRequest(
  ctx: HybridSessionRequestContext
): Promise<SessionUser | null> {
  const hasBearerHeader = Boolean(ctx.authorizationHeader?.trim());
  const hasAccessToken = Boolean(ctx.accessToken?.trim());

  if (hasBearerHeader || hasAccessToken) {
    const verifier = resolveOptionalDefaultVerifier({
      authorizationHeader: ctx.authorizationHeader,
      accessToken: ctx.accessToken,
      verifier: ctx.verifier,
    });

    if (verifier) {
      const { user, rawPayload } = await verifyBearerJwtToClaims({
        authorizationHeader: ctx.authorizationHeader,
        accessToken: ctx.accessToken,
        verifier,
      });

      const staffRole = getRoleFromAppMetadata(rawPayload['app_metadata']);
      const roleParsed = UserRoleSchema.safeParse(staffRole ?? user.appRole ?? 'customer');
      const resolvedRole = roleParsed.success ? roleParsed.data : 'customer';
      const exp = typeof rawPayload.exp === 'number' ? rawPayload.exp : Math.floor(Date.now() / 1000) + 3600;
      const userMetadata = rawPayload['user_metadata'];
      const displayName =
        typeof userMetadata === 'object' &&
        userMetadata !== null &&
        'display_name' in userMetadata &&
        typeof (userMetadata as { display_name?: unknown }).display_name === 'string'
          ? (userMetadata as { display_name: string }).display_name
          : user.email ?? user.userId;

      return {
        userId: user.userId,
        displayName,
        email: user.email ?? `${user.userId}@pctienda.local`,
        appMetadata: {
          role: resolvedRole,
        },
        aal: user.aal === 'aal2' ? 'aal2' : 'aal1',
        exp,
        authSource: 'jwt',
      };
    }

    throw new UnauthorizedError('Token Bearer recibido sin verificador JWT configurado');
  }

  if (ctx.allowCookieFallback === false) {
    return null;
  }

  return verifySessionToken(ctx.sessionCookie, ctx.cookieSecret);
}
