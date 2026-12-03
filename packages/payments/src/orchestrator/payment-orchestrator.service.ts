import crypto from 'node:crypto';
import {
  DomainError,
  type MoneyCents,
  type PaymentCaptureMode,
  type PaymentClientInitDTO,
  type PaymentGateway,
  type PaymentMethodKind,
  type RefundDTO,
  type RefundReason,
  type VerifiedWebhookEvent,
} from '@repo/contracts';
import { toMoneyCents } from '@repo/domain';
import type { DoubleEntryLedgerService } from '../ledger/double-entry-ledger.service.js';
import type {
  GatewayOfflineInstructions,
  PaymentGatewayAdapter,
  PaymentRepositoryPort,
} from '../ports/payment-gateway.interface.js';

export interface CreatePaymentIntentForOrderInput {
  orderId: string;
  userId: string;
  userEmail?: string | undefined;
  gateway: PaymentGateway;
  paymentMethodKind: PaymentMethodKind;
  captureMode: PaymentCaptureMode;
  correlationId: string;
  gatewayTokenRef?: string | undefined;
}

export interface ExtendedPaymentClientInitDTO extends PaymentClientInitDTO {
  offlineInstructions: GatewayOfflineInstructions | null;
}

export interface WebhookProcessResult {
  alreadyProcessed: boolean;
  gateway: PaymentGateway;
  event: VerifiedWebhookEvent;
  orderId: string;
  ledgerTransactionId?: string | undefined;
  outboxEventId?: string | undefined;
  nextOrderStatus?: string | undefined;
}

export interface CaptureResult {
  orderId: string;
  paymentId: string;
  gatewayPaymentId: string;
  capturedCents: MoneyCents;
}

export class PaymentOrchestratorService {
  private readonly adapters: Map<PaymentGateway, PaymentGatewayAdapter>;

  constructor(
    adapters: PaymentGatewayAdapter[],
    private readonly repository: PaymentRepositoryPort,
    private readonly ledger: DoubleEntryLedgerService,
  ) {
    this.adapters = new Map(adapters.map((a) => [a.gateway, a]));
  }

  private getAdapter(gateway: PaymentGateway): PaymentGatewayAdapter {
    const adapter = this.adapters.get(gateway);
    if (!adapter) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Pasarela de pago no configurada en este entorno: ${gateway}`,
        503,
      );
    }
    return adapter;
  }

  /**
   * Lee total_cents autoritativo desde DB (R-ARCH-03), genera idempotencyKey determinista
   * y crea PaymentIntent en Stripe o MercadoPago.
   */
  public async createPaymentIntentForOrder(
    input: CreatePaymentIntentForOrderInput,
  ): Promise<ExtendedPaymentClientInitDTO> {
    const order = await this.repository.getOrderForPayment(input.orderId);
    if (!order) {
      throw new DomainError('NOT_FOUND', `Orden ${input.orderId} no encontrada`, 404);
    }
    if (order.customerId !== input.userId) {
      throw new DomainError('FORBIDDEN', 'No puedes iniciar pagos sobre una orden ajena', 403);
    }
    if (
      order.status !== 'RESERVED_PENDING_PAYMENT' &&
      order.status !== 'PAYMENT_ACTION_REQUIRED' &&
      order.status !== 'DRAFT_CART'
    ) {
      throw new DomainError(
        'INVALID_STATE_TRANSITION',
        `La orden ${order.orderNumber} está en estado ${order.status} y no acepta nuevos intentos de pago`,
        409,
      );
    }

    const attemptNo = (await this.repository.countPaymentsForOrder(order.id)) + 1;
    const idempotencyKey = crypto
      .createHash('sha256')
      .update(`${order.id}:${attemptNo}:${input.gateway}:${input.paymentMethodKind}`)
      .digest('hex');

    const adapter = this.getAdapter(input.gateway);
    const created = await adapter.createPaymentIntent({
      orderId: order.id,
      orderNumber: order.orderNumber,
      userId: input.userId,
      userEmail: input.userEmail,
      amountCents: order.totalCents,
      currency: order.currency,
      paymentMethodKind: input.paymentMethodKind,
      captureMode: input.captureMode,
      idempotencyKey,
      correlationId: input.correlationId,
      gatewayTokenRef: input.gatewayTokenRef,
    });

    await this.repository.createPaymentRecord({
      orderId: order.id,
      gateway: input.gateway,
      gatewayPaymentId: created.gatewayPaymentId,
      paymentMethodKind: input.paymentMethodKind,
      captureMode: input.captureMode,
      status: created.status,
      amountCents: order.totalCents,
      currency: order.currency,
      attemptNumber: attemptNo,
      idempotencyKey,
    });

    return {
      paymentIntentId: created.gatewayPaymentId,
      clientSecret: created.clientSecret,
      gateway: input.gateway,
      captureMode: input.captureMode,
      amountCents: order.totalCents,
      currency: order.currency,
      offlineInstructions: created.offlineInstructions,
    };
  }

  /**
   * R-PAY-01 / R-PAY-02 / R-SEC-04:
   * Recibe Buffer crudo sin parsear, verifica firma HMAC de la pasarela y aplica
   * transición transaccional idempotente hacia commitPaymentWebhook.
   */
  public async handleRawGatewayWebhook(
    gateway: PaymentGateway,
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<WebhookProcessResult> {
    const adapter = this.getAdapter(gateway);
    const { event, rawPayload } = await adapter.verifyAndParseWebhook(rawBody, headers);

    if (event.eventType === 'payment_intent.succeeded') {
      const committed = await this.repository.commitPaymentWebhook({
        provider: gateway,
        providerEventId: event.providerEventId,
        orderId: event.orderId,
        amountCents: event.amountCents,
        currency: event.currency,
        rawPayload,
      });

      return {
        alreadyProcessed: committed.alreadyProcessed,
        gateway,
        event,
        orderId: committed.orderId,
        ledgerTransactionId: committed.ledgerTransactionId,
        outboxEventId: committed.outboxEventId,
        nextOrderStatus: committed.nextOrderStatus,
      };
    }

    if (event.eventType === 'payment_intent.amount_capturable_updated') {
      await this.repository.markPaymentAuthorized({
        gatewayPaymentId: event.gatewayPaymentId,
        orderId: event.orderId,
      });
    } else if (
      event.eventType === 'payment_intent.payment_failed' ||
      event.eventType === 'payment_intent.canceled'
    ) {
      await this.repository.markPaymentFailedOrCancelled({
        gatewayPaymentId: event.gatewayPaymentId,
        status: event.eventType === 'payment_intent.canceled' ? 'cancelled' : 'failed',
      });
    }

    return {
      alreadyProcessed: false,
      gateway,
      event,
      orderId: event.orderId,
    };
  }

  public async captureAuthorizedPayment(
    orderId: string,
    correlationId: string,
  ): Promise<CaptureResult> {
    const payment = await this.repository.getLatestPaymentForOrder(orderId);
    if (!payment || !payment.gatewayPaymentId) {
      throw new DomainError('NOT_FOUND', `No existe pago autorizable para orden ${orderId}`, 404);
    }
    if (payment.status === 'captured') {
      return {
        orderId,
        paymentId: payment.id,
        gatewayPaymentId: payment.gatewayPaymentId,
        capturedCents: payment.capturedCents,
      };
    }
    if (payment.status !== 'authorized') {
      throw new DomainError(
        'INVALID_STATE_TRANSITION',
        `Pago ${payment.id} está en estado ${payment.status}; se requiere authorized para capturar`,
        409,
      );
    }

    const adapter = this.getAdapter(payment.gateway);
    const idempotencyKey = crypto
      .createHash('sha256')
      .update(`capture:${payment.id}:${payment.gatewayPaymentId}`)
      .digest('hex');

    const captured = await adapter.capturePayment({
      gatewayPaymentId: payment.gatewayPaymentId,
      amountToCaptureCents: payment.amountCents,
      idempotencyKey,
      correlationId,
    });

    await this.repository.markPaymentCaptured({
      paymentId: payment.id,
      capturedCents: captured.capturedCents,
    });

    return {
      orderId,
      paymentId: payment.id,
      gatewayPaymentId: captured.gatewayPaymentId,
      capturedCents: captured.capturedCents,
    };
  }

  public async issuePartialFulfillmentRefund(input: {
    fulfillmentOrderId: string;
    reason: RefundReason;
    actorId: string;
    correlationId: string;
  }): Promise<RefundDTO> {
    const fo = await this.repository.getFulfillmentForRefund(input.fulfillmentOrderId);
    if (!fo) {
      throw new DomainError(
        'NOT_FOUND',
        `Sub-orden ${input.fulfillmentOrderId} no encontrada para reembolso`,
        404,
      );
    }

    const payment = await this.repository.getLatestPaymentForOrder(fo.orderId);
    if (!payment || !payment.gatewayPaymentId) {
      throw new DomainError('NOT_FOUND', `Pago no encontrado para orden ${fo.orderId}`, 404);
    }

    const itemsSum = fo.items.reduce(
      (acc, it) => acc + it.unitRetailCents * it.qty,
      0,
    );
    const desiredRefund = itemsSum + fo.shippingCents;
    const remainingRefundable = Math.max(0, payment.capturedCents - payment.refundedCents);
    const refundCents = toMoneyCents(Math.min(desiredRefund, remainingRefundable));

    if (refundCents <= 0) {
      throw new DomainError(
        'CONFLICT',
        `Sin saldo capturado disponible para reembolsar en orden ${fo.orderId}`,
        409,
      );
    }

    const idempotencyKey = crypto
      .createHash('sha256')
      .update(`refund:${fo.id}:${payment.id}:${refundCents}`)
      .digest('hex');

    const adapter = this.getAdapter(payment.gateway);
    const gatewayRes = await adapter.createRefund({
      gatewayPaymentId: payment.gatewayPaymentId,
      amountCents: refundCents,
      currency: payment.currency,
      reason: input.reason,
      idempotencyKey,
      correlationId: input.correlationId,
    });

    const recorded = await this.repository.recordPartialRefund({
      paymentId: payment.id,
      orderId: fo.orderId,
      fulfillmentOrderId: fo.id,
      gatewayRefundId: gatewayRes.gatewayRefundId,
      amountCents: gatewayRes.refundedCents,
      currency: payment.currency,
      reason: input.reason,
      idempotencyKey,
      actorId: input.actorId,
      correlationId: input.correlationId,
    });

    await this.ledger.recordBalancedTransaction({
      referenceType: 'PARTIAL_FULFILLMENT_REFUND',
      referenceId: recorded.refundId,
      currency: payment.currency,
      correlationId: input.correlationId,
      entries: [
        {
          accountCode: 'REFUNDS_PAYABLE',
          direction: 'DEBIT',
          amountCents: gatewayRes.refundedCents,
        },
        {
          accountCode: 'CASH_CLEARING',
          direction: 'CREDIT',
          amountCents: gatewayRes.refundedCents,
        },
      ],
    });

    return {
      id: recorded.refundId,
      orderId: fo.orderId,
      fulfillmentOrderId: fo.id,
      paymentId: payment.id,
      amountCents: gatewayRes.refundedCents,
      currency: payment.currency,
      reason: input.reason,
      gatewayRefundId: gatewayRes.gatewayRefundId,
      createdAt: recorded.createdAtIso,
    };
  }
}
