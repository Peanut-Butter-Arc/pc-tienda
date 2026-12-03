import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { MoneyCents } from '@repo/contracts';
import type { PaymentsModule } from '@repo/payments';
import { loadWorkersConfig } from './config.js';
import { PaymentsModuleRefundBridge } from './payment-refund.adapter.js';

const cents = (n: number): MoneyCents => n as MoneyCents;

describe('Workers production config & PaymentsModuleRefundBridge', () => {
  it('carga configuración live con DATABASE_URL, Stripe, MercadoPago y Carrier sin errores', () => {
    const cfg = loadWorkersConfig({
      SANDBOX_MODE: 'false',
      DATABASE_URL: 'postgresql://postgres:secret@db.example.supabase.co:5432/postgres',
      REDIS_URL: 'rediss://default:token@upstash.io:6379',
      STRIPE_SECRET_KEY: 'sk_live_or_test_123456',
      CARRIER_PROVIDER: 'envia',
      CARRIER_API_URL: 'https://api.envia.com',
      CARRIER_API_KEY: 'envia_key_123',
    });

    expect(cfg.SANDBOX_MODE).toBe(false);
    expect(cfg.DATABASE_URL).toContain('supabase.co');
    expect(cfg.CARRIER_PROVIDER).toBe('envia');
  });

  it('PaymentsModuleRefundBridge captura pago autorizado y delega reembolso parcial idempotente', async () => {
    const orderId = randomUUID();
    const foId = randomUUID();
    const captureAuthorizedPayment = vi.fn(async () => ({
      orderId,
      paymentId: randomUUID(),
      gatewayPaymentId: 'pi_123',
      capturedCents: cents(50000),
    }));
    const issuePartialFulfillmentRefund = vi.fn(async () => ({
      id: randomUUID(),
      orderId,
      fulfillmentOrderId: foId,
      paymentId: randomUUID(),
      amountCents: cents(25000),
      currency: 'MXN' as const,
      reason: 'SUPPLIER_OUT_OF_STOCK' as const,
      gatewayRefundId: 're_123',
      createdAt: new Date().toISOString(),
    }));

    const fakePayments = {
      repository: {
        getLatestPaymentForOrder: vi.fn(async () => ({
          id: randomUUID(),
          orderId,
          gateway: 'stripe' as const,
          gatewayPaymentId: 'pi_123',
          paymentMethodKind: 'card' as const,
          captureMode: 'deferred_manual' as const,
          status: 'authorized' as const,
          amountCents: cents(50000),
          capturedCents: cents(0),
          refundedCents: cents(0),
          currency: 'MXN' as const,
          attemptNumber: 1,
        })),
      },
      captureAuthorizedPayment,
      orchestrator: {
        issuePartialFulfillmentRefund,
      },
    } as unknown as PaymentsModule;

    const bridge = new PaymentsModuleRefundBridge(fakePayments);

    await bridge.captureAuthorizedOrderIfNeeded(orderId, randomUUID());
    expect(captureAuthorizedPayment).toHaveBeenCalledTimes(1);

    const refund = await bridge.issuePartialFulfillmentRefund({
      fulfillmentOrderId: foId,
      reason: 'SUPPLIER_OUT_OF_STOCK',
      actorId: 'system:worker',
      correlationId: randomUUID(),
    });
    expect(issuePartialFulfillmentRefund).toHaveBeenCalledTimes(1);
    expect(refund.refundedCents).toBe(25000);
  });
});
