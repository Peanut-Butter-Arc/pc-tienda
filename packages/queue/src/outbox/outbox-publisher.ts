import crypto from 'node:crypto';
import {
  OutboxEventSchema,
  ValidationError,
  type OutboxEvent,
  type OutboxTopic,
} from '@repo/contracts';
import type { OutboxRecord } from '../contracts/queue-types.js';
import type { OutboxStorePort } from '../ports/queue-ports.js';

export interface PublishOutboxOptions {
  aggregateType?: string | undefined;
  aggregateId?: string | undefined;
  delaySeconds?: number | undefined;
  now?: (() => Date) | undefined;
}

function inferAggregateInfo(event: OutboxEvent): { aggregateType: string; aggregateId: string } {
  switch (event.topic) {
    case 'ORDER_PAID_DISPATCH':
    case 'INVOICE_REQUESTED':
      return { aggregateType: 'order', aggregateId: event.orderId };
    case 'FULFILLMENT_RETRY_DISPATCH':
    case 'FULFILLMENT_DISPATCHED':
    case 'SUBORDER_FAILED_REFUND':
    case 'SHIPMENT_TRACKING_UPDATED':
      return { aggregateType: 'fulfillment_order', aggregateId: event.fulfillmentOrderId };
    case 'REPAIR_PART_REQUESTED':
      return { aggregateType: 'repair_ticket', aggregateId: event.ticketId };
    case 'REPAIR_PARTS_ARRIVED':
      return { aggregateType: 'repair_ticket', aggregateId: event.repairTicketId };
    case 'CATALOG_AVAILABILITY_CHANGED':
      return {
        aggregateType: 'catalog_batch',
        aggregateId: event.productIds[0] ?? crypto.randomUUID(),
      };
    case 'SUPPLIER_CIRCUIT_OPENED':
      return { aggregateType: 'supplier', aggregateId: event.supplierId };
  }
}

/**
 * Publicador unificado del patrón Outbox (`R-ARCH-05`).
 * Compatible tanto con `OutboxEvent` estricto de `@repo/contracts` como con el puerto
 * `OutboxPublisherPort` de `@pc-tienda/dropshipping`.
 */
export class OutboxPublisher {
  constructor(
    private readonly store: OutboxStorePort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async publish(
    rawEvent: OutboxEvent,
    options: PublishOutboxOptions = {},
  ): Promise<OutboxRecord> {
    const parsed = OutboxEventSchema.safeParse(rawEvent);
    if (!parsed.success) {
      throw new ValidationError('Evento Outbox inválido', {
        issues: parsed.error.issues,
      });
    }

    const event = parsed.data;
    const inferred = inferAggregateInfo(event);
    const delayMs = options.delaySeconds ? Math.max(0, options.delaySeconds) * 1000 : 0;
    const baseNow = (options.now ?? this.now)();
    const availableAtIso = new Date(baseNow.getTime() + delayMs).toISOString();

    return this.store.insertPending({
      topic: event.topic,
      aggregateType: options.aggregateType ?? inferred.aggregateType,
      aggregateId: options.aggregateId ?? inferred.aggregateId,
      payload: event as unknown as Record<string, unknown>,
      correlationId: event.correlationId,
      availableAtIso,
    });
  }

  /**
   * Firma compatible con `OutboxPublisherPort` en `@pc-tienda/dropshipping`.
   */
  public async publishEvent(input: {
    topic: OutboxTopic;
    payload: Record<string, unknown>;
    correlationId: string;
    delaySeconds?: number | undefined;
  }): Promise<void> {
    const candidate = {
      ...input.payload,
      topic: input.topic,
      correlationId: input.correlationId,
    } as OutboxEvent;

    await this.publish(candidate, {
      delaySeconds: input.delaySeconds,
    });
  }
}
