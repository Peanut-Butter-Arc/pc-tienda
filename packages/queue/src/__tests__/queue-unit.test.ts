import { describe, expect, it } from 'vitest';
import {
  ConflictError,
  DomainError,
  KillSwitchActiveError,
  ValidationError,
} from '@repo/contracts';
import {
  CompositeAlertSink,
  ConsoleStructuredAlertSink,
  InMemoryAlertSink,
  InMemoryDeadLetterStore,
  InMemoryIdempotencyStore,
  InMemoryKillSwitchCache,
  InMemoryKillSwitchStore,
  InMemoryOutboxStore,
  InMemoryQueueAuditWriter,
  JobExecutionInProgressError,
  KillSwitchManager,
  MODULE6_RETRY_DELAYS_MS,
  NonRetryableJobError,
  OutboxPoller,
  WebhookAlertSink,
  calculateStaggeredRetryDelayMs,
  configureDefaultQueueModule,
  createModule6BullMqBackoffStrategy,
  createQueueModule,
  executeWithRetrySchedule,
  registerIdempotentConsumer,
  relayPendingOutboxEvents,
  replayDeadLetterJob,
  type InMemoryQueueBroker,
  type QueueBrokerPort,
} from '../index.js';

describe('Módulo 6 (@repo/queue) — Política de reintentos 1m, 5m, 15m, 1h + jitter', () => {
  it('calcula escalonamiento exacto 1m -> 5m -> 15m -> 1h y jitter acotado', () => {
    expect(MODULE6_RETRY_DELAYS_MS).toEqual([60_000, 300_000, 900_000, 3_600_000]);

    expect(calculateStaggeredRetryDelayMs(1, { jitterRatio: 0 })).toBe(60_000);
    expect(calculateStaggeredRetryDelayMs(2, { jitterRatio: 0 })).toBe(300_000);
    expect(calculateStaggeredRetryDelayMs(3, { jitterRatio: 0 })).toBe(900_000);
    expect(calculateStaggeredRetryDelayMs(4, { jitterRatio: 0 })).toBe(3_600_000);
    expect(calculateStaggeredRetryDelayMs(10, { jitterRatio: 0 })).toBe(3_600_000);

    const strategy = createModule6BullMqBackoffStrategy({
      jitterRatio: 0.15,
      maxJitterMs: 10_000,
      randomFn: () => 0.5,
    });
    expect(strategy(1)).toBe(64_500);
    expect(strategy(2)).toBe(305_000);
  });
});

describe('Módulo 6 (@repo/queue) — Outbox Publisher, Relay y Poller', () => {
  it('publica todos los tópicos unificados, releva lotes y maneja reintentos/DLQ ante fallo de broker', async () => {
    const alertSink = new InMemoryAlertSink();
    const outboxStore = new InMemoryOutboxStore();
    const idempotencyStore = new InMemoryIdempotencyStore();
    const auditWriter = new InMemoryQueueAuditWriter();
    const deadLetterStore = new InMemoryDeadLetterStore(auditWriter);

    let failEnqueue = false;
    const enqueued: unknown[] = [];
    const flakyBroker: QueueBrokerPort = {
      async enqueue(topic, envelope) {
        if (failEnqueue) {
          throw new Error('Redis cluster connection timeout');
        }
        enqueued.push({ topic, envelope });
      },
    };

    const mod = createQueueModule({
      outboxStore,
      queueBroker: flakyBroker,
      idempotencyStore,
      deadLetterStore,
      auditWriter,
      extraAlertSinks: [alertSink],
      retryPolicy: { maxAttempts: 2, jitterRatio: 0, delaysMs: [1000, 5000] },
    });

    configureDefaultQueueModule(mod);

    // Publicar usando interfaz OutboxPublisherPort (compatible con @pc-tienda/dropshipping)
    await mod.outboxPublisher.publishEvent({
      topic: 'SUPPLIER_CIRCUIT_OPENED',
      correlationId: 'corr-cb-1',
      payload: {
        supplierId: 'ct_online',
        reason: '503 en sandbox',
        errorRateBps: 2500,
      },
    });

    const okEvent = await mod.outboxPublisher.publish({
      topic: 'ORDER_PAID_DISPATCH',
      orderId: 'ord-100',
      correlationId: 'corr-ord-100',
    });

    const dispatched = await relayPendingOutboxEvents(10);
    expect(dispatched).toBe(2);
    expect(enqueued).toHaveLength(2);
    expect((await outboxStore.getById(okEvent.id))?.status).toBe('DISPATCHED');

    // Simular fallo de broker en relay hasta mover a DLQ
    failEnqueue = true;
    let fakeClock = Date.now();

    const timedOutbox = new InMemoryOutboxStore(() => fakeClock);
    const timedMod = createQueueModule({
      outboxStore: timedOutbox,
      queueBroker: flakyBroker,
      idempotencyStore,
      deadLetterStore,
      auditWriter,
      extraAlertSinks: [alertSink],
      retryPolicy: { maxAttempts: 2, jitterRatio: 0, delaysMs: [60_000] },
      now: () => new Date(fakeClock),
    });

    const failingRecord = await timedMod.outboxPublisher.publish({
      topic: 'INVOICE_REQUESTED',
      orderId: 'ord-inv-fail',
      correlationId: 'corr-inv-fail',
    });

    expect(await timedMod.relayPendingOutboxEvents(5)).toBe(0);
    expect((await timedOutbox.getById(failingRecord.id))?.status).toBe('PENDING');

    // Avanzar reloj 61 segundos para permitir segundo intento -> agota maxAttempts=2 -> FAILED + DLQ + Alerta
    fakeClock += 61_000;
    expect(await timedMod.relayPendingOutboxEvents(5)).toBe(0);
    expect((await timedOutbox.getById(failingRecord.id))?.status).toBe('FAILED');
    const dlqItems = await deadLetterStore.list({ status: 'PENDING_REPLAY' });
    expect(dlqItems).toHaveLength(1);
    expect(dlqItems[0]?.topic).toBe('INVOICE_REQUESTED');
    expect(alertSink.alerts.some((a) => a.severity === 'CRITICAL')).toBe(true);
  });

  it('OutboxPoller evita ejecuciones solapadas mientras un tick está en vuelo', async () => {
    const outboxStore = new InMemoryOutboxStore();
    let releaseFirst!: () => void;
    let markEntered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      markEntered = resolve;
    });

    const blockingBroker: QueueBrokerPort = {
      async enqueue() {
        markEntered();
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      },
    };
    const mod = createQueueModule({ outboxStore, queueBroker: blockingBroker });
    await mod.outboxPublisher.publish({
      topic: 'INVOICE_REQUESTED',
      orderId: 'ord-poll-1',
      correlationId: 'corr-poll-1',
    });

    const poller = new OutboxPoller({
      relayService: mod.outboxRelay,
      batchSize: 10,
      pollIntervalMs: 500,
    });

    const firstTick = poller.tick();
    await enteredPromise;
    const overlappingTick = await poller.tick();
    expect(overlappingTick).toBe(0);

    releaseFirst();
    expect(await firstTick).toBe(1);
    await poller.stop();
  });
});

describe('Módulo 6 (@repo/queue) — Consumidor Idempotente, DLQ, Alertas y Replay', () => {
  it('garantiza ejecución única ante duplicados y contención concurrente (R-OPS-01)', async () => {
    const mod = createQueueModule();
    configureDefaultQueueModule(mod);

    let executions = 0;
    let releaseSlow!: () => void;
    const handler = registerIdempotentConsumer('ORDER_PAID_DISPATCH', async () => {
      executions += 1;
      if (executions === 1) {
        await new Promise<void>((resolve) => {
          releaseSlow = resolve;
        });
      }
    });

    const envelope = {
      jobId: 'job-dup-1',
      topic: 'ORDER_PAID_DISPATCH' as const,
      payload: { orderId: 'ord-dup-1' },
      correlationId: 'corr-dup-1',
      idempotencyKey: 'outbox:evt-dup-1',
      outboxEventId: null,
      replayedFromDlqId: null,
      enqueuedAtIso: new Date().toISOString(),
    };

    const p1 = handler.process(envelope);
    await new Promise((r) => setTimeout(r, 10));

    // Mientras p1 está IN_PROGRESS, otro worker recibe el mismo mensaje -> JobExecutionInProgressError
    await expect(handler.process(envelope)).rejects.toBeInstanceOf(JobExecutionInProgressError);

    releaseSlow();
    expect(await p1).toEqual({ status: 'PROCESSED', idempotencyKey: 'outbox:evt-dup-1' });

    // Entrega duplicada posterior -> ignorada idempotentemente
    expect(await handler.process(envelope)).toEqual({
      status: 'SKIPPED_DUPLICATE',
      idempotencyKey: 'outbox:evt-dup-1',
    });
    expect(executions).toBe(1);
  });

  it('reintenta 1m/5m/15m/1h y tras agotar 5 intentos mueve a DLQ, dispara alerta y soporta replay seguro una sola vez', async () => {
    const alertSink = new InMemoryAlertSink();
    const bullMqDlqAdded: unknown[] = [];
    const mod = createQueueModule({
      extraAlertSinks: [alertSink],
      bullMqDlq: {
        async add(name, data) {
          bullMqDlqAdded.push({ name, data });
        },
      },
      retryPolicy: { jitterRatio: 0, maxAttempts: 5 },
    });
    configureDefaultQueueModule(mod);

    let shouldFail = true;
    let calls = 0;

    const consumer = mod.registerIdempotentConsumer('SUBORDER_FAILED_REFUND', async () => {
      calls += 1;
      if (shouldFail) {
        throw new Error('Pasarela Stripe 503');
      }
    });

    const recordedDelays: number[] = [];
    const envelope = {
      jobId: 'job-retry-1',
      topic: 'SUBORDER_FAILED_REFUND' as const,
      payload: { fulfillmentOrderId: 'fo-123', reason: 'OUT_OF_STOCK' },
      correlationId: 'corr-retry-1',
      idempotencyKey: 'idem-retry-1',
      outboxEventId: null,
      replayedFromDlqId: null,
      enqueuedAtIso: new Date().toISOString(),
    };

    const outcome = await executeWithRetrySchedule(consumer, envelope, {
      retryPolicy: { jitterRatio: 0, maxAttempts: 5 },
      sleepFn: async (ms) => {
        recordedDelays.push(ms);
      },
    });

    expect(calls).toBe(5);
    expect(recordedDelays).toEqual([60_000, 300_000, 900_000, 3_600_000]);
    expect(outcome.status).toBe('MOVED_TO_DLQ');
    if (outcome.status !== 'MOVED_TO_DLQ') throw new Error('expected dlq');

    expect(alertSink.alerts).toHaveLength(1);
    expect(alertSink.alerts[0]?.severity).toBe('CRITICAL');
    expect(bullMqDlqAdded).toHaveLength(1);

    // Problema resuelto -> admin hace replayDeadLetterJob
    shouldFail = false;
    await replayDeadLetterJob(outcome.dlqId, 'usr_admin_ops');

    // Doble replay debe rechazarse con ConflictError (409)
    await expect(replayDeadLetterJob(outcome.dlqId, 'usr_admin_ops')).rejects.toBeInstanceOf(
      ConflictError,
    );

    // Drenar la cola InMemory ejecuta el job re-encolado con éxito
    const broker = mod.queueBroker as InMemoryQueueBroker;
    expect(await broker.drainAll()).toBe(1);
    expect(calls).toBe(6);
  });

  it('envía directo a DLQ ante NonRetryableJobError sin gastar reintentos', async () => {
    const alertSink = new InMemoryAlertSink();
    const mod = createQueueModule({ extraAlertSinks: [alertSink] });
    let attempts = 0;
    const consumer = mod.registerIdempotentConsumer('INVOICE_REQUESTED', async () => {
      attempts += 1;
      throw new NonRetryableJobError('RFC receptor inválido');
    });

    const outcome = await executeWithRetrySchedule(consumer, {
      jobId: 'job-nr-1',
      topic: 'INVOICE_REQUESTED',
      payload: { orderId: 'ord-nr-1' },
      correlationId: 'corr-nr-1',
      idempotencyKey: 'idem-nr-1',
      outboxEventId: null,
      replayedFromDlqId: null,
      enqueuedAtIso: new Date().toISOString(),
    });

    expect(attempts).toBe(1);
    expect(outcome.status).toBe('MOVED_TO_DLQ');
  });

  it('WebhookAlertSink formatea Slack/Discord, enmascara secretos/PII y bloquea SSRF (R-SEC-07)', async () => {
    const sentBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      sentBodies.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response('ok', { status: 200 });
    };

    const slackSink = new WebhookAlertSink({
      webhookUrl: 'https://hooks.slack.com/services/T00/B00/XXX',
      fetcher: mockFetch,
      dnsResolver: async () => [{ address: '54.230.1.10' }],
    });

    const discordSink = new WebhookAlertSink({
      webhookUrl: 'https://discord.com/api/webhooks/12345/abcdef',
      fetcher: mockFetch,
      dnsResolver: async () => [{ address: '162.159.135.232' }],
    });

    const failingSink = {
      async sendAlert() {
        throw new Error('Downstream error');
      },
    };

    const composite = new CompositeAlertSink([
      new ConsoleStructuredAlertSink(),
      failingSink,
      slackSink,
      discordSink,
    ]);

    await composite.sendAlert({
      severity: 'CRITICAL',
      title: 'Fallo CT',
      message: 'Orden rechazada',
      topic: 'ORDER_PAID_DISPATCH',
      correlationId: 'corr-alert-1',
      attempts: 5,
      errorMessage: 'Error para cliente@secreto.mx con Bearer sk_live_123456789',
      occurredAtIso: '2026-12-01T12:00:00.000Z',
    });

    expect(sentBodies).toHaveLength(2);
    expect(String(sentBodies[0]?.body.text)).toContain('[redacted-email]');
    expect(String(sentBodies[0]?.body.text)).toContain('[redacted-secret]');
    expect(Array.isArray(sentBodies[1]?.body.embeds)).toBe(true);

    const ssrfMetadata = new WebhookAlertSink({
      webhookUrl: 'http://169.254.169.254/latest/meta-data',
      allowHttpInTests: true,
    });
    await expect(
      ssrfMetadata.sendAlert({
        severity: 'CRITICAL',
        title: 'SSRF',
        message: 'probe',
        topic: 'ORDER_PAID_DISPATCH',
        correlationId: 'corr-ssrf',
        attempts: 1,
        errorMessage: 'x',
        occurredAtIso: '2026-12-01T12:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(DomainError);

    const ssrfDnsLocal = new WebhookAlertSink({
      webhookUrl: 'https://evil.example.com/hook',
      dnsResolver: async () => [{ address: '127.0.0.1' }],
    });
    await expect(
      ssrfDnsLocal.sendAlert({
        severity: 'CRITICAL',
        title: 'SSRF DNS',
        message: 'probe',
        topic: 'ORDER_PAID_DISPATCH',
        correlationId: 'corr-ssrf-2',
        attempts: 1,
        errorMessage: 'x',
        occurredAtIso: '2026-12-01T12:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(DomainError);
  });
});

describe('Módulo 6 (@repo/queue) — KillSwitch Operativo (< 5s TTL, R-OPS-03)', () => {
  it('rechaza TTL > 5000ms, cachea dentro de 5s, invalida al mutar y audita cambios', async () => {
    let now = 1_000_000;
    const store = new InMemoryKillSwitchStore(() => now);
    const cache = new InMemoryKillSwitchCache(() => now);
    const audit = new InMemoryQueueAuditWriter();

    expect(
      () =>
        new KillSwitchManager({
          store,
          cacheTtlMs: 5001,
        }),
    ).toThrow(ValidationError);

    const ks = new KillSwitchManager({
      store,
      cache,
      audit,
      cacheTtlMs: 5000,
      nowMs: () => now,
    });

    expect(await ks.isDropshippingEnabled()).toBe(true);
    expect(await ks.isSupplierEnabled('ct_online')).toBe(true);
    expect(await ks.isCategoryEnabled('GPU')).toBe(true);

    // Mutar flag global apaga dropshipping y también bloquea proveedores
    await ks.setDropshippingEnabled(false, 'usr_admin_1', 'corr-ks-1', 'Ventana CT');
    expect(await ks.isDropshippingEnabled()).toBe(false);
    expect(await ks.isSupplierEnabled('ct_online')).toBe(false);
    await expect(ks.assertDropshippingAllowed('corr-ks-1')).rejects.toBeInstanceOf(
      KillSwitchActiveError,
    );

    // Simular cambio directo en DB externa -> caché de <= 5s expira a los 5001ms
    await ks.setDropshippingEnabled(true, 'usr_admin_1', 'corr-ks-2');
    await store.upsertFlag('category.GPU.enabled', { enabled: false }, 'usr_admin_ext');
    expect(await ks.isCategoryEnabled('GPU')).toBe(true); // Aún en cache (< 5s)
    now += 5001;
    expect(await ks.isCategoryEnabled('GPU')).toBe(false); // Expiró TTL <= 5s y leyó nuevo valor

    const snapshot = await ks.getSnapshot();
    expect(snapshot.dropshippingEnabled).toBe(true);
    expect(snapshot.disabledCategories).toEqual(['GPU']);
    expect(audit.entries.some((e) => e.action === 'KILL_SWITCH_UPDATED')).toBe(true);
  });
});
