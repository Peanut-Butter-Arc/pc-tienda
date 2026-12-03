import type { CurrencyISO } from '@repo/contracts';
import type {
  FulfillmentCostExpectation,
  GatewaySettlementRecord,
  LedgerTransactionBalanceRow,
  ObservabilityAlertInput,
  ObservabilityAlertRecord,
  OrderPaidSnapshot,
  ReconciliationReport,
  ScopedLoggerContext,
  StructuredLogEntry,
  SupplierCircuitState,
  SupplierDispatchTelemetrySample,
  SupplierHealthAction,
  SupplierInvoiceRecord,
} from '../contracts/index.js';

export interface LogTransport {
  write(entry: StructuredLogEntry): void;
}

export interface StructuredLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  fatal(message: string, meta?: Record<string, unknown>): void;
  child(overrides: Partial<ScopedLoggerContext>): StructuredLogger;
  getContext(): Readonly<ScopedLoggerContext>;
}

export interface ObservabilityAlertChannel {
  readonly channel: 'slack' | 'discord' | 'email' | 'webhook' | 'console' | 'audit_log' | 'database' | 'memory';
  send(alert: ObservabilityAlertInput): Promise<void>;
}

export interface ObservabilityAlertStore {
  saveAlert(record: ObservabilityAlertRecord): Promise<void>;
  listRecentAlerts(limit?: number): Promise<ObservabilityAlertRecord[]>;
  acknowledgeAlert(alertId: string, staffId: string, atIso: string): Promise<ObservabilityAlertRecord | null>;
}

export interface ObservabilityAuditPort {
  writeAuditLog(entry: {
    actorId: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    entityId: string;
    beforeState?: Record<string, unknown> | null | undefined;
    afterState?: Record<string, unknown> | null | undefined;
    correlationId: string;
  }): Promise<void>;
}

export interface ReconciliationDataRepository {
  listPaidOrdersForDate(targetDateISO: string, currency: CurrencyISO): Promise<OrderPaidSnapshot[]>;
  listGatewaySettlementsForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<GatewaySettlementRecord[]>;
  listAcceptedSupplierFulfillmentsForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<FulfillmentCostExpectation[]>;
  listSupplierInvoicesForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<SupplierInvoiceRecord[]>;
  listLedgerTransactionsForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<LedgerTransactionBalanceRow[]>;
  saveReconciliationReport(report: ReconciliationReport): Promise<void>;
  listReconciliationReports(limit?: number): Promise<ReconciliationReport[]>;
}

export interface SupplierHealthObservabilityRepository {
  listSupplierTelemetry(windowMinutes: number, now: Date): Promise<SupplierDispatchTelemetrySample[]>;
  applySupplierHealthState(input: {
    supplierId: string;
    circuitState: SupplierCircuitState;
    rejectionRateBps: number;
    priorityRank: number;
    slaScore: number;
    p95LatencyMs: number;
    evaluatedAtIso: string;
  }): Promise<void>;
  recordSlaMetricSnapshot(input: {
    supplierId: string;
    windowStartIso: string;
    windowEndIso: string;
    totalDispatches: number;
    acceptedDispatches: number;
    stockRejections: number;
    http5xxOrTimeouts: number;
    rejectionRateBps: number;
    errorRateBps: number;
    p95LatencyMs: number;
    actionTaken: SupplierHealthAction;
    correlationId: string;
  }): Promise<void>;
}

export interface DistributedCircuitSyncPort {
  syncOpenCircuit(input: {
    supplierId: string;
    supplierCode: string;
    reason: string;
    errorRateBps: number;
    correlationId: string;
  }): Promise<void>;
  syncPriorityDegradation?(input: {
    supplierId: string;
    supplierCode: string;
    newPriorityRank: number;
    newSlaScore: number;
    reason: string;
    correlationId: string;
  }): Promise<void>;
}

export interface EmailAlertTransport {
  sendCriticalEmail(input: {
    to: string[];
    subject: string;
    text: string;
    html: string;
    correlationId: string;
    severity: string;
  }): Promise<void>;
}
