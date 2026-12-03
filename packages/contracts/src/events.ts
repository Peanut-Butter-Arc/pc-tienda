import { z } from 'zod';
import {
  CarrierCodeSchema,
  FulfillmentStatusSchema,
  OrderStatusSchema,
} from './cart-checkout.js';
import { PublicAvailabilityEventSchema } from './catalog.js';
import { CorrelationIdSchema } from './money.js';
import { RepairStatusSchema } from './repair.js';

/**
 * R-SEC-02 / R-SEC-06: Roles internos autorizados (jamás leídos desde user_metadata).
 */
export const StaffRoleSchema = z.enum(['admin', 'technician', 'warehouse', 'ops']);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

/**
 * R-SEC-05: Resultado del motor antifraude pre-despacho.
 */
export const FraudRiskLevelSchema = z.enum(['LOW', 'MEDIUM', 'HIGH']);
export type FraudRiskLevel = z.infer<typeof FraudRiskLevelSchema>;

export const FraudActionSchema = z.enum([
  'AUTO_APPROVE',
  'REQUIRE_3DS',
  'HOLD_FOR_MANUAL_REVIEW',
]);
export type FraudAction = z.infer<typeof FraudActionSchema>;

/**
 * Tópicos canónicos unificados del bus Outbox entre Postgres, Cola Durable, Dropshipping y Taller.
 */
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

/**
 * Unión discriminada estricta de eventos del patrón Outbox (R-ARCH-05 / R-OPS-01).
 */
export const OutboxEventSchema = z.discriminatedUnion('topic', [
  z.object({
    topic: z.literal('ORDER_PAID_DISPATCH'),
    orderId: z.string().min(1),
    fulfillmentOrderIds: z.array(z.string().min(1)).optional(),
    correlationId: CorrelationIdSchema,
  }),
  z.object({
    topic: z.literal('FULFILLMENT_RETRY_DISPATCH'),
    fulfillmentOrderId: z.string().min(1),
    attempt: z.number().int().positive().optional(),
    reason: z.string().min(1).optional(),
    correlationId: CorrelationIdSchema,
  }),
  z.object({
    topic: z.literal('FULFILLMENT_DISPATCHED'),
    orderId: z.string().min(1),
    fulfillmentOrderId: z.string().min(1),
    supplierId: z.string().min(1),
    supplierOrderId: z.string().min(1),
    trackingNumber: z.string().nullable().optional(),
    correlationId: CorrelationIdSchema,
  }),
  z.object({
    topic: z.literal('SUBORDER_FAILED_REFUND'),
    fulfillmentOrderId: z.string().min(1),
    reason: z.string().min(1),
    orderId: z.string().min(1).optional(),
    refundId: z.string().min(1).optional(),
    refundedCents: z.number().int().nonnegative().optional(),
    correlationId: CorrelationIdSchema,
  }),
  z.object({
    topic: z.literal('REPAIR_PART_REQUESTED'),
    ticketId: z.string().min(1),
    quoteId: z.string().min(1),
    fulfillmentOrderId: z.string().min(1).optional(),
    correlationId: CorrelationIdSchema,
  }),
  z.object({
    topic: z.literal('REPAIR_PARTS_ARRIVED'),
    repairTicketId: z.string().min(1),
    fulfillmentOrderId: z.string().min(1),
    correlationId: CorrelationIdSchema,
  }),
  z.object({
    topic: z.literal('INVOICE_REQUESTED'),
    orderId: z.string().min(1),
    taxProfileId: z.string().min(1).optional(),
    usoCfdi: z.string().min(3).max(5).optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
    correlationId: CorrelationIdSchema,
  }),
  z.object({
    topic: z.literal('CATALOG_AVAILABILITY_CHANGED'),
    productIds: z.array(z.string().min(1)).min(1).max(200),
    correlationId: CorrelationIdSchema,
  }),
  z.object({
    topic: z.literal('SHIPMENT_TRACKING_UPDATED'),
    fulfillmentOrderId: z.string().min(1),
    carrier: CarrierCodeSchema,
    trackingNumber: z.string().min(1),
    correlationId: CorrelationIdSchema,
  }),
  z.object({
    topic: z.literal('SUPPLIER_CIRCUIT_OPENED'),
    supplierId: z.string().min(1),
    reason: z.string().min(1),
    errorRateBps: z.number().int().nonnegative().optional(),
    totalCallsInWindow: z.number().int().nonnegative().optional(),
    failedCallsInWindow: z.number().int().nonnegative().optional(),
    correlationId: CorrelationIdSchema,
  }),
]);
export type OutboxEvent = z.infer<typeof OutboxEventSchema>;

export const OutboxStatusSchema = z.enum(['PENDING', 'PROCESSING', 'DISPATCHED', 'FAILED']);
export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;

export const DeadLetterStatusSchema = z.enum(['PENDING_REPLAY', 'REPLAYED']);
export type DeadLetterStatus = z.infer<typeof DeadLetterStatusSchema>;

export const DeadLetterJobDTOSchema = z.object({
  id: z.string().min(1),
  outboxEventId: z.string().nullable(),
  topic: OutboxTopicSchema,
  payload: z.record(z.unknown()),
  errorMessage: z.string().min(1),
  attempts: z.number().int().nonnegative(),
  idempotencyKey: z.string().nullable().optional(),
  correlationId: z.string().nullable().optional(),
  sourceQueue: z.string().nullable().optional(),
  status: DeadLetterStatusSchema,
  alertSentAt: z.string().nullable().optional(),
  replayedAt: z.string().nullable(),
  replayedBy: z.string().nullable(),
  createdAt: z.string(),
});
export type DeadLetterJobDTO = z.infer<typeof DeadLetterJobDTOSchema>;

export const KillSwitchSnapshotSchema = z.object({
  dropshippingEnabled: z.boolean(),
  disabledSuppliers: z.array(z.string().min(1)),
  disabledCategories: z.array(z.string().min(1)),
  updatedAt: z.string(),
});
export type KillSwitchSnapshot = z.infer<typeof KillSwitchSnapshotSchema>;

/**
 * R-DB-03 / R-DB-04: Eventos Realtime segregados (público sin PII vs canales privados).
 */
export const RealtimeEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('CATALOG_AVAILABILITY_UPDATED'),
    channel: z.literal('public:catalog'),
    payload: PublicAvailabilityEventSchema,
  }),
  z.object({
    type: z.literal('ORDER_STATUS_UPDATED'),
    channel: z.string().regex(/^private:order:[A-Za-z0-9_-]+$/),
    payload: z.object({
      orderId: z.string().min(1),
      orderStatus: OrderStatusSchema,
      fulfillmentUpdates: z.array(
        z.object({
          fulfillmentId: z.string().min(1),
          status: FulfillmentStatusSchema,
          trackingNumber: z.string().nullable(),
        }),
      ),
      updatedAt: z.string().datetime(),
    }),
  }),
  z.object({
    type: z.literal('REPAIR_TICKET_UPDATED'),
    channel: z.string().regex(/^private:repair:[A-Za-z0-9_-]+$/),
    payload: z.object({
      ticketId: z.string().min(1),
      trackingCode: z.string().min(1),
      status: RepairStatusSchema,
      linkedFulfillmentOrderId: z.string().nullable(),
      hasPendingQuote: z.boolean(),
      updatedAt: z.string().datetime(),
    }),
  }),
]);
export type RealtimeEvent = z.infer<typeof RealtimeEventSchema>;
