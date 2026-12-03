import type {
  DispatchResult,
  DropshippingModule,
  ScopedLoggerPort,
} from '@pc-tienda/dropshipping';
import {
  QUEUE_NAMES,
  forwardFailedJobToDlq,
  type DlqSender,
  type OrderDispatchJobPayload,
} from '../queues.js';

export interface OrderDispatchProcessorDeps {
  module: Pick<DropshippingModule, 'workerHandlers'>;
  dlq: DlqSender;
  logger?: ScopedLoggerPort | undefined;
}

export interface JobExecutionMeta {
  jobId?: string | undefined;
  jobName?: string | undefined;
  attemptsMade: number;
  maxAttempts: number;
}

/**
 * R-OPS-01 & R-OPS-02: Consumidor idempotente de eventos `ORDER_PAID_DISPATCH`
 * y `FULFILLMENT_RETRY_DISPATCH` con envío automático a DLQ si agota intentos.
 */
export function createOrderDispatchProcessor(deps: OrderDispatchProcessorDeps) {
  return async function processOrderDispatchJob(
    data: OrderDispatchJobPayload,
    meta: JobExecutionMeta,
  ): Promise<DispatchResult[]> {
    try {
      if (data.topic === 'ORDER_PAID_DISPATCH') {
        const results = await deps.module.workerHandlers.onOrderPaidDispatch({
          fulfillmentOrderIds: data.fulfillmentOrderIds,
          correlationId: data.correlationId,
        });
        deps.logger?.info('Procesado ORDER_PAID_DISPATCH', {
          correlationId: data.correlationId,
          count: results.length,
          outcomes: results.map((r) => ({ id: r.fulfillmentOrderId, outcome: r.outcome })),
        });
        return results;
      }

      const single = await deps.module.workerHandlers.onFulfillmentRetry({
        fulfillmentOrderId: data.fulfillmentOrderId,
        correlationId: data.correlationId,
      });
      deps.logger?.info('Procesado FULFILLMENT_RETRY_DISPATCH', {
        correlationId: data.correlationId,
        fulfillmentOrderId: data.fulfillmentOrderId,
        outcome: single.outcome,
      });
      return [single];
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const isFinalAttempt = meta.attemptsMade + 1 >= meta.maxAttempts;

      deps.logger?.error('Error en worker de despacho dropshipping', {
        correlationId: data.correlationId,
        topic: data.topic,
        attemptsMade: meta.attemptsMade,
        maxAttempts: meta.maxAttempts,
        isFinalAttempt,
        error: errorMessage,
      });

      if (isFinalAttempt) {
        await forwardFailedJobToDlq(deps.dlq, {
          sourceQueue: QUEUE_NAMES.ORDER_DISPATCH,
          originalJobId: meta.jobId,
          jobName: meta.jobName ?? data.topic,
          payload: data,
          errorMessage,
          attemptsMade: meta.attemptsMade + 1,
          failedAtIso: new Date().toISOString(),
        });
      }

      throw err;
    }
  };
}
