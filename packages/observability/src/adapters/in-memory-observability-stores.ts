import type { CurrencyISO } from '@repo/contracts';
import type {
  FulfillmentCostExpectation,
  GatewaySettlementRecord,
  LedgerTransactionBalanceRow,
  ObservabilityAlertRecord,
  OrderPaidSnapshot,
  ReconciliationReport,
  SupplierCircuitState,
  SupplierDispatchTelemetrySample,
  SupplierHealthAction,
  SupplierInvoiceRecord,
} from '../contracts/index.js';
import type {
  ObservabilityAlertStore,
  ObservabilityAuditPort,
  ReconciliationDataRepository,
  SupplierHealthObservabilityRepository,
} from '../ports/observability-ports.js';

function dateMatchesISO(isoTimestamp: string, targetDateISO: string): boolean {
  return isoTimestamp.slice(0, 10) === targetDateISO;
}

export class InMemoryReconciliationRepository implements ReconciliationDataRepository {
  public readonly paidOrders: OrderPaidSnapshot[] = [];
  public readonly settlements: GatewaySettlementRecord[] = [];
  public readonly supplierFulfillments: FulfillmentCostExpectation[] = [];
  public readonly supplierInvoices: SupplierInvoiceRecord[] = [];
  public readonly ledgerTransactions: LedgerTransactionBalanceRow[] = [];
  public readonly ledgerTxDates = new Map<string, string>();
  public readonly reports: ReconciliationReport[] = [];

  public seedPaidOrder(order: OrderPaidSnapshot): void {
    this.paidOrders.push(order);
  }

  public seedGatewaySettlement(settlement: GatewaySettlementRecord): void {
    this.settlements.push(settlement);
  }

  public seedSupplierFulfillment(fo: FulfillmentCostExpectation): void {
    this.supplierFulfillments.push(fo);
  }

  public seedSupplierInvoice(invoice: SupplierInvoiceRecord): void {
    this.supplierInvoices.push(invoice);
  }

  public seedLedgerTransaction(tx: LedgerTransactionBalanceRow, dateISO: string): void {
    this.ledgerTransactions.push(tx);
    this.ledgerTxDates.set(tx.transactionId, dateISO);
  }

  public async listPaidOrdersForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<OrderPaidSnapshot[]> {
    return this.paidOrders.filter(
      (o) => o.currency === currency && dateMatchesISO(o.paidAtIso, targetDateISO),
    );
  }

  public async listGatewaySettlementsForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<GatewaySettlementRecord[]> {
    return this.settlements.filter(
      (s) => s.currency === currency && dateMatchesISO(s.settledAtIso, targetDateISO),
    );
  }

  public async listAcceptedSupplierFulfillmentsForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<FulfillmentCostExpectation[]> {
    return this.supplierFulfillments.filter(
      (f) => f.currency === currency && dateMatchesISO(f.acceptedAtIso, targetDateISO),
    );
  }

  public async listSupplierInvoicesForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<SupplierInvoiceRecord[]> {
    return this.supplierInvoices.filter(
      (i) => i.currency === currency && dateMatchesISO(i.billedAtIso, targetDateISO),
    );
  }

  public async listLedgerTransactionsForDate(
    targetDateISO: string,
    currency: CurrencyISO,
  ): Promise<LedgerTransactionBalanceRow[]> {
    return this.ledgerTransactions.filter(
      (tx) =>
        tx.currency === currency &&
        (this.ledgerTxDates.get(tx.transactionId) ?? targetDateISO) === targetDateISO,
    );
  }

  public async saveReconciliationReport(report: ReconciliationReport): Promise<void> {
    this.reports.unshift(structuredClone(report));
  }

  public async listReconciliationReports(limit = 30): Promise<ReconciliationReport[]> {
    return this.reports.slice(0, limit).map((r) => structuredClone(r));
  }
}

export class InMemorySupplierHealthRepository implements SupplierHealthObservabilityRepository {
  public readonly samples = new Map<string, SupplierDispatchTelemetrySample>();
  public readonly metricHistory: Array<{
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
  }> = [];

  public seedSupplierSample(sample: SupplierDispatchTelemetrySample): void {
    this.samples.set(sample.supplierId, structuredClone(sample));
  }

  public async listSupplierTelemetry(): Promise<SupplierDispatchTelemetrySample[]> {
    return [...this.samples.values()].map((s) => structuredClone(s));
  }

  public async applySupplierHealthState(input: {
    supplierId: string;
    circuitState: SupplierCircuitState;
    rejectionRateBps: number;
    priorityRank: number;
    slaScore: number;
    p95LatencyMs: number;
    evaluatedAtIso: string;
  }): Promise<void> {
    const existing = this.samples.get(input.supplierId);
    if (!existing) return;
    existing.currentCircuitState = input.circuitState;
    existing.currentPriorityRank = input.priorityRank;
    existing.currentSlaScore = input.slaScore;
    existing.p95LatencyMs = input.p95LatencyMs;
  }

  public async recordSlaMetricSnapshot(input: {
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
  }): Promise<void> {
    this.metricHistory.unshift(structuredClone(input));
  }
}

export class InMemoryObservabilityAlertStore implements ObservabilityAlertStore {
  public readonly alerts: ObservabilityAlertRecord[] = [];

  public async saveAlert(record: ObservabilityAlertRecord): Promise<void> {
    this.alerts.unshift(structuredClone(record));
  }

  public async listRecentAlerts(limit = 50): Promise<ObservabilityAlertRecord[]> {
    return this.alerts.slice(0, limit).map((a) => structuredClone(a));
  }

  public async acknowledgeAlert(
    alertId: string,
    staffId: string,
    atIso: string,
  ): Promise<ObservabilityAlertRecord | null> {
    const found = this.alerts.find((a) => a.id === alertId);
    if (!found) return null;
    found.acknowledgedAtIso = atIso;
    found.acknowledgedBy = staffId;
    return structuredClone(found);
  }
}

export class InMemoryObservabilityAuditPort implements ObservabilityAuditPort {
  public readonly entries: Array<Parameters<ObservabilityAuditPort['writeAuditLog']>[0]> = [];

  public async writeAuditLog(
    entry: Parameters<ObservabilityAuditPort['writeAuditLog']>[0],
  ): Promise<void> {
    this.entries.push(structuredClone(entry));
  }
}
