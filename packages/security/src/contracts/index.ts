import { z } from 'zod';

export const StaffRoleSchema = z.enum(['admin', 'technician', 'warehouse', 'ops']);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

export const UserRoleSchema = z.enum(['customer', 'admin', 'technician', 'warehouse', 'ops']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const AuthAalSchema = z.enum(['aal1', 'aal2']);
export type AuthAal = z.infer<typeof AuthAalSchema>;

export const SessionUserSchema = z.object({
  userId: z.string().min(1),
  displayName: z.string().min(1),
  email: z.string().email(),
  appMetadata: z.object({
    role: UserRoleSchema,
  }),
  aal: AuthAalSchema,
  exp: z.number().int().positive(),
  authSource: z.enum(['jwt', 'cookie']).optional(),
});
export type SessionUser = z.infer<typeof SessionUserSchema>;

export const FraudRiskLevelSchema = z.enum(['LOW', 'MEDIUM', 'HIGH']);
export type FraudRiskLevel = z.infer<typeof FraudRiskLevelSchema>;

export const FraudActionSchema = z.enum([
  'AUTO_APPROVE',
  'REQUIRE_3DS',
  'HOLD_FOR_MANUAL_REVIEW',
]);
export type FraudAction = z.infer<typeof FraudActionSchema>;

export interface AuthenticatedUser {
  userId: string;
  email: string | null;
  aal: 'aal1' | 'aal2' | null;
  appRole: string | null;
  sessionId: string | null;
}

export interface AuthenticatedStaff extends AuthenticatedUser {
  staffRole: StaffRole;
  aal: 'aal2';
}

export interface EncryptedBlob {
  algorithm: 'aes-256-gcm';
  keyVersion: number;
  ivB64: string;
  authTagB64: string;
  ciphertextB64: string;
}

export interface WebhookVerificationResult {
  valid: true;
  timestampEpochSeconds: number;
  matchedSignature: string;
}

export type WebhookSafeVerificationResult =
  | WebhookVerificationResult
  | {
      valid: false;
      reason: string;
    };

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtEpochMs: number;
  retryAfterSeconds: number;
}

export const AuditLogInputSchema = z.object({
  actorId: z.string().uuid().nullable().optional(),
  actorRole: z.string().nullable().optional(),
  action: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  beforeState: z.record(z.unknown()).nullable().optional(),
  afterState: z.record(z.unknown()).nullable().optional(),
  ipAddress: z.string().nullable().optional(),
  correlationId: z.string().uuid(),
});
export type AuditLogInput = z.input<typeof AuditLogInputSchema>;

export type DomainErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'MFA_REQUIRED'
  | 'RATE_LIMITED'
  | 'INVALID_OTP'
  | 'VALIDATION_ERROR'
  | 'SSRF_BLOCKED'
  | 'EXTERNAL_FETCH_FAILED'
  | 'WEBHOOK_SIGNATURE_INVALID'
  | 'ENCRYPTION_ERROR';

export class DomainError extends Error {
  public readonly code: DomainErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: DomainErrorCode,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('UNAUTHORIZED', message, 401, details);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('FORBIDDEN', message, 403, details);
  }
}

export class MfaRequiredError extends DomainError {
  constructor(message = 'Se requiere autenticación multifactor (AAL2) para staff', details?: Record<string, unknown>) {
    super('MFA_REQUIRED', message, 403, details);
  }
}

export class RateLimitExceededError extends DomainError {
  public readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number, details?: Record<string, unknown>) {
    super('RATE_LIMITED', message, 429, { retryAfterSeconds, ...details });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class InvalidOtpError extends DomainError {
  constructor(message = 'Código OTP inválido o expirado', details?: Record<string, unknown>) {
    super('INVALID_OTP', message, 422, details);
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('VALIDATION_ERROR', message, 400, details);
  }
}

export class SsrfBlockedError extends DomainError {
  constructor(url: string, reason: string) {
    super('SSRF_BLOCKED', `URL bloqueada por política anti-SSRF (R-SEC-07): ${reason}`, 403, {
      url,
      reason,
    });
  }
}

export class WebhookVerificationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('WEBHOOK_SIGNATURE_INVALID', message, 401, details);
  }
}

export class EncryptionError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('ENCRYPTION_ERROR', message, 500, details);
  }
}

export class ExternalAssetFetchError extends DomainError {
  constructor(message: string, statusCode = 502, details?: Record<string, unknown>) {
    super('EXTERNAL_FETCH_FAILED', message, statusCode, details);
  }
}
