import {
  InMemoryObservabilityAlertStore,
  InMemoryObservabilityAuditPort,
  InMemorySpanExporter,
  assertSafeIntegerCents,
  configureDefaultObservabilityModule,
  createObservabilityModule,
  type FulfillmentCostExpectation,
  type GatewaySettlementRecord,
  type LedgerTransactionBalanceRow,
  type LogTransport,
  type MetricSampleSnapshot,
  type OTelSpanRecord,
  type ObservabilityAlertRecord,
  type ObservabilityModule,
  type OrderPaidSnapshot,
  type ReconciliationDataRepository,
  type ReconciliationReport,
  type StructuredLogEntry,
  type SupplierDispatchTelemetrySample,
  type SupplierHealthEvaluationReport,
  type SupplierHealthObservabilityRepository,
  type SupplierInvoiceRecord,
} from '@repo/observability';
import type { SandboxState } from './sandbox/seed';

class RingBufferLogTransport implements LogTransport {
  public readonly entries: StructuredLogEntry[] = [];

  constructor(private readonly maxEntries = 100) {}

  public write(entry: StructuredLogEntry): void {
    this.entries.unshift(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries;
    }
    if (process.env.VITEST !== 'true') {
      const line = `${JSON.stringify(entry)}\n`;
      if (entry.level === 'error' || entry.level === 'fatal') {
        process.stderr.write(line);
      } else {
        process.stdout.write(line);
      }
    }
  }
}

class RingBufferSpanExporter extends InMemorySpanExporter {
  public override exportSpan(span: OTelSpanRecord): void {
    this.spans.unshift(span);
    if (this.spans.length > 100) {
      this.spans.length = 100;
    }
  }
}

export interface WebObservabilityRuntimeState {
  logTransport: RingBufferLogTransport;
  spanExporter: RingBufferSpanExporter;
  alertStore: InMemoryObservabilityAlertStore;
  auditPort: InMemoryObservabilityAuditPort;
  reports: ReconciliationReport[];
  lastHealthEvaluation: SupplierHealthEvaluationReport | null;
  simulatedDiscrepancyByDate: Map<string, number>;
  simulatedCtRejectionsCount: number;
  baseModule: ObservabilityModule;
}

const globalForObs = globalThis as unknown as {
  __pcTiendaWebObsState?: WebObservabilityRuntimeState;
};

function getObsState(): WebObservabilityRuntimeState {
  if (!globalForObs.__pcTiendaWebObsState) {
    const logTransport = new RingBufferLogTransport(100);
    const spanExporter = new RingBufferSpanExporter();
    const alertStore = new InMemoryObservabilityAlertStore();
    const auditPort = new InMemoryObservabilityAuditPort();

    const baseModule = createObservabilityModule({
      serviceName: 'pc-tienda-web-bff',
      logTransport,
      spanExporter,
      alertStore,
      auditPort,
    });
    configureDefaultObservabilityModule(baseModule);

    globalForObs.__pcTiendaWebObsState = {
      logTransport,
      spanExporter,
      alertStore,
      auditPort,
      reports: [],
      lastHealthEvaluation: null,
      simulatedDiscrepancyByDate: new Map(),
      simulatedCtRejectionsCount: 0,
      baseModule,
    };
  }
  return globalForObs.__pcTiendaWebObsState;
}

export function resetWebObservabilityModuleForTests(): void {
  globalForObs.__pcTiendaWebObsState = undefined;
  getObsState();
}

export function getWebObservabilityBaseModule(): ObservabilityModule {
  return getObsState().baseModule;
}

function buildSandboxReconciliationRepo(
  state: SandboxState,
  obsState: WebObservabilityRuntimeState,
): ReconciliationDataRepository {
  const paidStatuses = new Set(['captured', 'partially_refunded', 'refunded']);

  return {
    async listPaidOrdersForDate(targetDateISO, currency): Promise<OrderPaidSnapshot[]> {
      return state.orders
        .filter(
          (o) =>
            o.currency === currency &&
            paidStatuses.has(o.paymentStatus) &&
            o.createdAt.slice(0, 10) === targetDateISO,
        )
        .map((o) => ({
          orderId: o.id,
          orderNumber: o.orderNumber,
          totalCents: assertSafeIntegerCents(o.totalCents, 'order.totalCents'),
          refundedCents: assertSafeIntegerCents(0, 'order.refundedCents'),
          currency: o.currency,
          status: o.status,
          paidAtIso: o.createdAt,
        }));
    },

    async listGatewaySettlementsForDate(targetDateISO, currency): Promise<GatewaySettlementRecord[]> {
      const paidOrders = state.orders.filter(
        (o) =>
          o.currency === currency &&
          paidStatuses.has(o.paymentStatus) &&
          o.createdAt.slice(0, 10) === targetDateISO,
      );

      const settlements: GatewaySettlementRecord[] = paidOrders.map((o) => {
        const feeCents = Math.round(o.totalCents * 0.036) + 300;
        const netCents = Math.max(0, o.totalCents - feeCents);
        return {
          id: `set_${o.id}`,
          gateway: o.gateway,
          settlementRef: `${o.gateway}_po_${o.orderNumber}`,
          orderId: o.id,
          grossCents: assertSafeIntegerCents(o.totalCents, 'settlement.grossCents'),
          feeCents: assertSafeIntegerCents(feeCents, 'settlement.feeCents'),
          netCents: assertSafeIntegerCents(netCents, 'settlement.netCents'),
          refundedCents: assertSafeIntegerCents(0, 'settlement.refundedCents'),
          currency: o.currency,
          settledAtIso: o.createdAt,
        };
      });

      const simulatedDelta = obsState.simulatedDiscrepancyByDate.get(targetDateISO) ?? 0;
      if (simulatedDelta > 0) {
        settlements.push({
          id: `set_orphan_${targetDateISO}`,
          gateway: 'mercadopago',
          settlementRef: `mp_unmatched_${targetDateISO}`,
          orderId: null,
          grossCents: assertSafeIntegerCents(simulatedDelta, 'simulatedDelta'),
          feeCents: assertSafeIntegerCents(0, 'fee'),
          netCents: assertSafeIntegerCents(simulatedDelta, 'net'),
          refundedCents: assertSafeIntegerCents(0, 'refund'),
          currency,
          settledAtIso: `${targetDateISO}T22:00:00.000Z`,
        });
      }

      return settlements;
    },

    async listAcceptedSupplierFulfillmentsForDate(
      targetDateISO,
      currency,
    ): Promise<FulfillmentCostExpectation[]> {
      const orderDates = new Map(state.orders.map((o) => [o.id, o.createdAt.slice(0, 10)]));
      const validStatuses = new Set(['SUPPLIER_ACCEPTED', 'IN_TRANSIT', 'DELIVERED', 'RMA_OPENED']);
      const result: FulfillmentCostExpectation[] = [];

      for (const fo of state.fulfillmentOrders) {
        if (fo.sourceType !== 'DROPSHIP_SUPPLIER' || !validStatuses.has(fo.status)) continue;
        const orderDate = orderDates.get(fo.orderId) ?? fo.updatedAt.slice(0, 10);
        if (orderDate !== targetDateISO || currency !== 'MXN') continue;

        let productCostSum = 0;
        for (const item of fo.items) {
          const prod = state.products.find((p) => p.id === item.productId);
          const matchedOffer =
            prod?.offers.find((o) => o.supplierCode === fo.supplierCode) ?? prod?.offers[0];
          const unitCost =
            matchedOffer?.costCents ?? Math.round(item.unitRetailCents * 0.78);
          productCostSum += unitCost * item.quantity;
        }

        const expectedProduct = assertSafeIntegerCents(productCostSum, 'expectedProductCost');
        const expectedShipping = assertSafeIntegerCents(fo.shippingCostCents, 'expectedShipping');
        const expectedTotal = assertSafeIntegerCents(
          expectedProduct + expectedShipping,
          'expectedTotal',
        );

        result.push({
          fulfillmentOrderId: fo.id,
          orderId: fo.orderId,
          supplierId: fo.supplierCode,
          supplierCode: fo.supplierCode,
          supplierOrderId: fo.supplierOrderFolio,
          status: fo.status,
          expectedProductCostCents: expectedProduct,
          expectedShippingCents: expectedShipping,
          expectedTotalCents: expectedTotal,
          currency: 'MXN',
          acceptedAtIso: fo.updatedAt,
        });
      }

      return result;
    },

    async listSupplierInvoicesForDate(targetDateISO, currency): Promise<SupplierInvoiceRecord[]> {
      const expectations = await this.listAcceptedSupplierFulfillmentsForDate(
        targetDateISO,
        currency,
      );
      return expectations.map((exp) => ({
        id: `inv_${exp.fulfillmentOrderId}`,
        supplierId: exp.supplierId,
        supplierCode: exp.supplierCode,
        fulfillmentOrderId: exp.fulfillmentOrderId,
        supplierOrderId: exp.supplierOrderId,
        invoiceFolio: `FAC-${exp.supplierOrderId ?? exp.fulfillmentOrderId.slice(0, 8)}`,
        billedCents: exp.expectedTotalCents,
        shippingBilledCents: exp.expectedShippingCents,
        taxCents: assertSafeIntegerCents(Math.round(exp.expectedTotalCents * 0.1379), 'taxCents'),
        currency: exp.currency,
        billedAtIso: exp.acceptedAtIso,
      }));
    },

    async listLedgerTransactionsForDate(
      targetDateISO,
      currency,
    ): Promise<LedgerTransactionBalanceRow[]> {
      const txMap = new Map<string, LedgerTransactionBalanceRow>();
      for (const entry of state.ledgerEntries) {
        if (entry.currency !== currency || (entry.createdAt ?? '').slice(0, 10) !== targetDateISO) {
          continue;
        }
        const txId = entry.transactionId ?? entry.referenceId;
        const row = txMap.get(txId) ?? {
          transactionId: txId,
          referenceType: entry.referenceType,
          referenceId: entry.referenceId,
          currency,
          debitCents: 0,
          creditCents: 0,
          cashClearingDebitCents: 0,
          revenueCreditCents: 0,
          gatewayFeesDebitCents: 0,
          cogsSupplierDebitCents: 0,
          refundsDebitCents: 0,
        };
        if (entry.direction === 'DEBIT') {
          row.debitCents += entry.amountCents;
          if (entry.accountCode === 'CASH_CLEARING') row.cashClearingDebitCents += entry.amountCents;
          if (entry.accountCode === 'GATEWAY_FEES') row.gatewayFeesDebitCents += entry.amountCents;
          if (entry.accountCode === 'COGS_SUPPLIER') row.cogsSupplierDebitCents += entry.amountCents;
          if (entry.accountCode === 'REFUNDS_PAYABLE') row.refundsDebitCents += entry.amountCents;
        } else {
          row.creditCents += entry.amountCents;
          if (entry.accountCode === 'REVENUE_HARDWARE' || entry.accountCode === 'REVENUE_SERVICE') {
            row.revenueCreditCents += entry.amountCents;
          }
        }
        txMap.set(txId, row);
      }
      return [...txMap.values()];
    },

    async saveReconciliationReport(report): Promise<void> {
      obsState.reports.unshift(structuredClone(report));
      if (obsState.reports.length > 30) {
        obsState.reports.length = 30;
      }
    },

    async listReconciliationReports(limit = 30): Promise<ReconciliationReport[]> {
      return obsState.reports.slice(0, limit).map((r) => structuredClone(r));
    },
  };
}

function buildSandboxSupplierHealthRepo(
  state: SandboxState,
  obsState: WebObservabilityRuntimeState,
): SupplierHealthObservabilityRepository {
  return {
    async listSupplierTelemetry(): Promise<SupplierDispatchTelemetrySample[]> {
      return state.suppliers.map((sup) => {
        const realOrders = state.fulfillmentOrders.filter(
          (f) => f.sourceType === 'DROPSHIP_SUPPLIER' && f.supplierCode === sup.supplierCode,
        );
        const simulatedRejects =
          sup.supplierCode === 'CT_INTERNACIONAL' ? obsState.simulatedCtRejectionsCount : 0;
        const baseDispatches = Math.max(10, realOrders.length + simulatedRejects);
        const stockRejections =
          realOrders.filter((f) => f.status === 'FAILED_REQUIRES_REFUND').length +
          simulatedRejects;

        return {
          supplierId: sup.supplierCode,
          supplierCode: sup.supplierCode,
          supplierName: sup.supplierName,
          isEnabled: !sup.killSwitchActive,
          totalDispatches: baseDispatches,
          acceptedDispatches: Math.max(0, baseDispatches - stockRejections),
          postPurchaseStockRejections: stockRejections,
          http5xxOrTimeouts: state.runtimeFlags.simulateSupplierOutage && sup.supplierCode === 'CT_INTERNACIONAL' ? 3 : 0,
          p95LatencyMs: sup.avgLatencyMs,
          currentPriorityRank: sup.supplierCode === 'CT_INTERNACIONAL' ? 1 : 2,
          currentSlaScore: sup.healthScore,
          currentCircuitState: sup.circuitOpen ? 'OPEN' : 'CLOSED',
        };
      });
    },

    async applySupplierHealthState(input): Promise<void> {
      const sup = state.suppliers.find((s) => s.supplierCode === input.supplierId);
      if (!sup) return;
      sup.circuitOpen = input.circuitState === 'OPEN';
      sup.healthScore = input.slaScore;
      sup.rejectionRatePct = Math.round((input.rejectionRateBps / 100) * 10) / 10;
      sup.lastSyncAt = input.evaluatedAtIso;
    },

    async recordSlaMetricSnapshot(): Promise<void> {
      // Las métricas viven en metricsRegistry del runtime web
    },
  };
}

export function createScopedWebObservabilityModule(state: SandboxState): {
  module: ObservabilityModule;
  obsState: WebObservabilityRuntimeState;
} {
  const obsState = getObsState();
  const module = createObservabilityModule({
    serviceName: 'pc-tienda-web-bff',
    logTransport: obsState.logTransport,
    spanExporter: obsState.spanExporter,
    alertStore: obsState.alertStore,
    auditPort: obsState.auditPort,
    reconciliationRepo: buildSandboxReconciliationRepo(state, obsState),
    supplierHealthRepo: buildSandboxSupplierHealthRepo(state, obsState),
  });
  return { module, obsState };
}

export interface WebObservabilitySnapshot {
  reconciliationReports: ReconciliationReport[];
  lastHealthEvaluation: SupplierHealthEvaluationReport | null;
  alerts: ObservabilityAlertRecord[];
  metrics: MetricSampleSnapshot[];
  recentLogs: StructuredLogEntry[];
  recentSpans: OTelSpanRecord[];
}

export async function readWebObservabilitySnapshot(
  state: SandboxState,
): Promise<WebObservabilitySnapshot> {
  const { obsState } = createScopedWebObservabilityModule(state);
  return {
    reconciliationReports: obsState.reports.map((r) => structuredClone(r)),
    lastHealthEvaluation: obsState.lastHealthEvaluation
      ? structuredClone(obsState.lastHealthEvaluation)
      : null,
    alerts: await obsState.alertStore.listRecentAlerts(30),
    metrics: obsState.baseModule.metrics.getSnapshot(),
    recentLogs: obsState.logTransport.entries.slice(0, 40),
    recentSpans: obsState.spanExporter.spans.slice(0, 25),
  };
}

export async function executeWebDailyReconciliation(
  state: SandboxState,
  input: {
    targetDateISO: string;
    currency?: 'MXN' | 'USD' | undefined;
    injectDiscrepancyCents?: number | undefined;
    correlationId: string;
  },
): Promise<ReconciliationReport> {
  const { module, obsState } = createScopedWebObservabilityModule(state);
  if (typeof input.injectDiscrepancyCents === 'number') {
    if (input.injectDiscrepancyCents > 0) {
      obsState.simulatedDiscrepancyByDate.set(input.targetDateISO, input.injectDiscrepancyCents);
    } else {
      obsState.simulatedDiscrepancyByDate.delete(input.targetDateISO);
    }
  }
  const report = await module.reconcileDailyFinancials(input.targetDateISO, {
    currency: input.currency ?? 'MXN',
    correlationId: input.correlationId,
  });
  // Sync metrics into baseModule metrics so snapshot reflects runs
  obsState.baseModule.metrics.incrementCounter('reconciliation_runs_total', 1, {
    status: report.status,
    currency: report.currency,
  });
  obsState.baseModule.metrics.setGauge('reconciliation_discrepancy_cents', report.discrepancyCents, {
    currency: report.currency,
    targetDateISO: report.targetDateISO,
  });
  return report;
}

export async function executeWebSupplierHealthEvaluation(
  state: SandboxState,
  input: {
    simulateCtStockRejections?: boolean | undefined;
    correlationId: string;
  },
): Promise<SupplierHealthEvaluationReport> {
  const { module, obsState } = createScopedWebObservabilityModule(state);
  if (typeof input.simulateCtStockRejections === 'boolean') {
    obsState.simulatedCtRejectionsCount = input.simulateCtStockRejections ? 3 : 0;
  }
  const report = await module.evaluateSupplierHealthAlerts({
    correlationId: input.correlationId,
    windowMinutes: 60,
  });
  obsState.lastHealthEvaluation = report;
  for (const sup of report.suppliers) {
    obsState.baseModule.metrics.setGauge('supplier_rejection_rate_bps', sup.rejectionRateBps, {
      supplierCode: sup.supplierCode,
    });
    obsState.baseModule.metrics.setGauge('supplier_p95_latency_ms', sup.p95LatencyMs, {
      supplierCode: sup.supplierCode,
    });
  }
  return report;
}

export async function acknowledgeWebObservabilityAlert(
  alertId: string,
  staffId: string,
): Promise<ObservabilityAlertRecord | null> {
  const obsState = getObsState();
  return obsState.alertStore.acknowledgeAlert(alertId, staffId, new Date().toISOString());
}

export function emitWebRedactedTestLog(input: {
  correlationId: string;
  actorId: string;
  sampleEmail: string;
  samplePhone: string;
  sampleSecretToken?: string | undefined;
}): StructuredLogEntry | undefined {
  const obsState = getObsState();
  const logger = obsState.baseModule.createScopedLogger({
    correlationId: input.correlationId,
    module: 'admin.observability.demo',
    actorId: input.actorId,
  });
  logger.info(
    `Prueba de auditoría PII para ${input.sampleEmail} tel ${input.samplePhone}`,
    {
      email: input.sampleEmail,
      phone: input.samplePhone,
      apiSecret: input.sampleSecretToken ?? 'sk_live_demo_redacted_998877',
      orderId: 'ord_demo_104',
    },
  );
  return obsState.logTransport.entries[0];
}
