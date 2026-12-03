import {
  toMoneyCents,
  type MoneyCents,
  type PaymentRefundPort,
  type ScopedLoggerPort,
} from '@pc-tienda/dropshipping';
import type { DbQueryExecutor } from '@repo/db';
import type { PaymentsModule } from '@repo/payments';

/**
 * Puente entre `@pc-tienda/dropshipping` (PaymentRefundPort) y `@repo/payments` (`PaymentsModule`)
 * para captura diferida pre-despacho (R-PAY-03) y reembolsos parciales automáticos (R-PAY-06).
 */
export class PaymentsModuleRefundBridge implements PaymentRefundPort {
  constructor(
    private readonly paymentsModule: PaymentsModule,
    private readonly db?: DbQueryExecutor | undefined,
    private readonly logger?: ScopedLoggerPort | undefined,
  ) {}

  public async captureAuthorizedOrderIfNeeded(
    orderId: string,
    correlationId: string,
  ): Promise<void> {
    const latest = await this.paymentsModule.repository.getLatestPaymentForOrder(orderId);
    if (!latest) {
      this.logger?.warn('captureAuthorizedOrderIfNeeded: pago no encontrado para orden', {
        orderId,
        correlationId,
      });
      return;
    }
    if (latest.status === 'authorized') {
      await this.paymentsModule.captureAuthorizedPayment(orderId, correlationId);
      this.logger?.info('Pago pre-autorizado capturado antes de confirmar orden al proveedor', {
        orderId,
        paymentId: latest.id,
        correlationId,
      });
    }
  }

  public async issuePartialFulfillmentRefund(input: {
    fulfillmentOrderId: string;
    reason: 'SUPPLIER_OUT_OF_STOCK' | 'SUPPLIER_REJECTED' | 'CIRCUIT_OPEN';
    actorId: string;
    correlationId: string;
  }): Promise<{
    refundId: string;
    refundedCents: MoneyCents;
  }> {
    // Idempotencia rápida si ya se registró un reembolso previo para esta sub-orden
    if (this.db) {
      const existing = await this.db.query<{ id: string; amount_cents: string | number }>(
        `SELECT id::text AS id, amount_cents
         FROM public.refunds
         WHERE fulfillment_order_id = $1::uuid
           AND status = 'succeeded'
         ORDER BY created_at DESC
         LIMIT 1`,
        [input.fulfillmentOrderId],
      );
      if (existing.rows[0]) {
        return {
          refundId: existing.rows[0].id,
          refundedCents: toMoneyCents(Number(existing.rows[0].amount_cents), 'MXN'),
        };
      }
    }

    const mappedReason =
      input.reason === 'SUPPLIER_OUT_OF_STOCK'
        ? 'SUPPLIER_OUT_OF_STOCK'
        : 'PARTIAL_FULFILLMENT_FAILED';

    const refund = await this.paymentsModule.orchestrator.issuePartialFulfillmentRefund({
      fulfillmentOrderId: input.fulfillmentOrderId,
      reason: mappedReason,
      actorId: input.actorId,
      correlationId: input.correlationId,
    });

    return {
      refundId: refund.id,
      refundedCents: toMoneyCents(refund.amountCents, 'MXN'),
    };
  }
}
