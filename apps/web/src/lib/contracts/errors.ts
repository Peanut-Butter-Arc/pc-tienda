export type DomainErrorCode =
  | 'INSUFFICIENT_STOCK'
  | 'INCOMPATIBLE_BUILD'
  | 'MARGIN_VIOLATION'
  | 'FRAUD_BLOCKED'
  | 'INVALID_STATE_TRANSITION'
  | 'SUPPLIER_UNAVAILABLE'
  | 'KILL_SWITCH_ACTIVE'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'MFA_REQUIRED'
  | 'RATE_LIMITED'
  | 'INVALID_OTP'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT';

export class DomainError extends Error {
  public readonly code: DomainErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: DomainErrorCode,
    message: string,
    statusCode?: number,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode ?? toHttpStatus(code);
    this.details = details;
  }
}

export class InsufficientStockError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INSUFFICIENT_STOCK', message, 409, details);
  }
}

export class IncompatibleBuildError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INCOMPATIBLE_BUILD', message, 422, details);
  }
}

export class MarginViolationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('MARGIN_VIOLATION', message, 422, details);
  }
}

export class FraudBlockedError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('FRAUD_BLOCKED', message, 403, details);
  }
}

export class InvalidStateTransitionError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INVALID_STATE_TRANSITION', message, 409, details);
  }
}

export function toHttpStatus(code: DomainErrorCode): number {
  switch (code) {
    case 'VALIDATION_ERROR':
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
