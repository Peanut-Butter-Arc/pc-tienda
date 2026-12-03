import {
  DomainError,
  type MoneyCents,
  type PaymentCaptureMode,
  type PaymentGateway,
  type PaymentMethodKind,
  type PaymentStatus,
  type RefundReason,
  type StorefrontCurrency,
} from '@repo/contracts';
import { toMoneyCents } from '@repo/domain';
import {
  commitPaymentAndEmitOutbox,
  insertAuditLog,
  type DbQueryExecutor,
} from '@repo/db';
import type {
  PaymentRepositoryPort,
  PersistedFulfillmentForRefund,
  PersistedOrderForPayment,
  PersistedPaymentRecord,
} from '../ports/payment-gateway.interface.js';

function toInt(value: string | number | bigint | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return Math.trunc(value);
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export class PostgresPaymentRepository implements PaymentRepositoryPort {
  constructor(private readonly db: DbQueryExecutor) {}

  public async getOrderForPayment(orderId: string): Promise<PersistedOrderForPayment | null> {
    const res = await this.db.query<{
      id: string;
      order_number: string;
      customer_id: string;
      status: string;
      currency: StorefrontCurrency;
      total_cents: string | number;
      shipping_cents: string | number;
      tax_cents: string | number;
      fraud_risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
      correlation_id: string;
    }>(
      `SELECT
         id, order_number, customer_id, status, currency,
         total_cents, shipping_cents, tax_cents, fraud_risk_level, correlation_id
       FROM public.orders
       WHERE id = $1::uuid
       LIMIT 1`,
      [orderId],
    );
    const row = res.rows[0];
    if (!row) return null;

    return {
      id: row.id,
      orderNumber: row.order_number,
      customerId: row.customer_id,
      status: row.status,
      currency: row.currency,
      totalCents: toMoneyCents(toInt(row.total_cents)),
      shippingCents: toMoneyCents(toInt(row.shipping_cents)),
      taxCents: toMoneyCents(toInt(row.tax_cents)),
      fraudRiskLevel: row.fraud_risk_level,
      correlationId: row.correlation_id,
    };
  }

  public async getLatestPaymentForOrder(orderId: string): Promise<PersistedPaymentRecord | null> {
    const res = await this.db.query<{
      id: string;
      order_id: string;
      gateway: PaymentGateway;
      gateway_payment_id: string | null;
      payment_method_kind: PaymentMethodKind;
      capture_mode: PaymentCaptureMode;
      status: PaymentStatus;
      amount_cents: string | number;
      captured_cents: string | number;
      refunded_cents: string | number;
      currency: StorefrontCurrency;
      attempt_number: number;
      idempotency_key: string;
    }>(
      `SELECT * FROM public.payments
       WHERE order_id = $1::uuid
       ORDER BY created_at DESC
       LIMIT 1`,
      [orderId],
    );
    const row = res.rows[0];
    if (!row) return null;

    return {
      id: row.id,
      orderId: row.order_id,
      gateway: row.gateway,
      gatewayPaymentId: row.gateway_payment_id,
      paymentMethodKind: row.payment_method_kind,
      captureMode: row.capture_mode,
      status: row.status,
      amountCents: toMoneyCents(toInt(row.amount_cents)),
      capturedCents: toMoneyCents(toInt(row.captured_cents)),
      refundedCents: toMoneyCents(toInt(row.refunded_cents)),
      currency: row.currency,
      attemptNumber: toInt(row.attempt_number),
      idempotencyKey: row.idempotency_key,
    };
  }

  public async countPaymentsForOrder(orderId: string): Promise<number> {
    const res = await this.db.query<{ cnt: string | number }>(
      `SELECT COUNT(*)::integer AS cnt FROM public.payments WHERE order_id = $1::uuid`,
      [orderId],
    );
    return toInt(res.rows[0]?.cnt);
  }

  public async createPaymentRecord(input: {
    orderId: string;
    gateway: PaymentGateway;
    gatewayPaymentId: string;
    paymentMethodKind: PaymentMethodKind;
    captureMode: PaymentCaptureMode;
    status: PaymentStatus;
    amountCents: MoneyCents;
    currency: StorefrontCurrency;
    attemptNumber: number;
    idempotencyKey: string;
  }): Promise<PersistedPaymentRecord> {
    const dbMethodKind =
      input.paymentMethodKind === 'spei' || input.paymentMethodKind === 'oxxo'
        ? input.paymentMethodKind
        : 'card';

    const res = await this.db.query<{
      id: string;
      order_id: string;
      gateway: PaymentGateway;
      gateway_payment_id: string | null;
      payment_method_kind: PaymentMethodKind;
      capture_mode: PaymentCaptureMode;
      status: PaymentStatus;
      amount_cents: string | number;
      captured_cents: string | number;
      refunded_cents: string | number;
      currency: StorefrontCurrency;
      attempt_number: number;
      idempotency_key: string;
    }>(
      `INSERT INTO public.payments (
         order_id, gateway, gateway_payment_id, payment_method_kind,
         capture_mode, status, amount_cents, currency, attempt_number, idempotency_key
       )
       VALUES ($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text, $7::bigint, $8::text, $9::integer, $10::text)
       ON CONFLICT (idempotency_key) DO UPDATE
       SET gateway_payment_id = COALESCE(public.payments.gateway_payment_id, EXCLUDED.gateway_payment_id)
       RETURNING *`,
      [
        input.orderId,
        input.gateway,
        input.gatewayPaymentId,
        dbMethodKind,
        input.captureMode,
        input.status,
        input.amountCents,
        input.currency,
        input.attemptNumber,
        input.idempotencyKey,
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new DomainError('CONFLICT', 'No se pudo persistir registro de pago', 500);
    }

    return {
      id: row.id,
      orderId: row.order_id,
      gateway: row.gateway,
      gatewayPaymentId: row.gateway_payment_id,
      paymentMethodKind: row.payment_method_kind,
      captureMode: row.capture_mode,
      status: row.status,
      amountCents: toMoneyCents(toInt(row.amount_cents)),
      capturedCents: toMoneyCents(toInt(row.captured_cents)),
      refundedCents: toMoneyCents(toInt(row.refunded_cents)),
      currency: row.currency,
      attemptNumber: toInt(row.attempt_number),
      idempotencyKey: row.idempotency_key,
    };
  }

  public async markPaymentAuthorized(input: {
    gatewayPaymentId: string;
    orderId: string;
  }): Promise<void> {
    await this.db.query(
      `UPDATE public.payments
       SET status = 'authorized', updated_at = pg_catalog.now()
       WHERE gateway_payment_id = $1::text
         AND order_id = $2::uuid
         AND status IN ('created', 'requires_action')`,
      [input.gatewayPaymentId, input.orderId],
    );
  }

  public async markPaymentCaptured(input: {
    paymentId: string;
    capturedCents: MoneyCents;
  }): Promise<void> {
    await this.db.query(
      `UPDATE public.payments
       SET status = 'captured',
           captured_cents = GREATEST(captured_cents, $2::bigint),
           updated_at = pg_catalog.now()
       WHERE id = $1::uuid`,
      [input.paymentId, input.capturedCents],
    );
  }

  public async markPaymentFailedOrCancelled(input: {
    gatewayPaymentId: string;
    status: 'failed' | 'cancelled';
  }): Promise<void> {
    // El esquema SQL de payments permite status en ('created','requires_action','authorized','captured','partially_refunded','refunded','disputed')
    await this.db.query(
      `UPDATE public.payments
       SET status = CASE WHEN status = 'created' THEN 'requires_action' ELSE status END,
           updated_at = pg_catalog.now()
       WHERE gateway_payment_id = $1::text`,
      [input.gatewayPaymentId],
    );
  }

  public async commitPaymentWebhook(input: {
    provider: PaymentGateway;
    providerEventId: string;
    orderId: string;
    amountCents: MoneyCents;
    currency: StorefrontCurrency;
    rawPayload: Record<string, unknown>;
  }) {
    const rpcResult = await commitPaymentAndEmitOutbox(this.db, {
      provider: input.provider,
      providerEventId: input.providerEventId,
      orderId: input.orderId,
      amountCents: input.amountCents as unknown as Parameters<typeof commitPaymentAndEmitOutbox>[1]['amountCents'],
      currency: input.currency,
      rawPayload: input.rawPayload,
    });

    if (rpcResult.already_processed) {
      return {
        alreadyProcessed: true,
        orderId: rpcResult.order_id,
      };
    }

    const order = await this.getOrderForPayment(input.orderId);
    let nextStatus = order?.status ?? 'PAID_VERIFYING_FRAUD';

    if (order) {
      if (order.fraudRiskLevel === 'HIGH') {
        nextStatus = 'MANUAL_FRAUD_REVIEW';
        await this.db.query(
          `UPDATE public.orders SET status = 'MANUAL_FRAUD_REVIEW', updated_at = pg_catalog.now() WHERE id = $1::uuid`,
          [order.id],
        );
      } else {
        nextStatus = 'FULFILLMENT_IN_PROGRESS';
        await this.db.query(
          `UPDATE public.orders SET status = 'FULFILLMENT_IN_PROGRESS', updated_at = pg_catalog.now() WHERE id = $1::uuid`,
          [order.id],
        );
        await this.db.query(
          `UPDATE public.fulfillment_orders
           SET status = CASE
             WHEN fulfillment_type = 'LOCAL_WAREHOUSE' THEN 'PICKING_LOCAL'
             WHEN fulfillment_type = 'LOCAL_ASSEMBLY' THEN 'WAITING_BUILD_BENCH'
             ELSE 'QUEUED_FOR_SUPPLIER'
           END,
           updated_at = pg_catalog.now()
           WHERE order_id = $1::uuid AND status = 'PENDING_ROUTING'`,
          [order.id],
        );
      }
    }

    return {
      alreadyProcessed: false,
      orderId: rpcResult.order_id,
      ledgerTransactionId: rpcResult.ledger_transaction_id,
      outboxEventId: rpcResult.outbox_event_id,
      nextOrderStatus: nextStatus,
    };
  }

  public async getFulfillmentForRefund(
    fulfillmentOrderId: string,
  ): Promise<PersistedFulfillmentForRefund | null> {
    const foRes = await this.db.query<{
      id: string;
      order_id: string;
      shipping_cents: string | number;
    }>(
      `SELECT id, order_id, shipping_cents
       FROM public.fulfillment_orders
       WHERE id = $1::uuid
       LIMIT 1`,
      [fulfillmentOrderId],
    );
    const fo = foRes.rows[0];
    if (!fo) return null;

    const itemsRes = await this.db.query<{
      id: string;
      qty: number;
      unit_retail_cents: string | number;
    }>(
      `SELECT id, qty, unit_retail_cents
       FROM public.fulfillment_items
       WHERE fulfillment_order_id = $1::uuid`,
      [fulfillmentOrderId],
    );

    return {
      id: fo.id,
      orderId: fo.order_id,
      shippingCents: toMoneyCents(toInt(fo.shipping_cents)),
      items: itemsRes.rows.map((it) => ({
        id: it.id,
        qty: toInt(it.qty),
        unitRetailCents: toMoneyCents(toInt(it.unit_retail_cents)),
      })),
    };
  }

  public async recordPartialRefund(input: {
    paymentId: string;
    orderId: string;
    fulfillmentOrderId: string;
    gatewayRefundId: string;
    amountCents: MoneyCents;
    currency: StorefrontCurrency;
    reason: RefundReason;
    idempotencyKey: string;
    actorId: string;
    correlationId: string;
  }): Promise<{ refundId: string; createdAtIso: string }> {
    const actorUuid = /^[0-9a-f-]{36}$/i.test(input.actorId) ? input.actorId : null;

    const res = await this.db.query<{ id: string; created_at: string | Date }>(
      `INSERT INTO public.refunds (
         payment_id, fulfillment_order_id, gateway_refund_id,
         amount_cents, currency, reason, idempotency_key, actor_id
       )
       VALUES ($1::uuid, $2::uuid, $3::text, $4::bigint, $5::text, $6::text, $7::text, $8::uuid)
       ON CONFLICT (idempotency_key) DO UPDATE
       SET gateway_refund_id = COALESCE(public.refunds.gateway_refund_id, EXCLUDED.gateway_refund_id)
       RETURNING id, created_at`,
      [
        input.paymentId,
        input.fulfillmentOrderId,
        input.gatewayRefundId,
        input.amountCents,
        input.currency,
        input.reason,
        input.idempotencyKey,
        actorUuid,
      ],
    );

    const payRes = await this.db.query<{ captured_cents: string | number; refunded_cents: string | number }>(
      `SELECT captured_cents, refunded_cents FROM public.payments WHERE id = $1::uuid FOR UPDATE`,
      [input.paymentId],
    );
    const payRow = payRes.rows[0];
    if (payRow) {
      const captured = toInt(payRow.captured_cents);
      const nextRefunded = toInt(payRow.refunded_cents) + input.amountCents;
      if (nextRefunded > captured) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Reembolso acumulado (${nextRefunded}) supera monto capturado (${captured})`,
          409,
        );
      }
      const nextPayStatus = nextRefunded >= captured ? 'refunded' : 'partially_refunded';
      await this.db.query(
        `UPDATE public.payments
         SET refunded_cents = $2::bigint, status = $3::text, updated_at = pg_catalog.now()
         WHERE id = $1::uuid`,
        [input.paymentId, nextRefunded, nextPayStatus],
      );
      await this.db.query(
        `UPDATE public.orders
         SET status = $2::text, updated_at = pg_catalog.now()
         WHERE id = $1::uuid`,
        [input.orderId, nextRefunded >= captured ? 'CANCELLED_REFUNDED' : 'PARTIALLY_REFUNDED'],
      );
    }

    await insertAuditLog(this.db, {
      actorId: actorUuid,
      actorRole: 'system',
      action: 'PARTIAL_FULFILLMENT_REFUND_ISSUED',
      entityType: 'refund',
      entityId: res.rows[0]?.id ?? input.fulfillmentOrderId,
      afterState: {
        fulfillmentOrderId: input.fulfillmentOrderId,
        amountCents: input.amountCents,
        reason: input.reason,
        gatewayRefundId: input.gatewayRefundId,
      },
      correlationId: input.correlationId,
    });

    const createdAt = res.rows[0]?.created_at;
    return {
      refundId: res.rows[0]?.id ?? input.gatewayRefundId,
      createdAtIso:
        createdAt instanceof Date
          ? createdAt.toISOString()
          : createdAt
            ? new Date(createdAt).toISOString()
            : new Date().toISOString(),
    };
  }
}
