export class DomainError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details: Record<string, unknown> | undefined;
  public readonly correlationId: string | undefined;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>,
    correlationId?: string,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    this.correlationId = correlationId;
  }
}

export class InvalidMoneyError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INVALID_MONEY', message, 400, details, correlationId);
  }
}

export class InsufficientStockError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INSUFFICIENT_STOCK', message, 409, details, correlationId);
  }
}

export class MarginViolationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('MARGIN_VIOLATION', message, 422, details, correlationId);
  }
}

export class IncompatibleBuildError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INCOMPATIBLE_BUILD', message, 422, details, correlationId);
  }
}

export class SupplierUnavailableError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('SUPPLIER_UNAVAILABLE', message, 503, details, correlationId);
  }
}

export class CircuitBreakerOpenError extends DomainError {
  public readonly supplierId: string;

  constructor(supplierId: string, message?: string, correlationId?: string) {
    super(
      'CIRCUIT_BREAKER_OPEN',
      message ?? `Circuit breaker abierto para proveedor ${supplierId}`,
      503,
      { supplierId },
      correlationId,
    );
    this.supplierId = supplierId;
  }
}

export class RateLimitExceededError extends DomainError {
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

export class KillSwitchActiveError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('KILL_SWITCH_ACTIVE', message, 503, details, correlationId);
  }
}

export class SsrfBlockedError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('SSRF_BLOCKED', message, 403, details, correlationId);
  }
}

export interface SupplierIntegrationErrorOptions {
  supplierId: string;
  code: string;
  message: string;
  retryable: boolean;
  upstreamStatus?: number | undefined;
  details?: Record<string, unknown> | undefined;
  correlationId?: string | undefined;
}

export class SupplierIntegrationError extends DomainError {
  public readonly supplierId: string;
  public readonly retryable: boolean;
  public readonly upstreamStatus: number | undefined;

  constructor(options: SupplierIntegrationErrorOptions) {
    super(
      options.code,
      options.message,
      options.upstreamStatus ?? (options.retryable ? 503 : 422),
      {
        supplierId: options.supplierId,
        retryable: options.retryable,
        upstreamStatus: options.upstreamStatus,
        ...options.details,
      },
      options.correlationId,
    );
    this.supplierId = options.supplierId;
    this.retryable = options.retryable;
    this.upstreamStatus = options.upstreamStatus;
  }
}
