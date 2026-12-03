import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { z } from 'zod';
import {
  ForbiddenError,
  MfaRequiredError,
  StaffRoleSchema,
  UnauthorizedError,
  type AuthenticatedStaff,
  type AuthenticatedUser,
  type StaffRole,
} from '../contracts/index.js';

export interface RequestContext {
  authorizationHeader?: string | null;
  accessToken?: string | null;
  verifier?: JwtVerifier;
}

export type JwtVerifier = (token: string) => Promise<JWTPayload>;

const JwtSubSchema = z.string().uuid();

/**
 * Crea un verificador criptográfico de JWT (HS256 con secreto o RS256/ES256 vía JWKS).
 * Jamás decodifica JWTs sin validar firma criptográfica (R-SEC-06).
 */
export function createJwtVerifier(config: {
  hs256Secret?: string;
  jwksUrl?: string;
  issuer?: string;
  audience?: string | string[];
}): JwtVerifier {
  if (!config.hs256Secret && !config.jwksUrl) {
    throw new UnauthorizedError('Debe configurarse hs256Secret o jwksUrl para verificar JWTs');
  }

  const jwks = config.jwksUrl ? createRemoteJWKSet(new URL(config.jwksUrl)) : null;
  const secretKey = config.hs256Secret ? new TextEncoder().encode(config.hs256Secret) : null;

  return async (token: string): Promise<JWTPayload> => {
    const verifyOptions = {
      ...(config.issuer ? { issuer: config.issuer } : {}),
      ...(config.audience ? { audience: config.audience } : {}),
    };

    try {
      if (jwks) {
        const { payload } = await jwtVerify(token, jwks, verifyOptions);
        return payload;
      }
      if (secretKey) {
        const { payload } = await jwtVerify(token, secretKey, verifyOptions);
        return payload;
      }
      throw new UnauthorizedError('Verificador JWT sin material criptográfico');
    } catch (err) {
      throw new UnauthorizedError('Token JWT inválido o expirado', {
        reason: err instanceof Error ? err.message : 'jwt_verify_failed',
      });
    }
  };
}

function extractBearerToken(ctx: RequestContext): string {
  if (ctx.accessToken && ctx.accessToken.trim().length > 0) {
    return ctx.accessToken.trim();
  }
  const header = ctx.authorizationHeader;
  if (!header) {
    throw new UnauthorizedError('Falta encabezado Authorization Bearer');
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match?.[1]) {
    throw new UnauthorizedError('Formato de Authorization Bearer inválido');
  }
  return match[1].trim();
}

/**
 * Lee el rol exclusivamente desde app_metadata (NUNCA desde user_metadata) (R-SEC-02).
 */
export function getRoleFromAppMetadata(appMetadata: unknown): StaffRole | null {
  if (typeof appMetadata !== 'object' || appMetadata === null || !('role' in appMetadata)) {
    return null;
  }
  const rawRole = (appMetadata as { role?: unknown }).role;
  const parsed = StaffRoleSchema.safeParse(rawRole);
  return parsed.success ? parsed.data : null;
}

function extractVerifiedClaims(payload: JWTPayload): AuthenticatedUser {
  const subParsed = JwtSubSchema.safeParse(payload.sub);
  if (!subParsed.success) {
    throw new UnauthorizedError('Claim sub ausente o inválido en JWT');
  }

  const rawAal = payload['aal'];
  const aal = rawAal === 'aal1' || rawAal === 'aal2' ? rawAal : null;

  const rawAppMetadata = payload['app_metadata'];
  const appRole =
    typeof rawAppMetadata === 'object' &&
    rawAppMetadata !== null &&
    'role' in rawAppMetadata &&
    typeof (rawAppMetadata as { role?: unknown }).role === 'string'
      ? (rawAppMetadata as { role: string }).role
      : null;

  return {
    userId: subParsed.data,
    email: typeof payload['email'] === 'string' ? payload['email'] : null,
    aal,
    appRole,
    sessionId: typeof payload['session_id'] === 'string' ? payload['session_id'] : null,
  };
}

export function resolveOptionalDefaultVerifier(ctx: RequestContext): JwtVerifier | null {
  if (ctx.verifier) {
    return ctx.verifier;
  }
  const issuer = process.env['SUPABASE_JWT_ISSUER'];
  const audience = process.env['SUPABASE_JWT_AUDIENCE'];
  const envSecret = process.env['SUPABASE_JWT_SECRET'];
  if (envSecret && envSecret.length >= 16) {
    return createJwtVerifier({
      hs256Secret: envSecret,
      ...(issuer ? { issuer } : {}),
      ...(audience ? { audience } : {}),
    });
  }
  const jwksUrl =
    process.env['SUPABASE_JWKS_URL'] ??
    (process.env['SUPABASE_URL'] && process.env['SANDBOX_MODE'] === 'false'
      ? `${process.env['SUPABASE_URL'].replace(/\/$/, '')}/auth/v1/.well-known/jwks.json`
      : undefined);
  if (jwksUrl) {
    return createJwtVerifier({
      jwksUrl,
      ...(issuer ? { issuer } : {}),
      ...(audience ? { audience } : {}),
    });
  }
  return null;
}

function resolveDefaultVerifier(ctx: RequestContext): JwtVerifier {
  const verifier = resolveOptionalDefaultVerifier(ctx);
  if (!verifier) {
    throw new UnauthorizedError(
      'No se proporcionó verificador JWT ni SUPABASE_JWT_SECRET / SUPABASE_JWKS_URL válido'
    );
  }
  return verifier;
}

export async function verifyBearerJwtToClaims(
  ctx: RequestContext
): Promise<{ user: AuthenticatedUser; rawPayload: JWTPayload }> {
  const token = extractBearerToken(ctx);
  const verifier = resolveDefaultVerifier(ctx);
  const rawPayload = await verifier(token);
  return {
    user: extractVerifiedClaims(rawPayload),
    rawPayload,
  };
}

export async function requireAuthenticatedUser(ctx: RequestContext): Promise<AuthenticatedUser> {
  const token = extractBearerToken(ctx);
  const verifier = resolveDefaultVerifier(ctx);
  const payload = await verifier(token);
  return extractVerifiedClaims(payload);
}

/**
 * Exige usuario autenticado, rol interno en app_metadata (jamás user_metadata) y MFA AAL2 (R-SEC-02, R-SEC-06).
 */
export async function requireStaffWithMFA(
  ctx: RequestContext,
  allowedRoles: readonly StaffRole[]
): Promise<AuthenticatedStaff> {
  if (allowedRoles.length === 0) {
    throw new ForbiddenError('No hay roles autorizados configurados para este recurso');
  }

  const token = extractBearerToken(ctx);
  const verifier = resolveDefaultVerifier(ctx);
  const payload = await verifier(token);
  const user = extractVerifiedClaims(payload);

  // Ignora explícitamente user_metadata incluso si un usuario intentó inyectar role='admin' allí.
  const staffRole = getRoleFromAppMetadata(payload['app_metadata']);
  if (!staffRole || !allowedRoles.includes(staffRole)) {
    throw new ForbiddenError('Rol interno no autorizado (se valida únicamente app_metadata.role)', {
      requiredRoles: allowedRoles,
    });
  }

  if (user.aal !== 'aal2') {
    throw new MfaRequiredError(
      'Acceso denegado: los roles internos requieren verificación MFA activa (aal2)',
      { currentAal: user.aal }
    );
  }

  return {
    ...user,
    staffRole,
    aal: 'aal2',
  };
}
