import { z } from 'zod';
import { PublicAvailabilityEventSchema } from './catalog';
import { OrderStatusSchema, FulfillmentStatusSchema } from './cart-checkout';
import { RepairStatusSchema } from './repair';

export const OutboxTopicSchema = z.enum([
  'ORDER_PAID_DISPATCH',
  'FULFILLMENT_RETRY_DISPATCH',
  'FULFILLMENT_DISPATCHED',
  'SUBORDER_FAILED_REFUND',
  'REPAIR_PART_REQUESTED',
  'REPAIR_PARTS_ARRIVED',
  'INVOICE_REQUESTED',
  'CATALOG_AVAILABILITY_CHANGED',
  'SHIPMENT_TRACKING_UPDATED',
  'SUPPLIER_CIRCUIT_OPENED',
]);
export type OutboxTopic = z.infer<typeof OutboxTopicSchema>;

export const OutboxEventSchema = z.discriminatedUnion('topic', [
  z.object({
    topic: z.literal('ORDER_PAID_DISPATCH'),
    orderId: z.string().min(1),
    fulfillmentOrderIds: z.array(z.string().min(1)).optional(),
    correlationId: z.string().min(1),
  }),
  z.object({
    topic: z.literal('FULFILLMENT_RETRY_DISPATCH'),
    fulfillmentOrderId: z.string().min(1),
    attempt: z.number().int().positive().optional(),
    reason: z.string().min(1).optional(),
    correlationId: z.string().min(1),
  }),
  z.object({
    topic: z.literal('FULFILLMENT_DISPATCHED'),
    orderId: z.string().min(1),
    fulfillmentOrderId: z.string().min(1),
    supplierId: z.string().min(1),
    supplierOrderId: z.string().min(1),
    trackingNumber: z.string().nullable().optional(),
    correlationId: z.string().min(1),
  }),
  z.object({
    topic: z.literal('SUBORDER_FAILED_REFUND'),
    fulfillmentOrderId: z.string().min(1),
    reason: z.string().min(1),
    orderId: z.string().min(1).optional(),
    refundId: z.string().min(1).optional(),
    refundedCents: z.number().int().nonnegative().optional(),
    correlationId: z.string().min(1),
  }),
  z.object({
    topic: z.literal('REPAIR_PART_REQUESTED'),
    ticketId: z.string().min(1),
    quoteId: z.string().min(1),
    fulfillmentOrderId: z.string().min(1).optional(),
    correlationId: z.string().min(1),
  }),
  z.object({
    topic: z.literal('REPAIR_PARTS_ARRIVED'),
    repairTicketId: z.string().min(1),
    fulfillmentOrderId: z.string().min(1),
    correlationId: z.string().min(1),
  }),
  z.object({
    topic: z.literal('INVOICE_REQUESTED'),
    orderId: z.string().min(1),
    taxProfileId: z.string().min(1).optional(),
    usoCfdi: z.string().min(3).max(5).optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
    correlationId: z.string().min(1),
  }),
  z.object({
    topic: z.literal('CATALOG_AVAILABILITY_CHANGED'),
    productIds: z.array(z.string().min(1)).min(1).max(200),
    correlationId: z.string().min(1),
  }),
  z.object({
    topic: z.literal('SHIPMENT_TRACKING_UPDATED'),
    fulfillmentOrderId: z.string().min(1),
    carrier: z.string().min(1),
    trackingNumber: z.string().min(1),
    correlationId: z.string().min(1),
  }),
  z.object({
    topic: z.literal('SUPPLIER_CIRCUIT_OPENED'),
    supplierId: z.string().min(1),
    reason: z.string().min(1),
    errorRateBps: z.number().int().nonnegative().optional(),
    totalCallsInWindow: z.number().int().nonnegative().optional(),
    failedCallsInWindow: z.number().int().nonnegative().optional(),
    correlationId: z.string().min(1),
  }),
]);
export type OutboxEvent = z.infer<typeof OutboxEventSchema>;

export const RealtimeEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('CATALOG_AVAILABILITY_UPDATED'),
    channel: z.literal('public:catalog'),
    payload: PublicAvailabilityEventSchema,
  }),
  z.object({
    type: z.literal('ORDER_STATUS_UPDATED'),
    channel: z.string(),
    payload: z.object({
      orderId: z.string(),
      orderStatus: OrderStatusSchema,
      fulfillmentUpdates: z.array(
        z.object({
          fulfillmentId: z.string(),
          status: FulfillmentStatusSchema,
          trackingNumber: z.string().nullable(),
        })
      ),
      updatedAt: z.string(),
    }),
  }),
  z.object({
    type: z.literal('REPAIR_TICKET_UPDATED'),
    channel: z.string(),
    payload: z.object({
      ticketId: z.string(),
      trackingCode: z.string(),
      status: RepairStatusSchema,
      linkedFulfillmentOrderId: z.string().nullable(),
      hasPendingQuote: z.boolean(),
      updatedAt: z.string(),
    }),
  }),
]);
export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;
