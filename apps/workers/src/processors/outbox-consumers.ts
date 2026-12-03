import type { DropshippingModule, ScopedLoggerPort } from '@pc-tienda/dropshipping';
import type { OutboxEvent } from '@repo/contracts';
import type { DbQueryExecutor } from '@repo/db';
import {
  resolveOrderDispatchTargets,
  type QueueModule,
  type WorkerHandler,
} from '@repo/queue';
import type { RepairRmaModule } from '@repo/repair-rma';
import type { SatUsoCfdi, TaxBillingModule } from '@repo/tax-billing';

export interface OutboxConsumersDeps {
  queueModule: QueueModule;
  dropshippingModule: Pick<DropshippingModule, 'workerHandlers'>;
  repairRmaModule?: Pick<RepairRmaModule, 'intakeService'> | undefined;
  taxBillingModule?: Pick<TaxBillingModule, 'emitElectronicInvoice'> | undefined;
  db?: DbQueryExecutor | undefined;
  logger?: ScopedLoggerPort | undefined;
  /** Hooks opcionales para módulos o pruebas sin acoplar implementaciones concretas. */
  onSuborderFailedRefund?: ((evt: Extract<OutboxEvent, { topic: 'SUBORDER_FAILED_REFUND' }>) => Promise<void>) | undefined;
  onRepairPartRequested?: ((evt: Extract<OutboxEvent, { topic: 'REPAIR_PART_REQUESTED' }>) => Promise<void>) | undefined;
  onRepairPartsArrived?: ((evt: Extract<OutboxEvent, { topic: 'REPAIR_PARTS_ARRIVED' }>) => Promise<void>) | undefined;
  onInvoiceRequested?: ((evt: Extract<OutboxEvent, { topic: 'INVOICE_REQUESTED' }>) => Promise<void>) | undefined;
}

/**
 * Registra consumidores idempotentes de Módulo 6 (`processed_queue_jobs`, reintentos 1m/5m/15m/1h,
 * DLQ y alertas) para los 10 tópicos unificados del bus Outbox.
 */
export function registerAllOutboxTopicConsumers(
  deps: OutboxConsumersDeps,
): WorkerHandler<Record<string, unknown>>[] {
  const { queueModule, dropshippingModule, db, logger } = deps;

  const orderPaidConsumer = queueModule.registerIdempotentConsumer(
    'ORDER_PAID_DISPATCH',
    async (msg, ctx) => {
      let targetFulfillmentIds = msg.fulfillmentOrderIds ?? [];
      if (db) {
        const resolution = await resolveOrderDispatchTargets(
          db,
          msg.orderId,
          msg.fulfillmentOrderIds,
        );
        if (resolution.skippedReason === 'MANUAL_FRAUD_REVIEW') {
          logger?.warn('ORDER_PAID_DISPATCH pausado: orden retenida por antifraude manual (R-SEC-05)', {
            orderId: msg.orderId,
            correlationId: ctx.correlationId,
          });
          return;
        }
        if (resolution.skippedReason) {
          logger?.info('ORDER_PAID_DISPATCH omitido por estado terminal de orden', {
            orderId: msg.orderId,
            reason: resolution.skippedReason,
            correlationId: ctx.correlationId,
          });
          return;
        }
        targetFulfillmentIds = resolution.fulfillmentOrderIds;
      }

      if (targetFulfillmentIds.length === 0) {
        logger?.info('ORDER_PAID_DISPATCH sin sub-órdenes dropshipping pendientes', {
          orderId: msg.orderId,
          correlationId: ctx.correlationId,
        });
        return;
      }

      await dropshippingModule.workerHandlers.onOrderPaidDispatch({
        fulfillmentOrderIds: targetFulfillmentIds,
        correlationId: ctx.correlationId,
      });
    },
  );

  const retryConsumer = queueModule.registerIdempotentConsumer(
    'FULFILLMENT_RETRY_DISPATCH',
    async (msg, ctx) => {
      await dropshippingModule.workerHandlers.onFulfillmentRetry({
        fulfillmentOrderId: msg.fulfillmentOrderId,
        correlationId: ctx.correlationId,
      });
    },
  );

  const fulfillmentDispatchedConsumer = queueModule.registerIdempotentConsumer(
    'FULFILLMENT_DISPATCHED',
    async (msg, ctx) => {
      logger?.info('Evento FULFILLMENT_DISPATCHED auditado', {
        orderId: msg.orderId,
        fulfillmentOrderId: msg.fulfillmentOrderId,
        supplierId: msg.supplierId,
        supplierOrderId: msg.supplierOrderId,
        correlationId: ctx.correlationId,
      });
    },
  );

  const suborderRefundConsumer = queueModule.registerIdempotentConsumer(
    'SUBORDER_FAILED_REFUND',
    async (msg, ctx) => {
      if (deps.onSuborderFailedRefund) {
        await deps.onSuborderFailedRefund(msg);
      }
      logger?.warn('SUBORDER_FAILED_REFUND procesado por worker de cola', {
        fulfillmentOrderId: msg.fulfillmentOrderId,
        reason: msg.reason,
        correlationId: ctx.correlationId,
      });
    },
  );

  const repairPartRequestedConsumer = queueModule.registerIdempotentConsumer(
    'REPAIR_PART_REQUESTED',
    async (msg, ctx) => {
      if (deps.onRepairPartRequested) {
        await deps.onRepairPartRequested(msg);
      }
      logger?.info('REPAIR_PART_REQUESTED procesado', {
        ticketId: msg.ticketId,
        quoteId: msg.quoteId,
        correlationId: ctx.correlationId,
      });
    },
  );

  const repairPartsArrivedConsumer = queueModule.registerIdempotentConsumer(
    'REPAIR_PARTS_ARRIVED',
    async (msg, ctx) => {
      if (deps.repairRmaModule) {
        await deps.repairRmaModule.intakeService.recordPartsArrived(
          msg.repairTicketId,
          msg.fulfillmentOrderId,
          'worker:outbox',
          ctx.correlationId,
        );
      }
      if (deps.onRepairPartsArrived) {
        await deps.onRepairPartsArrived(msg);
      }
      logger?.info('REPAIR_PARTS_ARRIVED procesado', {
        repairTicketId: msg.repairTicketId,
        fulfillmentOrderId: msg.fulfillmentOrderId,
        correlationId: ctx.correlationId,
      });
    },
  );

  const invoiceRequestedConsumer = queueModule.registerIdempotentConsumer(
    'INVOICE_REQUESTED',
    async (msg, ctx) => {
      let fiscalUuid: string | undefined;
      if (deps.taxBillingModule) {
        const invoice = await deps.taxBillingModule.emitElectronicInvoice(msg.orderId, {
          taxProfileId: msg.taxProfileId,
          usoCfdi: msg.usoCfdi as SatUsoCfdi | undefined,
          idempotencyKey: msg.idempotencyKey ?? `outbox:invoice:${msg.orderId}`,
          correlationId: ctx.correlationId,
          actorId: 'worker:outbox',
          actorRole: 'system',
        });
        fiscalUuid = invoice.fiscalUuid;
      }
      if (deps.onInvoiceRequested) {
        await deps.onInvoiceRequested(msg);
      }
      logger?.info('INVOICE_REQUESTED procesado para facturación CFDI 4.0', {
        orderId: msg.orderId,
        fiscalUuid,
        correlationId: ctx.correlationId,
      });
    },
  );

  const catalogChangedConsumer = queueModule.registerIdempotentConsumer(
    'CATALOG_AVAILABILITY_CHANGED',
    async (msg, ctx) => {
      logger?.info('CATALOG_AVAILABILITY_CHANGED coalescido procesado', {
        count: msg.productIds.length,
        correlationId: ctx.correlationId,
      });
    },
  );

  const trackingUpdatedConsumer = queueModule.registerIdempotentConsumer(
    'SHIPMENT_TRACKING_UPDATED',
    async (msg, ctx) => {
      logger?.info('SHIPMENT_TRACKING_UPDATED procesado', {
        fulfillmentOrderId: msg.fulfillmentOrderId,
        carrier: msg.carrier,
        trackingNumber: msg.trackingNumber,
        correlationId: ctx.correlationId,
      });
    },
  );

  const circuitOpenedConsumer = queueModule.registerIdempotentConsumer(
    'SUPPLIER_CIRCUIT_OPENED',
    async (msg, ctx) => {
      await queueModule.alertSink.sendAlert({
        severity: 'WARNING',
        title: `Circuit Breaker abierto en proveedor ${msg.supplierId}`,
        message: msg.reason,
        topic: msg.topic,
        correlationId: ctx.correlationId,
        attempts: ctx.attemptNumber,
        errorMessage: msg.reason,
        occurredAtIso: new Date().toISOString(),
        metadata: {
          supplierId: msg.supplierId,
          errorRateBps: msg.errorRateBps,
        },
      });
    },
  );

  return [
    orderPaidConsumer,
    retryConsumer,
    fulfillmentDispatchedConsumer,
    suborderRefundConsumer,
    repairPartRequestedConsumer,
    repairPartsArrivedConsumer,
    invoiceRequestedConsumer,
    catalogChangedConsumer,
    trackingUpdatedConsumer,
    circuitOpenedConsumer,
  ] as unknown as WorkerHandler<Record<string, unknown>>[];
}
