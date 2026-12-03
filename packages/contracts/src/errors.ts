import { z } from 'zod';

export const DomainErrorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'INVALID_MONEY',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'MFA_REQUIRED',
  'FRAUD_BLOCKED',
  'NOT_FOUND',
  'INSUFFICIENT_STOCK',
  'INVALID_STATE_TRANSITION',
  'CONFLICT',
  'INCOMPATIBLE_BUILD',
  'MARGIN_VIOLATION',
  'INVALID_OTP',
  'RATE_LIMITED',
  'SUPPLIER_UNAVAILABLE',
  'KILL_SWITCH_ACTIVE',
]);
export type DomainErrorCode = z.infer<typeof DomainErrorCodeSchema>;

/**
 * Mapeo canónico de códigos de dominio a códigos de estado HTTP.
 */
export function toHttpStatus(code: DomainErrorCode): number {
  switch (code) {
    case 'VALIDATION_ERROR':
    case 'INVALID_MONEY':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
    case 'MFA_REQUIRED':
    case 'FRAUD_BLOCKED':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'INSUFFICIENT_STOCK':
    case 'INVALID_STATE_TRANSITION':
    case 'CONFLICT':
      return 409;
    case 'INCOMPATIBLE_BUILD':
    case 'MARGIN_VIOLATION':
    case 'INVALID_OTP':
      return 422;
    case 'RATE_LIMITED':
      return 429;
    case 'SUPPLIER_UNAVAILABLE':
    case 'KILL_SWITCH_ACTIVE':
      return 503;
  }
}

export const ErrorResponseDTOSchema = z.object({
  code: DomainErrorCodeSchema,
  message: z.string().min(1),
  statusCode: z.number().int().min(400).max(599),
  correlationId: z.string().optional(),
  details: z.record(z.unknown()).optional(),
});
export type ErrorResponseDTO = z.infer<typeof ErrorResponseDTOSchema>;

/**
 * Error base tipado para todo el dominio y fronteras entre módulos.
 */
export class DomainError extends Error {
  public readonly code: DomainErrorCode;
  public readonly statusCode: number;
  public readonly details: Record<string, unknown> | undefined;
  public readonly correlationId: string | undefined;

  constructor(
    code: DomainErrorCode,
    message: string,
    statusCode?: number,
    details?: Record<string, unknown>,
    correlationId?: string,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode ?? toHttpStatus(code);
    this.details = details;
    this.correlationId = correlationId;
  }

  public toJSON(): ErrorResponseDTO {
    return {
      code: this.code,
      message: this.message,
      statusCode: this.statusCode,
      ...(this.correlationId !== undefined ? { correlationId: this.correlationId } : {}),
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('VALIDATION_ERROR', message, 400, details, correlationId);
  }
}

export class InvalidMoneyError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INVALID_MONEY', message, 400, details, correlationId);
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message = 'No autenticado', details?: Record<string, unknown>, correlationId?: string) {
    super('UNAUTHORIZED', message, 401, details, correlationId);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = 'Acceso denegado', details?: Record<string, unknown>, correlationId?: string) {
    super('FORBIDDEN', message, 403, details, correlationId);
  }
}

export class MfaRequiredError extends DomainError {
  constructor(
    message = 'Se requiere autenticación multifactor (AAL2)',
    details?: Record<string, unknown>,
    correlationId?: string,
  ) {
    super('MFA_REQUIRED', message, 403, details, correlationId);
  }
}

export class FraudBlockedError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('FRAUD_BLOCKED', message, 403, details, correlationId);
  }
}

export class NotFoundError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('NOT_FOUND', message, 404, details, correlationId);
  }
}

export class InsufficientStockError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INSUFFICIENT_STOCK', message, 409, details, correlationId);
  }
}

export class InvalidStateTransitionError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INVALID_STATE_TRANSITION', message, 409, details, correlationId);
  }
}

export class ConflictError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('CONFLICT', message, 409, details, correlationId);
  }
}

export class IncompatibleBuildError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INCOMPATIBLE_BUILD', message, 422, details, correlationId);
  }
}

export class MarginViolationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('MARGIN_VIOLATION', message, 422, details, correlationId);
  }
}

export class InvalidOtpError extends DomainError {
  constructor(message = 'Código OTP inválido o expirado', details?: Record<string, unknown>, correlationId?: string) {
    super('INVALID_OTP', message, 422, details, correlationId);
  }
}

export class RateLimitedError extends DomainError {
  public readonly retryAfterSeconds: number;

  constructor(
    message: string,
    retryAfterSeconds = 60,
    details?: Record<string, unknown>,
    correlationId?: string,
  ) {
    super('RATE_LIMITED', message, 429, { retryAfterSeconds, ...details }, correlationId);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class SupplierUnavailableError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('SUPPLIER_UNAVAILABLE', message, 503, details, correlationId);
  }
}

export class KillSwitchActiveError extends DomainError {
  constructor(scope: string, details?: Record<string, unknown>, correlationId?: string) {
    super(
      'KILL_SWITCH_ACTIVE',
      `Operación bloqueada por kill-switch operativo: ${scope}`,
      503,
      { scope, ...details },
      correlationId,
    );
  }
}
