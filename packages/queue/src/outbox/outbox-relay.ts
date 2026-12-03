import { ValidationError } from '@repo/contracts';
import type { DbQueryExecutor } from '@repo/db';
import {
  toDeterministicUuid,
  type OutboxRecord,
  type QueueJobEnvelope,
} from '../contracts/queue-types.js';
import type {
  AlertSinkPort,
  DeadLetterStorePort,
  OutboxStorePort,
  QueueBrokerPort,
  QueueLoggerPort,
} from '../ports/queue-ports.js';
import {
  calculateStaggeredRetryDelaySeconds,
  DEFAULT_MAX_ATTEMPTS,
  type RetryPolicyConfig,
} from '../retry/backoff-policy.js';

export interface OutboxRelayDeps {
  outboxStore: OutboxStorePort;
  queueBroker: QueueBrokerPort;
  deadLetterStore?: DeadLetterStorePort | undefined;
  alertSink?: AlertSinkPort | undefined;
  logger?: QueueLoggerPort | undefined;
  leaseSeconds?: number | undefined;
  maxRelayAttempts?: number | undefined;
  retryPolicy?: Partial<RetryPolicyConfig> | undefined;
}

/**
 * Releva eventos PENDING desde `outbox_events` (usando `FOR UPDATE SKIP LOCKED`)
 * hacia el bus de colas durable sin mantener transacciones SQL abiertas durante el envío (`R-ARCH-05`).
 */
export class OutboxRelayService {
  private readonly leaseSeconds: number;
  private readonly maxRelayAttempts: number;

  constructor(private readonly deps: OutboxRelayDeps) {
    this.leaseSeconds = deps.leaseSeconds ?? 30;
    this.maxRelayAttempts = deps.maxRelayAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  public async relayPendingOutboxEvents(batchSize: number): Promise<number> {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
      throw new ValidationError('batchSize debe ser entero entre 1 y 500', { batchSize });
    }

    const claimed = await this.deps.outboxStore.claimPending(batchSize, this.leaseSeconds);
    let dispatchedCount = 0;

    for (const record of claimed) {
      const success = await this.relaySingleEvent(record);
      if (success) {
        dispatchedCount += 1;
      }
    }

    return dispatchedCount;
  }

  private async relaySingleEvent(record: OutboxRecord): Promise<boolean> {
    const envelope: QueueJobEnvelope = {
      jobId: record.id,
      topic: record.topic,
      payload: record.payload,
      correlationId: record.correlationId,
      idempotencyKey: `outbox:${record.id}`,
      outboxEventId: record.id,
      replayedFromDlqId: null,
      enqueuedAtIso: new Date().toISOString(),
    };

    try {
      await this.deps.queueBroker.enqueue(record.topic, envelope, {
        jobId: record.id,
        maxAttempts: this.maxRelayAttempts,
      });
      await this.deps.outboxStore.markDispatched(record.id);
      this.deps.logger?.debug('Evento Outbox relevado a cola durable', {
        outboxId: record.id,
        topic: record.topic,
        correlationId: record.correlationId,
      });
      return true;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const retryDelaySeconds = calculateStaggeredRetryDelaySeconds(
        Math.max(1, record.attempts),
        this.deps.retryPolicy,
      );

      const nextStatus = await this.deps.outboxStore.markRetryOrFailed(
        record.id,
        errorMessage,
        retryDelaySeconds,
        this.maxRelayAttempts,
      );

      this.deps.logger?.error('Error relevando evento Outbox al bus de colas', {
        outboxId: record.id,
        topic: record.topic,
        attempts: record.attempts,
        nextStatus,
        correlationId: record.correlationId,
        error: errorMessage,
      });

      if (nextStatus === 'FAILED' && this.deps.deadLetterStore) {
        const occurredAtIso = new Date().toISOString();
        let alertSentAtIso: string | null = null;
        if (this.deps.alertSink) {
          try {
            await this.deps.alertSink.sendAlert({
              severity: 'CRITICAL',
              title: 'Outbox Relay agotó reintentos',
              message: `Evento Outbox ${record.id} (${record.topic}) falló al publicarse y fue movido a DLQ.`,
              topic: record.topic,
              correlationId: record.correlationId,
              attempts: record.attempts,
              errorMessage,
              occurredAtIso,
            });
            alertSentAtIso = occurredAtIso;
          } catch {
            alertSentAtIso = null;
          }
        }

        await this.deps.deadLetterStore.moveToDeadLetter({
          outboxEventId: record.id,
          topic: record.topic,
          payload: record.payload,
          errorMessage,
          attempts: record.attempts,
          idempotencyKey: envelope.idempotencyKey,
          correlationId: record.correlationId,
          sourceQueue: `outbox:${record.topic}`,
          alertSentAtIso,
        });
      }

      return false;
    }
  }
}

export interface OutboxPollerOptions {
  relayService: OutboxRelayService;
  batchSize?: number | undefined;
  pollIntervalMs?: number | undefined;
  logger?: QueueLoggerPort | undefined;
}

/**
 * Loop periódico sin solapamiento para relevar `outbox_events` en workers.
 */
export class OutboxPoller {
  private readonly batchSize: number;
  private readonly pollIntervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;
  private stopped = true;

  constructor(private readonly options: OutboxPollerOptions) {
    this.batchSize = options.batchSize ?? 50;
    this.pollIntervalMs = Math.max(250, options.pollIntervalMs ?? 2000);
  }

  public async tick(): Promise<number> {
    if (this.inFlight) return 0;
    this.inFlight = true;
    try {
      return await this.options.relayService.relayPendingOutboxEvents(this.batchSize);
    } catch (err) {
      this.options.logger?.error('Error en ciclo OutboxPoller', {
        error: err instanceof Error ? err.message : String(err),
      });
      return 0;
    } finally {
      this.inFlight = false;
    }
  }

  public start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      if (!this.stopped) {
        void this.tick();
      }
    }, this.pollIntervalMs);
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    while (this.inFlight) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

export interface OrderDispatchResolution {
  orderId: string;
  orderStatus: string;
  skippedReason: 'ORDER_NOT_FOUND' | 'MANUAL_FRAUD_REVIEW' | 'ORDER_CANCELLED' | null;
  fulfillmentOrderIds: string[];
}

/**
 * Puente A4: `commit_payment_and_emit_outbox` emite `{ topic: 'ORDER_PAID_DISPATCH', orderId }`,
 * mientras el worker de dropshipping requiere `fulfillmentOrderIds[]` verificando antes `R-SEC-05`
 * (no despachar órdenes en revisión antifraude manual).
 */
export async function resolveOrderDispatchTargets(
  db: DbQueryExecutor,
  orderId: string,
  explicitFulfillmentOrderIds?: string[],
): Promise<OrderDispatchResolution> {
  const orderUuid = toDeterministicUuid(orderId, 'pc-tienda:order');
  const orderRes = await db.query<{ id: string; status: string }>(
    `SELECT id, status FROM public.orders WHERE id = $1::uuid`,
    [orderUuid],
  );
  const order = orderRes.rows[0];
  if (!order) {
    if (explicitFulfillmentOrderIds && explicitFulfillmentOrderIds.length > 0) {
      return {
        orderId,
        orderStatus: 'FULFILLMENT_IN_PROGRESS',
        skippedReason: null,
        fulfillmentOrderIds: explicitFulfillmentOrderIds,
      };
    }
    return {
      orderId,
      orderStatus: 'NOT_FOUND',
      skippedReason: 'ORDER_NOT_FOUND',
      fulfillmentOrderIds: [],
    };
  }

  if (order.status === 'MANUAL_FRAUD_REVIEW') {
    return {
      orderId: order.id,
      orderStatus: order.status,
      skippedReason: 'MANUAL_FRAUD_REVIEW',
      fulfillmentOrderIds: [],
    };
  }

  if (order.status === 'CANCELLED_REFUNDED' || order.status === 'REFUNDED' || order.status === 'EXPIRED_RELEASED') {
    return {
      orderId: order.id,
      orderStatus: order.status,
      skippedReason: 'ORDER_CANCELLED',
      fulfillmentOrderIds: [],
    };
  }

  if (order.status === 'PAID_VERIFYING_FRAUD') {
    await db.query(
      `UPDATE public.orders
       SET status = 'FULFILLMENT_IN_PROGRESS', updated_at = pg_catalog.now()
       WHERE id = $1::uuid AND status = 'PAID_VERIFYING_FRAUD'`,
      [order.id],
    );
  }

  if (explicitFulfillmentOrderIds && explicitFulfillmentOrderIds.length > 0) {
    return {
      orderId: order.id,
      orderStatus: 'FULFILLMENT_IN_PROGRESS',
      skippedReason: null,
      fulfillmentOrderIds: explicitFulfillmentOrderIds,
    };
  }

  const foRes = await db.query<{ id: string }>(
    `SELECT id
     FROM public.fulfillment_orders
     WHERE order_id = $1::uuid
       AND fulfillment_type = 'DROPSHIP_SUPPLIER'
       AND status IN ('PENDING_ROUTING', 'QUEUED_FOR_SUPPLIER', 'SUPPLIER_FAILED_RETRY')
     ORDER BY created_at ASC`,
    [order.id],
  );

  return {
    orderId: order.id,
    orderStatus: 'FULFILLMENT_IN_PROGRESS',
    skippedReason: null,
    fulfillmentOrderIds: foRes.rows.map((r) => r.id),
  };
}
