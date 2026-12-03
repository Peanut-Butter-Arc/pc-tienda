import { z } from 'zod';
import {
  CurrencyISOSchema,
  DomainError,
  MoneyCentsSchema,
  PaymentGatewaySchema,
  type CurrencyISO,
  type MoneyCents,
} from '@repo/contracts';

export const LogLevelSchema = z.enum(['debug', 'info', 'warn', 'error', 'fatal']);
export type LogLevel = z.infer<typeof LogLevelSchema>;

export const ScopedLoggerContextSchema = z.object({
  correlationId: z.string().trim().min(1, 'correlationId obligatorio para trazabilidad (R-ARCH-06)'),
  module: z.string().trim().min(1, 'module obligatorio en createScopedLogger'),
  actorId: z.string().trim().min(1).optional(),
  service: z.string().trim().min(1).optional(),
  traceId: z.string().regex(/^[a-f0-9]{32}$/i).optional(),
  spanId: z.string().regex(/^[a-f0-9]{16}$/i).optional(),
});
export type ScopedLoggerContext = z.infer<typeof ScopedLoggerContextSchema>;

export interface StructuredLogEntry {
  ts: string;
  level: LogLevel;
  service: string;
  module: string;
  correlationId: string;
  actorId?: string | undefined;
  traceId?: string | undefined;
  spanId?: string | undefined;
  message: string;
  meta?: Record<string, unknown> | undefined;
}

export type SpanKind = 'INTERNAL' | 'SERVER' | 'CLIENT' | 'PRODUCER' | 'CONSUMER';
export type SpanStatusCode = 'UNSET' | 'OK' | 'ERROR';
export type SpanAttributeValue = string | number | boolean;

export interface OTelSpanEvent {
  name: string;
  timeUnixNano: string;
  attributes?: Record<string, SpanAttributeValue> | undefined;
}

export interface OTelSpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId?: string | undefined;
  name: string;
  kind: SpanKind;
  serviceName: string;
  correlationId?: string | undefined;
  startTimeUnixNano: string;
  endTimeUnixNano?: string | undefined;
  durationMs?: number | undefined;
  status: {
    code: SpanStatusCode;
    message?: string | undefined;
  };
  attributes: Record<string, SpanAttributeValue>;
  events: OTelSpanEvent[];
}

export const AlertSeveritySchema = z.enum(['P1', 'CRITICAL', 'WARNING', 'INFO']);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export const AlertCategorySchema = z.enum([
  'RECONCILIATION_DISCREPANCY',
  'SUPPLIER_HEALTH',
  'DLQ',
  'SECURITY',
  'SYSTEM_SLA',
]);
export type AlertCategory = z.infer<typeof AlertCategorySchema>;

export interface AlertDeliveryResult {
  channel: 'slack' | 'discord' | 'email' | 'webhook' | 'console' | 'audit_log' | 'database' | 'memory';
  delivered: boolean;
  errorMessage?: string | undefined;
}

export interface ObservabilityAlertInput {
  severity: AlertSeverity;
  category: AlertCategory;
  title: string;
  message: string;
  correlationId: string;
  metadata?: Record<string, unknown> | undefined;
  occurredAtIso?: string | undefined;
}

export interface ObservabilityAlertRecord {
  id: string;
  severity: AlertSeverity;
  category: AlertCategory;
  title: string;
  message: string;
  channelsNotified: string[];
  deliveryResults: AlertDeliveryResult[];
  metadata: Record<string, unknown>;
  correlationId: string;
  acknowledgedAtIso: string | null;
  acknowledgedBy: string | null;
  createdAtIso: string;
}

export function normalizeTargetDateISO(rawDate: string): string {
  const trimmed = rawDate.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(trimmed);
  if (!match) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `Fecha objetivo inválida para conciliación (${rawDate}); se esperaba YYYY-MM-DD`,
      400,
    );
  }
  const year = Number.parseInt(match[1] ?? '0', 10);
  const month = Number.parseInt(match[2] ?? '0', 10);
  const day = Number.parseInt(match[3] ?? '0', 10);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `Fecha de calendario inexistente para conciliación: ${rawDate}`,
      400,
    );
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

export const OrderPaidSnapshotSchema = z.object({
  orderId: z.string().min(1),
  orderNumber: z.string().min(1),
  totalCents: MoneyCentsSchema,
  refundedCents: MoneyCentsSchema.default(0 as MoneyCents),
  currency: CurrencyISOSchema.default('MXN'),
  status: z.string().min(1),
  paidAtIso: z.string().min(1),
});
export type OrderPaidSnapshot = z.infer<typeof OrderPaidSnapshotSchema>;

export const GatewaySettlementRecordSchema = z.object({
  id: z.string().min(1),
  gateway: PaymentGatewaySchema,
  settlementRef: z.string().min(1),
  orderId: z.string().nullable(),
  paymentId: z.string().nullable().optional(),
  gatewayPaymentId: z.string().nullable().optional(),
  grossCents: MoneyCentsSchema,
  feeCents: MoneyCentsSchema.default(0 as MoneyCents),
  netCents: MoneyCentsSchema,
  refundedCents: MoneyCentsSchema.default(0 as MoneyCents),
  currency: CurrencyISOSchema.default('MXN'),
  settledAtIso: z.string().min(1),
});
export type GatewaySettlementRecord = z.infer<typeof GatewaySettlementRecordSchema>;

export const FulfillmentCostExpectationSchema = z.object({
  fulfillmentOrderId: z.string().min(1),
  orderId: z.string().min(1),
  supplierId: z.string().min(1),
  supplierCode: z.string().optional(),
  supplierOrderId: z.string().nullable().optional(),
  status: z.string().min(1),
  expectedProductCostCents: MoneyCentsSchema,
  expectedShippingCents: MoneyCentsSchema.default(0 as MoneyCents),
  expectedTotalCents: MoneyCentsSchema,
  currency: CurrencyISOSchema.default('MXN'),
  acceptedAtIso: z.string().min(1),
});
export type FulfillmentCostExpectation = z.infer<typeof FulfillmentCostExpectationSchema>;

export const SupplierInvoiceRecordSchema = z.object({
  id: z.string().min(1),
  supplierId: z.string().min(1),
  supplierCode: z.string().optional(),
  fulfillmentOrderId: z.string().nullable(),
  supplierOrderId: z.string().nullable().optional(),
  invoiceFolio: z.string().min(1),
  cfdiUuid: z.string().nullable().optional(),
  billedCents: MoneyCentsSchema,
  shippingBilledCents: MoneyCentsSchema.default(0 as MoneyCents),
  taxCents: MoneyCentsSchema.default(0 as MoneyCents),
  currency: CurrencyISOSchema.default('MXN'),
  billedAtIso: z.string().min(1),
});
export type SupplierInvoiceRecord = z.infer<typeof SupplierInvoiceRecordSchema>;

export interface LedgerTransactionBalanceRow {
  transactionId: string;
  referenceType: string;
  referenceId: string;
  currency: CurrencyISO;
  debitCents: number;
  creditCents: number;
  cashClearingDebitCents: number;
  revenueCreditCents: number;
  gatewayFeesDebitCents: number;
  cogsSupplierDebitCents: number;
  refundsDebitCents: number;
}

export const ReconciliationDiscrepancyTypeSchema = z.enum([
  'MISSING_GATEWAY_SETTLEMENT',
  'ORPHAN_GATEWAY_SETTLEMENT',
  'ORDER_VS_SETTLEMENT_AMOUNT_MISMATCH',
  'MISSING_SUPPLIER_INVOICE',
  'ORPHAN_SUPPLIER_INVOICE',
  'SUPPLIER_COST_OVERRUN',
  'LEDGER_IMBALANCE',
  'ORDER_VS_LEDGER_MISMATCH',
]);
export type ReconciliationDiscrepancyType = z.infer<typeof ReconciliationDiscrepancyTypeSchema>;

export interface ReconciliationDiscrepancy {
  type: ReconciliationDiscrepancyType;
  severity: AlertSeverity;
  referenceId: string;
  orderId?: string | undefined;
  fulfillmentOrderId?: string | undefined;
  supplierId?: string | undefined;
  expectedCents: number;
  actualCents: number;
  deltaCents: number;
  currency: CurrencyISO;
  description: string;
}

export interface ReconciliationReport {
  id: string;
  targetDateISO: string;
  currency: CurrencyISO;
  status: 'MATCHED' | 'DISCREPANCY_FOUND';
  ordersPaidCount: number;
  ordersPaidCents: MoneyCents;
  gatewaySettledGrossCents: MoneyCents;
  gatewayFeesCents: MoneyCents;
  gatewaySettledNetCents: MoneyCents;
  supplierExpectedCostCents: MoneyCents;
  supplierInvoicedCents: MoneyCents;
  ledgerCashDebitCents: MoneyCents;
  ledgerRevenueCreditCents: MoneyCents;
  ledgerImbalanceCents: number;
  discrepancyCents: MoneyCents;
  discrepancies: ReconciliationDiscrepancy[];
  alertTriggered: boolean;
  correlationId: string;
  executedAtIso: string;
}

export type SupplierCircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface SupplierDispatchTelemetrySample {
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  isEnabled: boolean;
  totalDispatches: number;
  acceptedDispatches: number;
  postPurchaseStockRejections: number;
  http5xxOrTimeouts: number;
  p95LatencyMs: number;
  currentPriorityRank: number;
  currentSlaScore: number;
  currentCircuitState: SupplierCircuitState;
}

export type SupplierHealthAction = 'NONE' | 'DEGRADED_PRIORITY' | 'OPENED_CIRCUIT';

export interface SupplierHealthEvaluation {
  supplierId: string;
  supplierCode: string;
  totalDispatches: number;
  acceptedDispatches: number;
  postPurchaseStockRejections: number;
  http5xxOrTimeouts: number;
  rejectionRateBps: number;
  errorRateBps: number;
  p95LatencyMs: number;
  previousPriorityRank: number;
  newPriorityRank: number;
  previousSlaScore: number;
  newSlaScore: number;
  previousCircuitState: SupplierCircuitState;
  newCircuitState: SupplierCircuitState;
  actionTaken: SupplierHealthAction;
  alertTriggered: boolean;
  reason: string | null;
}

export interface SupplierHealthEvaluationReport {
  evaluatedAtIso: string;
  correlationId: string;
  windowMinutes: number;
  minSamples: number;
  degradeRejectionRateBps: number;
  openCircuitRejectionRateBps: number;
  openCircuitErrorRateBps: number;
  highLatencyThresholdMs: number;
  suppliers: SupplierHealthEvaluation[];
  alertsTriggeredCount: number;
}

export class ObservabilityConfigurationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('VALIDATION_ERROR', message, 500, details);
  }
}

export function assertSafeIntegerCents(value: number, label: string): MoneyCents {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new DomainError(
      'INVALID_MONEY',
      `R-ARCH-01: ${label} debe ser entero no negativo seguro en centavos (recibido: ${value})`,
      400,
    );
  }
  return value as MoneyCents;
}
