import type { ScopedLoggerPort } from '@pc-tienda/dropshipping';
import type { ObservabilityModule, ReconciliationReport } from '@repo/observability';
import type { DailyReconciliationJobPayload } from '../queues.js';

export interface DailyReconciliationProcessorDeps {
  observability: Pick<ObservabilityModule, 'reconcileDailyFinancials'>;
  logger?: ScopedLoggerPort | undefined;
}

function getPreviousUtcDateISO(now = new Date()): string {
  const prev = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return prev.toISOString().slice(0, 10);
}

/**
 * R-PAY-07 (Módulo 8): Cron nocturno cada 24h para ejecutar el Triple Match contable
 * (Orders DB vs Gateway Settlements vs Supplier Invoices + Ledger).
 */
export function createDailyReconciliationProcessor(deps: DailyReconciliationProcessorDeps) {
  return async function processDailyReconciliationJob(
    data: DailyReconciliationJobPayload,
  ): Promise<ReconciliationReport> {
    const targetDateISO = data.targetDateISO ?? getPreviousUtcDateISO();
    const report = await deps.observability.reconcileDailyFinancials(targetDateISO, {
      currency: data.currency ?? 'MXN',
      correlationId: data.correlationId,
    });

    if (report.discrepancyCents !== 0) {
      deps.logger?.error('Conciliación diaria detectó discrepancia financiera P1 (R-PAY-07)', {
        correlationId: data.correlationId,
        targetDateISO,
        discrepancyCents: report.discrepancyCents,
        findings: report.discrepancies.length,
      });
    } else {
      deps.logger?.info('Conciliación diaria completada sin discrepancias', {
        correlationId: data.correlationId,
        targetDateISO,
        ordersPaidCount: report.ordersPaidCount,
        ordersPaidCents: report.ordersPaidCents,
      });
    }

    return report;
  };
}
