import {
  CurrencyISOSchema,
  DomainError,
  MoneyCentsSchema,
  type CurrencyISO,
  type DomainErrorCode,
  type MoneyCents,
} from '@repo/contracts';
import {
  addMoney,
  applyBasisPoints,
  multiplyMoneyInt,
  toMoneyCents,
} from '@repo/domain';

export {
  CurrencyISOSchema,
  DomainError,
  MoneyCentsSchema,
  addMoney,
  applyBasisPoints,
  multiplyMoneyInt,
  toMoneyCents,
  type CurrencyISO,
  type DomainErrorCode,
  type MoneyCents,
};

/**
 * Alias de compatibilidad hacia atrás para consumidores previos de @repo/repair-rma.
 */
export const multiplyMoney = multiplyMoneyInt;

const REPAIR_CODE_TO_DOMAIN_CODE: Record<string, DomainErrorCode> = {
  INVALID_REPAIR_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  QUOTE_APPROVAL_REQUIRED: 'INVALID_STATE_TRANSITION',
  INVALID_OTP: 'INVALID_OTP',
  SERIAL_MISMATCH: 'VALIDATION_ERROR',
  INTAKE_VALIDATION_ERROR: 'VALIDATION_ERROR',
  INCOMPATIBLE_PC_BUILD: 'INCOMPATIBLE_BUILD',
  RMA_VALIDATION_ERROR: 'VALIDATION_ERROR',
  REPAIR_TICKET_NOT_FOUND: 'NOT_FOUND',
  REPAIR_QUOTE_NOT_FOUND: 'NOT_FOUND',
  RMA_CASE_NOT_FOUND: 'NOT_FOUND',
  ASSEMBLY_JOB_NOT_FOUND: 'NOT_FOUND',
  QUOTE_LOCKED_AFTER_PAYMENT: 'CONFLICT',
  QUOTE_NOT_PENDING: 'CONFLICT',
  DUPLICATE_SERIAL_IN_BATCH: 'CONFLICT',
  SERIAL_ALREADY_REGISTERED: 'CONFLICT',
  PAYMENT_REQUIRED_FOR_DELIVERY: 'CONFLICT',
  EMPTY_REPAIR_QUOTE: 'VALIDATION_ERROR',
  DELIVERY_SIGNATURE_REQUIRED: 'VALIDATION_ERROR',
  INVALID_FULFILLMENT_ITEM: 'VALIDATION_ERROR',
  EMPTY_SERIAL_LIST: 'VALIDATION_ERROR',
  INVALID_SERIAL_FORMAT: 'VALIDATION_ERROR',
  WARRANTY_EXPIRED: 'CONFLICT',
  INVALID_RMA_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
};

function resolveDomainErrorCode(code: string, httpStatus: number): DomainErrorCode {
  const mapped = REPAIR_CODE_TO_DOMAIN_CODE[code];
  if (mapped) return mapped;
  if (httpStatus === 401) return 'UNAUTHORIZED';
  if (httpStatus === 403) return 'FORBIDDEN';
  if (httpStatus === 404) return 'NOT_FOUND';
  if (httpStatus === 409) return 'CONFLICT';
  if (httpStatus === 429) return 'RATE_LIMITED';
  if (httpStatus === 503) return 'SUPPLIER_UNAVAILABLE';
  return 'VALIDATION_ERROR';
}

export class RepairDomainError extends DomainError {
  public readonly repairCode: string;

  constructor(
    code: string,
    message: string,
    httpStatus = 400,
    details?: Record<string, unknown>,
    correlationId?: string,
  ) {
    const domainCode = resolveDomainErrorCode(code, httpStatus);
    super(
      domainCode,
      message,
      httpStatus,
      { repairCode: code, ...details },
      correlationId,
    );
    this.repairCode = code;
  }

  public get httpStatus(): number {
    return this.statusCode;
  }
}

export class InvalidRepairStateTransitionError extends RepairDomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INVALID_REPAIR_STATE_TRANSITION', message, 409, details, correlationId);
  }
}

export class QuoteApprovalRequiredError extends RepairDomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('QUOTE_APPROVAL_REQUIRED', message, 409, details, correlationId);
  }
}

export class InvalidOtpError extends RepairDomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INVALID_OTP', message, 422, details, correlationId);
  }
}

export class SerialMismatchError extends RepairDomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('SERIAL_MISMATCH', message, 422, details, correlationId);
  }
}

export class IntakeValidationError extends RepairDomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INTAKE_VALIDATION_ERROR', message, 422, details, correlationId);
  }
}

export class IncompatiblePcBuildError extends RepairDomainError {
  constructor(message: string, details?: Record<string, unknown>, correlationId?: string) {
    super('INCOMPATIBLE_PC_BUILD', message, 422, details, correlationId);
  }
}
