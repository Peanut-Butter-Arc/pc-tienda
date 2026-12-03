import crypto from 'node:crypto';
import {
  type MoneyCents,
  type PaymentCaptureMode,
  type PaymentGateway,
  type PaymentMethodKind,
  type PaymentStatus,
  type RefundReason,
  type StorefrontCurrency,
} from '@repo/contracts';
import { toMoneyCents } from '@repo/domain';
import type {
  PaymentRepositoryPort,
  PersistedFulfillmentForRefund,
  PersistedOrderForPayment,
  PersistedPaymentRecord,
} from '../ports/payment-gateway.interface.js';

export class InMemoryPaymentRepository implements PaymentRepositoryPort {
  public readonly orders = new Map<string, PersistedOrderForPayment>();
  public readonly payments = new Map<string, PersistedPaymentRecord>();
  public readonly fulfillments = new Map<string, PersistedFulfillmentForRefund>();
  public readonly processedWebhooks = new Set<string>();
  public readonly refunds: Array<{
    id: string;
    paymentId: string;
    fulfillmentOrderId: string;
    amountCents: MoneyCents;
    reason: RefundReason;
    gatewayRefundId: string;
  }> = [];

  public async getOrderForPayment(orderId: string): Promise<PersistedOrderForPayment | null> {
    return this.orders.get(orderId) ?? null;
  }

  public async getLatestPaymentForOrder(orderId: string): Promise<PersistedPaymentRecord | null> {
    const all = Array.from(this.payments.values()).filter((p) => p.orderId === orderId);
    return all[all.length - 1] ?? null;
  }

  public async countPaymentsForOrder(orderId: string): Promise<number> {
    return Array.from(this.payments.values()).filter((p) => p.orderId === orderId).length;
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
    for (const existing of this.payments.values()) {
      if (existing.idempotencyKey === input.idempotencyKey) return existing;
    }
    const rec: PersistedPaymentRecord = {
      id: `pay_${crypto.randomUUID().slice(0, 8)}`,
      orderId: input.orderId,
      gateway: input.gateway,
      gatewayPaymentId: input.gatewayPaymentId,
      paymentMethodKind: input.paymentMethodKind,
      captureMode: input.captureMode,
      status: input.status,
      amountCents: input.amountCents,
      capturedCents: toMoneyCents(0),
      refundedCents: toMoneyCents(0),
      currency: input.currency,
      attemptNumber: input.attemptNumber,
      idempotencyKey: input.idempotencyKey,
    };
    this.payments.set(rec.id, rec);
    return rec;
  }

  public async markPaymentAuthorized(input: { gatewayPaymentId: string }): Promise<void> {
    for (const p of this.payments.values()) {
      if (p.gatewayPaymentId === input.gatewayPaymentId) {
        p.status = 'authorized';
      }
    }
  }

  public async markPaymentCaptured(input: {
    paymentId: string;
    capturedCents: MoneyCents;
  }): Promise<void> {
    const p = this.payments.get(input.paymentId);
    if (p) {
      p.status = 'captured';
      p.capturedCents = input.capturedCents;
    }
  }

  public async markPaymentFailedOrCancelled(): Promise<void> {}

  public async commitPaymentWebhook(input: {
    provider: PaymentGateway;
    providerEventId: string;
    orderId: string;
    amountCents: MoneyCents;
  }) {
    const key = `${input.provider}:${input.providerEventId}`;
    if (this.processedWebhooks.has(key)) {
      return { alreadyProcessed: true, orderId: input.orderId };
    }
    this.processedWebhooks.add(key);
    const p = await this.getLatestPaymentForOrder(input.orderId);
    if (p) {
      p.status = 'captured';
      p.capturedCents = input.amountCents;
    }
    const o = this.orders.get(input.orderId);
    if (o) {
      o.status = o.fraudRiskLevel === 'HIGH' ? 'MANUAL_FRAUD_REVIEW' : 'FULFILLMENT_IN_PROGRESS';
    }
    return {
      alreadyProcessed: false,
      orderId: input.orderId,
      ledgerTransactionId: `ltx_${crypto.randomUUID().slice(0, 8)}`,
      outboxEventId: `obx_${crypto.randomUUID().slice(0, 8)}`,
      nextOrderStatus: o?.status ?? 'FULFILLMENT_IN_PROGRESS',
    };
  }

  public async getFulfillmentForRefund(
    fulfillmentOrderId: string,
  ): Promise<PersistedFulfillmentForRefund | null> {
    return this.fulfillments.get(fulfillmentOrderId) ?? null;
  }

  public async recordPartialRefund(input: {
    paymentId: string;
    orderId: string;
    fulfillmentOrderId: string;
    gatewayRefundId: string;
    amountCents: MoneyCents;
    reason: RefundReason;
  }): Promise<{ refundId: string; createdAtIso: string }> {
    const id = `ref_${crypto.randomUUID().slice(0, 8)}`;
    this.refunds.push({
      id,
      paymentId: input.paymentId,
      fulfillmentOrderId: input.fulfillmentOrderId,
      amountCents: input.amountCents,
      reason: input.reason,
      gatewayRefundId: input.gatewayRefundId,
    });
    const pay = this.payments.get(input.paymentId);
    if (pay) {
      pay.refundedCents = toMoneyCents(pay.refundedCents + input.amountCents);
      pay.status = pay.refundedCents >= pay.capturedCents ? 'refunded' : 'partially_refunded';
    }
    return { refundId: id, createdAtIso: new Date().toISOString() };
  }
}
