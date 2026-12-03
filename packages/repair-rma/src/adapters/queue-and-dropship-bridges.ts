import crypto from 'node:crypto';
import type {
  AddressDTO,
  DropshippingModule,
  FulfillmentRepository,
  SupplierAdapter,
} from '@pc-tienda/dropshipping';
import { toMoneyCents as toDropshipCents } from '@pc-tienda/dropshipping';
import { RealtimeEventSchema, type RealtimeEvent } from '@repo/contracts';
import type { DbQueryExecutor } from '@repo/db';
import type { OutboxPublisher } from '@repo/queue';
import type {
  DropshipProcurementPort,
  RepairOutboxPort,
  RepairRealtimePort,
  SupplierRmaPort,
} from '../ports/repair-ports.js';

/**
 * Puente de Módulo 7 hacia Módulo 6 (@repo/queue): publica REPAIR_PART_REQUESTED
 * en el Outbox transaccional durable.
 */
export class QueueOutboxRepairAdapter implements RepairOutboxPort {
  constructor(private readonly outboxPublisher: OutboxPublisher) {}

  public async publishRepairPartRequested(input: {
    ticketId: string;
    quoteId: string;
    fulfillmentOrderId: string;
    correlationId: string;
  }): Promise<void> {
    await this.outboxPublisher.publish({
      topic: 'REPAIR_PART_REQUESTED',
      ticketId: input.ticketId,
      quoteId: input.quoteId,
      fulfillmentOrderId: input.fulfillmentOrderId,
      correlationId: input.correlationId,
    });
  }
}

export interface DropshippingModuleRepairBridgeDeps {
  dropshippingModule: Pick<
    DropshippingModule,
    'planSplitFulfillmentOrders' | 'dispatchFulfillmentOrderToSupplier'
  >;
  fulfillmentRepo: FulfillmentRepository & {
    createFromPlannedOrder?: (input: {
      id: string;
      orderId: string;
      planned: Awaited<ReturnType<DropshippingModule['planSplitFulfillmentOrders']>>['fulfillmentOrders'][number];
      shippingAddress: AddressDTO;
      linkedRepairTicketId?: string | null;
    }) => { id: string };
  };
  adapters: SupplierAdapter[];
  storeShippingAddress: AddressDTO;
}

/**
 * Puente oficial de Módulo 7 -> Módulo 2 (@pc-tienda/dropshipping) para R-REP-05 (refacciones
 * enviadas a TIENDA_LOCAL) y apertura de RMA ante el proveedor mayorista original.
 */
export class DropshippingModuleRepairBridge
  implements DropshipProcurementPort, SupplierRmaPort
{
  private readonly adapterMap: Map<string, SupplierAdapter>;

  constructor(private readonly deps: DropshippingModuleRepairBridgeDeps) {
    this.adapterMap = new Map(deps.adapters.map((a) => [a.supplierId, a]));
  }

  public async createLinkedDropshipOrder(input: {
    repairTicketId: string;
    quoteId: string;
    destination: 'TIENDA_LOCAL';
    lines: Array<{
      id: string;
      productId: string | null;
      description: string;
      quantity: number;
      unitPriceCents: number;
      taxBps?: number | undefined;
    }>;
    correlationId: string;
  }): Promise<{ fulfillmentOrderId: string }> {
    const orderId = `ord_rep_${input.repairTicketId}`;
    const plan = await this.deps.dropshippingModule.planSplitFulfillmentOrders(
      orderId,
      input.lines.map((line, i) => ({
        orderItemId: `rep_line_${line.id}_${i}`,
        masterProductId: line.productId ?? `rep_part_${line.id}`,
        skuName: line.description,
        category: 'HARDWARE',
        qty: line.quantity,
        unitRetailPriceCents: toDropshipCents(line.unitPriceCents, 'MXN'),
        taxBps: line.taxBps ?? 1600,
        isService: false,
      })),
      this.deps.storeShippingAddress,
    );

    const planned = plan.fulfillmentOrders[0];
    if (!planned) {
      throw new Error(`No hay oferta viable en mayoristas para las refacciones del ticket ${input.repairTicketId}`);
    }

    const foId = `fo_rep_${input.repairTicketId}_${crypto.randomUUID().slice(0, 6)}`;
    if (this.deps.fulfillmentRepo.createFromPlannedOrder) {
      this.deps.fulfillmentRepo.createFromPlannedOrder({
        id: foId,
        orderId,
        planned,
        shippingAddress: this.deps.storeShippingAddress,
        linkedRepairTicketId: input.repairTicketId,
      });
    }

    await this.deps.dropshippingModule.dispatchFulfillmentOrderToSupplier(
      foId,
      input.correlationId,
    );
    return { fulfillmentOrderId: foId };
  }

  public async requestSupplierRma(
    input: Parameters<SupplierRmaPort['requestSupplierRma']>[0],
  ): ReturnType<SupplierRmaPort['requestSupplierRma']> {
    const adapter = this.adapterMap.get(input.supplierId);
    if (!adapter) {
      return {
        accepted: true,
        supplierRmaId: `RMA-${input.supplierId}-${input.supplierOrderId}-${input.serialNumber}`,
        instructions: `Expediente RMA generado manualmente para proveedor ${input.supplierId} (orden ${input.supplierOrderId}).`,
      };
    }

    return adapter.requestSupplierRma({
      supplierOrderId: input.supplierOrderId,
      supplierSku: input.supplierSku,
      serialNumber: input.serialNumber,
      reason: `${input.reason}: ${input.notes}`,
      correlationId: input.correlationId,
    });
  }
}

/**
 * Emisor Realtime zero-PII validado contra RealtimeEventSchema de @repo/contracts (R-DB-04).
 */
export class RealtimeContractRepairAdapter implements RepairRealtimePort {
  constructor(
    private readonly options: {
      db?: DbQueryExecutor | undefined;
      onEvent?: ((event: RealtimeEvent) => void | Promise<void>) | undefined;
      now?: (() => Date) | undefined;
    } = {},
  ) {}

  public async emitTicketStatusChanged(input: {
    ticketId: string;
    trackingCode: string;
    status: Parameters<RepairRealtimePort['emitTicketStatusChanged']>[0]['status'];
    linkedFulfillmentOrderId: string | null;
    hasPendingQuote?: boolean | undefined;
  }): Promise<void> {
    const safeId = input.ticketId.replace(/[^A-Za-z0-9_-]/g, '_');
    const event = RealtimeEventSchema.parse({
      type: 'REPAIR_TICKET_UPDATED',
      channel: `private:repair:${safeId}`,
      payload: {
        ticketId: input.ticketId,
        trackingCode: input.trackingCode,
        status: input.status,
        linkedFulfillmentOrderId: input.linkedFulfillmentOrderId,
        hasPendingQuote: Boolean(input.hasPendingQuote),
        updatedAt: (this.options.now ? this.options.now() : new Date()).toISOString(),
      },
    });

    if (this.options.db) {
      await this.options.db.query(
        `INSERT INTO realtime.messages (topic, extension, payload, event, private)
         VALUES ($1::text, 'broadcast', $2::jsonb, 'repair_ticket_updated', true)`,
        [`repair:${input.ticketId}:status`, JSON.stringify(event.payload)],
      );
    }

    if (this.options.onEvent) {
      await this.options.onEvent(event);
    }
  }
}
