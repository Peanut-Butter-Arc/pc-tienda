import crypto from 'node:crypto';
import type {
  SupplierCircuitState,
  SupplierHealthAction,
  SupplierHealthEvaluation,
  SupplierHealthEvaluationReport,
} from '../contracts/index.js';
import type {
  DistributedCircuitSyncPort,
  StructuredLogger,
  SupplierHealthObservabilityRepository,
} from '../ports/observability-ports.js';
import type { OTelMetricsRegistry, OTelTracer } from '../telemetry/otel.js';
import type { AlertDispatcherService } from './alert-dispatcher.js';

export interface SupplierHealthMonitorOptions {
  windowMinutes?: number | undefined;
  minSamples?: number | undefined;
  degradeRejectionRateBps?: number | undefined; // default 800 (8%)
  openCircuitRejectionRateBps?: number | undefined; // default 1500 (15%)
  openCircuitErrorRateBps?: number | undefined; // default 1500 (15%)
  highLatencyThresholdMs?: number | undefined; // default 2500ms
}

export interface SupplierHealthMonitorDeps {
  repository: SupplierHealthObservabilityRepository;
  alertDispatcher?: AlertDispatcherService | undefined;
  circuitSync?: DistributedCircuitSyncPort | undefined;
  tracer?: OTelTracer | undefined;
  metrics?: OTelMetricsRegistry | undefined;
  loggerFactory?: ((correlationId: string) => StructuredLogger) | undefined;
  defaults?: SupplierHealthMonitorOptions | undefined;
  now?: (() => Date) | undefined;
}

/**
 * Monitor de Salud y SLA de Mayoristas (Módulo 8):
 * Calcula la tasa de rechazo de stock post-compra y tasa de fallos 5xx/timeout por mayorista;
 * si supera umbrales, abre circuito (`OPEN`) o degrada prioridad (`priority_rank` / `sla_score`)
 * en el Smart Router y emite alerta crítica en tiempo real.
 */
export class SupplierHealthMonitorService {
  private readonly now: () => Date;

  constructor(private readonly deps: SupplierHealthMonitorDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  public async evaluateSupplierHealthAlerts(
    options: SupplierHealthMonitorOptions & { correlationId?: string | undefined } = {},
  ): Promise<SupplierHealthEvaluationReport> {
    const evaluatedAt = this.now();
    const evaluatedAtIso = evaluatedAt.toISOString();
    const correlationId =
      options.correlationId ?? `supplier-sla-${crypto.randomUUID().slice(0, 8)}`;

    const windowMinutes = options.windowMinutes ?? this.deps.defaults?.windowMinutes ?? 60;
    const minSamples = options.minSamples ?? this.deps.defaults?.minSamples ?? 5;
    const degradeRejectionRateBps =
      options.degradeRejectionRateBps ?? this.deps.defaults?.degradeRejectionRateBps ?? 800;
    const openCircuitRejectionRateBps =
      options.openCircuitRejectionRateBps ??
      this.deps.defaults?.openCircuitRejectionRateBps ??
      1500;
    const openCircuitErrorRateBps =
      options.openCircuitErrorRateBps ?? this.deps.defaults?.openCircuitErrorRateBps ?? 1500;
    const highLatencyThresholdMs =
      options.highLatencyThresholdMs ?? this.deps.defaults?.highLatencyThresholdMs ?? 2500;

    const windowStartIso = new Date(
      evaluatedAt.getTime() - windowMinutes * 60_000,
    ).toISOString();
    const logger = this.deps.loggerFactory?.(correlationId);

    const run = async (): Promise<SupplierHealthEvaluationReport> => {
      const telemetryList = await this.deps.repository.listSupplierTelemetry(
        windowMinutes,
        evaluatedAt,
      );

      const evaluations: SupplierHealthEvaluation[] = [];
      let alertsTriggeredCount = 0;

      for (const sample of telemetryList) {
        const rejectionRateBps =
          sample.totalDispatches > 0
            ? Math.round((sample.postPurchaseStockRejections * 10_000) / sample.totalDispatches)
            : 0;
        const errorRateBps =
          sample.totalDispatches > 0
            ? Math.round((sample.http5xxOrTimeouts * 10_000) / sample.totalDispatches)
            : 0;

        this.deps.metrics?.setGauge('supplier_rejection_rate_bps', rejectionRateBps, {
          supplierCode: sample.supplierCode,
        });
        this.deps.metrics?.setGauge('supplier_error_rate_bps', errorRateBps, {
          supplierCode: sample.supplierCode,
        });
        this.deps.metrics?.setGauge('supplier_p95_latency_ms', sample.p95LatencyMs, {
          supplierCode: sample.supplierCode,
        });

        let actionTaken: SupplierHealthAction = 'NONE';
        let newCircuitState: SupplierCircuitState = sample.currentCircuitState;
        let newPriorityRank = sample.currentPriorityRank;
        let newSlaScore = sample.currentSlaScore;
        let reason: string | null = null;
        let alertTriggered = false;

        if (sample.totalDispatches >= minSamples) {
          if (
            rejectionRateBps > openCircuitRejectionRateBps ||
            errorRateBps > openCircuitErrorRateBps
          ) {
            actionTaken = 'OPENED_CIRCUIT';
            newCircuitState = 'OPEN';
            newPriorityRank = Math.min(1000, sample.currentPriorityRank + 50);
            newSlaScore = Math.max(10, sample.currentSlaScore - 30);
            reason =
              rejectionRateBps > openCircuitRejectionRateBps
                ? `Tasa de rechazo de stock post-compra ${rejectionRateBps} bps superó umbral crítico (${openCircuitRejectionRateBps} bps)`
                : `Tasa de errores 5xx/timeout ${errorRateBps} bps superó umbral crítico (${openCircuitErrorRateBps} bps)`;
          } else if (
            rejectionRateBps >= degradeRejectionRateBps ||
            sample.p95LatencyMs > highLatencyThresholdMs
          ) {
            actionTaken = 'DEGRADED_PRIORITY';
            newPriorityRank = Math.min(1000, sample.currentPriorityRank + 10);
            newSlaScore = Math.max(20, sample.currentSlaScore - 15);
            reason =
              rejectionRateBps >= degradeRejectionRateBps
                ? `Tasa de rechazo post-compra ${rejectionRateBps} bps alcanzó umbral de degradación (${degradeRejectionRateBps} bps)`
                : `Latencia P95 ${sample.p95LatencyMs}ms superó SLA (${highLatencyThresholdMs}ms)`;
          }
        }

        if (actionTaken !== 'NONE') {
          await this.deps.repository.applySupplierHealthState({
            supplierId: sample.supplierId,
            circuitState: newCircuitState,
            rejectionRateBps,
            priorityRank: newPriorityRank,
            slaScore: newSlaScore,
            p95LatencyMs: sample.p95LatencyMs,
            evaluatedAtIso,
          });

          if (actionTaken === 'OPENED_CIRCUIT' && this.deps.circuitSync) {
            await this.deps.circuitSync.syncOpenCircuit({
              supplierId: sample.supplierId,
              supplierCode: sample.supplierCode,
              reason: reason ?? 'Circuit opened by Module 8 SLA monitor',
              errorRateBps: Math.max(rejectionRateBps, errorRateBps),
              correlationId,
            });
          } else if (actionTaken === 'DEGRADED_PRIORITY' && this.deps.circuitSync?.syncPriorityDegradation) {
            await this.deps.circuitSync.syncPriorityDegradation({
              supplierId: sample.supplierId,
              supplierCode: sample.supplierCode,
              newPriorityRank,
              newSlaScore,
              reason: reason ?? 'Priority degraded by Module 8 SLA monitor',
              correlationId,
            });
          }

          alertTriggered = true;
          alertsTriggeredCount += 1;

          if (this.deps.alertDispatcher) {
            await this.deps.alertDispatcher.dispatch({
              severity: actionTaken === 'OPENED_CIRCUIT' ? 'CRITICAL' : 'WARNING',
              category: 'SUPPLIER_HEALTH',
              title:
                actionTaken === 'OPENED_CIRCUIT'
                  ? `Circuit Breaker ABIERTO en mayorista ${sample.supplierCode}`
                  : `Prioridad Smart Router degradada para mayorista ${sample.supplierCode}`,
              message: reason ?? 'Degradación de SLA detectada en proveedor dropshipping.',
              correlationId,
              occurredAtIso: evaluatedAtIso,
              metadata: {
                supplierId: sample.supplierId,
                supplierCode: sample.supplierCode,
                actionTaken,
                totalDispatches: sample.totalDispatches,
                postPurchaseStockRejections: sample.postPurchaseStockRejections,
                http5xxOrTimeouts: sample.http5xxOrTimeouts,
                rejectionRateBps,
                errorRateBps,
                p95LatencyMs: sample.p95LatencyMs,
                previousPriorityRank: sample.currentPriorityRank,
                newPriorityRank,
                previousCircuitState: sample.currentCircuitState,
                newCircuitState,
              },
            });
          } else {
            logger?.warn(`SLA proveedor ${sample.supplierCode}: ${actionTaken}`, {
              rejectionRateBps,
              errorRateBps,
              newPriorityRank,
              newCircuitState,
            });
          }
        }

        await this.deps.repository.recordSlaMetricSnapshot({
          supplierId: sample.supplierId,
          windowStartIso,
          windowEndIso: evaluatedAtIso,
          totalDispatches: sample.totalDispatches,
          acceptedDispatches: sample.acceptedDispatches,
          stockRejections: sample.postPurchaseStockRejections,
          http5xxOrTimeouts: sample.http5xxOrTimeouts,
          rejectionRateBps,
          errorRateBps,
          p95LatencyMs: sample.p95LatencyMs,
          actionTaken,
          correlationId,
        });

        evaluations.push({
          supplierId: sample.supplierId,
          supplierCode: sample.supplierCode,
          totalDispatches: sample.totalDispatches,
          acceptedDispatches: sample.acceptedDispatches,
          postPurchaseStockRejections: sample.postPurchaseStockRejections,
          http5xxOrTimeouts: sample.http5xxOrTimeouts,
          rejectionRateBps,
          errorRateBps,
          p95LatencyMs: sample.p95LatencyMs,
          previousPriorityRank: sample.currentPriorityRank,
          newPriorityRank,
          previousSlaScore: sample.currentSlaScore,
          newSlaScore,
          previousCircuitState: sample.currentCircuitState,
          newCircuitState,
          actionTaken,
          alertTriggered,
          reason,
        });
      }

      return {
        evaluatedAtIso,
        correlationId,
        windowMinutes,
        minSamples,
        degradeRejectionRateBps,
        openCircuitRejectionRateBps,
        openCircuitErrorRateBps,
        highLatencyThresholdMs,
        suppliers: evaluations,
        alertsTriggeredCount,
      };
    };

    if (this.deps.tracer) {
      return this.deps.tracer.withSpan(
        'observability.evaluateSupplierHealthAlerts',
        async (span) => {
          span.setAttribute('supplier_health.window_minutes', windowMinutes);
          const report = await run();
          span.setAttribute('supplier_health.alerts_triggered', report.alertsTriggeredCount);
          return report;
        },
        {
          correlationId,
          kind: 'INTERNAL',
        },
      );
    }

    return run();
  }
}
