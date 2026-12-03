import type { TrackingSyncStats } from '../contracts/types.js';
import type {
  FulfillmentRepository,
  OutboxPublisherPort,
  RealtimeSignalPort,
  ScopedLoggerPort,
} from '../ports/runtime-ports.js';
import type { SupplierAdapter } from '../ports/supplier-adapter.interface.js';
import { CtConnectAdapter } from '../adapters/ct-online/ct.adapter.js';

export interface TrackingSyncDeps {
  adapters: Map<string, SupplierAdapter>;
  fulfillmentRepo: FulfillmentRepository;
  outbox: OutboxPublisherPort;
  realtime: RealtimeSignalPort;
  logger?: ScopedLoggerPort | undefined;
}

/**
 * Sincroniza tracking, CFDI UUID y números de serie por factura (R-CT-06, R-REP-03, R-REP-05).
 */
export class TrackingSyncService {
  constructor(private readonly deps: TrackingSyncDeps) {}

  public async syncActiveShipmentsTracking(batchLimit: number): Promise<TrackingSyncStats> {
    const active = await this.deps.fulfillmentRepo.listActiveSupplierShipments(batchLimit);
    let checkedCount = 0;
    let updatedCount = 0;
    let deliveredCount = 0;
    let serialsCapturedCount = 0;
    let errorsCount = 0;

    for (const fo of active) {
      if (!fo.supplierId || !fo.supplierOrderId) continue;
      const adapter = this.deps.adapters.get(fo.supplierId);
      if (!adapter) continue;

      checkedCount += 1;
      try {
        const update = await adapter.fetchOrderTracking(fo.supplierOrderId);
        let nextStatus = fo.status;
        if (update.status === 'IN_TRANSIT') nextStatus = 'IN_TRANSIT';
        if (update.status === 'DELIVERED') nextStatus = 'DELIVERED';

        const changed =
          nextStatus !== fo.status ||
          (update.trackingNumber && update.trackingNumber !== fo.trackingNumber) ||
          (update.cfdiUuid && update.cfdiUuid !== fo.cfdiUuid);

        if (changed) {
          await this.deps.fulfillmentRepo.updateFulfillmentState({
            fulfillmentOrderId: fo.id,
            status: nextStatus,
            trackingNumber: update.trackingNumber ?? fo.trackingNumber,
            carrierName: update.carrier ?? fo.carrierName,
            cfdiUuid: update.cfdiUuid ?? fo.cfdiUuid,
          });
          updatedCount += 1;

          await this.deps.realtime.emitFulfillmentStatusChange({
            orderId: fo.orderId,
            fulfillmentOrderId: fo.id,
            status: nextStatus,
            trackingNumber: update.trackingNumber ?? fo.trackingNumber,
            linkedRepairTicketId: fo.linkedRepairTicketId,
          });
        }

        if (nextStatus === 'DELIVERED') {
          deliveredCount += 1;
          if (fo.linkedRepairTicketId) {
            await this.deps.outbox.publishEvent({
              topic: 'REPAIR_PARTS_ARRIVED',
              correlationId: `tracking:${fo.id}`,
              payload: {
                repairTicketId: fo.linkedRepairTicketId,
                fulfillmentOrderId: fo.id,
              },
            });
          }
        }

        // R-CT-06: Si CT reporta factura, capturar series en item_serial_numbers
        if (update.invoiceNumber && adapter instanceof CtConnectAdapter) {
          const serialItems = await adapter.fetchSerialNumbersByInvoice(update.invoiceNumber);
          if (serialItems.length > 0) {
            const count = await this.deps.fulfillmentRepo.recordSupplierSerials({
              fulfillmentOrderId: fo.id,
              invoiceNumber: update.invoiceNumber,
              items: serialItems.map((s) => ({ supplierSku: s.codigoCt, series: s.series })),
            });
            serialsCapturedCount += count;
          }
        }
      } catch (err) {
        errorsCount += 1;
        this.deps.logger?.error('Error sincronizando tracking de sub-orden', {
          fulfillmentOrderId: fo.id,
          supplierId: fo.supplierId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      checkedCount,
      updatedCount,
      deliveredCount,
      serialsCapturedCount,
      errorsCount,
    };
  }
}
