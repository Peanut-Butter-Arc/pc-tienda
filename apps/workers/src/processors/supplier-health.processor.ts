import type { ScopedLoggerPort } from '@pc-tienda/dropshipping';
import type { ObservabilityModule, SupplierHealthEvaluationReport } from '@repo/observability';
import type { SupplierHealthMonitorJobPayload } from '../queues.js';

export interface SupplierHealthProcessorDeps {
  observability: Pick<ObservabilityModule, 'evaluateSupplierHealthAlerts'>;
  logger?: ScopedLoggerPort | undefined;
}

/**
 * Módulo 8: Evalúa periódicamente rechazos post-compra y errores SLA por mayorista
 * para abrir Circuit Breaker o degradar prioridad en el Smart Router.
 */
export function createSupplierHealthProcessor(deps: SupplierHealthProcessorDeps) {
  return async function processSupplierHealthJob(
    data: SupplierHealthMonitorJobPayload,
  ): Promise<SupplierHealthEvaluationReport> {
    const report = await deps.observability.evaluateSupplierHealthAlerts({
      windowMinutes: data.windowMinutes,
      correlationId: data.correlationId,
    });

    if (report.alertsTriggeredCount > 0) {
      deps.logger?.warn('Monitor SLA mayoristas disparó alertas o degradaciones', {
        correlationId: data.correlationId,
        alertsTriggeredCount: report.alertsTriggeredCount,
      });
    }

    return report;
  };
}
