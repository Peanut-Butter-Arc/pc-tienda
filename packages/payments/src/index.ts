import type { DbQueryExecutor } from '@repo/db';
import { InMemoryPaymentRepository } from './adapters/in-memory-payment.repository.js';
import {
  MercadoPagoPaymentAdapter,
  type MercadoPagoAdapterConfig,
} from './adapters/mercadopago.adapter.js';
import { PostgresPaymentRepository } from './adapters/postgres-payment.repository.js';
import { SandboxPaymentAdapter } from './adapters/sandbox-gateway.adapter.js';
import { StripePaymentAdapter, type StripeAdapterConfig } from './adapters/stripe.adapter.js';
import { DoubleEntryLedgerService } from './ledger/double-entry-ledger.service.js';
import {
  PaymentOrchestratorService,
  type CaptureResult,
  type CreatePaymentIntentForOrderInput,
  type ExtendedPaymentClientInitDTO,
  type WebhookProcessResult,
} from './orchestrator/payment-orchestrator.service.js';
import type {
  PaymentGatewayAdapter,
  PaymentRepositoryPort,
} from './ports/payment-gateway.interface.js';

export * from './ports/payment-gateway.interface.js';
export * from './ledger/double-entry-ledger.service.js';
export * from './adapters/stripe.adapter.js';
export * from './adapters/mercadopago.adapter.js';
export * from './adapters/sandbox-gateway.adapter.js';
export * from './adapters/postgres-payment.repository.js';
export * from './adapters/in-memory-payment.repository.js';
export * from './orchestrator/payment-orchestrator.service.js';

export interface CreatePaymentsModuleOptions {
  db?: DbQueryExecutor | undefined;
  repository?: PaymentRepositoryPort | undefined;
  stripe?: StripeAdapterConfig | undefined;
  mercadopago?: MercadoPagoAdapterConfig | undefined;
  sandboxMode?: boolean | undefined;
  sandboxWebhookSecret?: string | undefined;
  extraAdapters?: PaymentGatewayAdapter[] | undefined;
}

export interface PaymentsModule {
  readonly mode: 'postgres' | 'in-memory';
  readonly repository: PaymentRepositoryPort;
  readonly ledger: DoubleEntryLedgerService;
  readonly orchestrator: PaymentOrchestratorService;
  readonly configuredGateways: Array<'stripe' | 'mercadopago'>;
  createPaymentIntentForOrder(
    input: CreatePaymentIntentForOrderInput,
  ): Promise<ExtendedPaymentClientInitDTO>;
  handleRawGatewayWebhook(
    gateway: 'stripe' | 'mercadopago',
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<WebhookProcessResult>;
  captureAuthorizedPayment(orderId: string, correlationId: string): Promise<CaptureResult>;
}

/**
 * Ensambla el Módulo 4 (@repo/payments) con adaptadores reales Stripe + MercadoPago
 * o fallback Sandbox determinista en pruebas/local sin llaves.
 */
export function createPaymentsModule(
  options: CreatePaymentsModuleOptions = {},
): PaymentsModule {
  const repository: PaymentRepositoryPort =
    options.repository ??
    (options.db ? new PostgresPaymentRepository(options.db) : new InMemoryPaymentRepository());

  const ledger = new DoubleEntryLedgerService(options.db);
  const adapters: PaymentGatewayAdapter[] = [...(options.extraAdapters ?? [])];
  const hasGateway = (gw: 'stripe' | 'mercadopago') =>
    adapters.some((a) => a.gateway === gw);

  if (options.stripe?.secretKey && !hasGateway('stripe')) {
    adapters.push(new StripePaymentAdapter(options.stripe));
  }
  if (options.mercadopago?.accessToken && !hasGateway('mercadopago')) {
    adapters.push(new MercadoPagoPaymentAdapter(options.mercadopago));
  }

  const allowSandboxFallback = options.sandboxMode !== false;
  if (allowSandboxFallback) {
    if (!hasGateway('stripe')) {
      adapters.push(new SandboxPaymentAdapter('stripe', options.sandboxWebhookSecret));
    }
    if (!hasGateway('mercadopago')) {
      adapters.push(new SandboxPaymentAdapter('mercadopago', options.sandboxWebhookSecret));
    }
  }

  const orchestrator = new PaymentOrchestratorService(adapters, repository, ledger);

  return {
    mode: options.db ? 'postgres' : 'in-memory',
    repository,
    ledger,
    orchestrator,
    configuredGateways: adapters.map((a) => a.gateway),
    createPaymentIntentForOrder: (input) => orchestrator.createPaymentIntentForOrder(input),
    handleRawGatewayWebhook: (gateway, rawBody, headers) =>
      orchestrator.handleRawGatewayWebhook(gateway, rawBody, headers),
    captureAuthorizedPayment: (orderId, correlationId) =>
      orchestrator.captureAuthorizedPayment(orderId, correlationId),
  };
}
