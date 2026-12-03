import { describe, expect, it, vi } from 'vitest';
import {
  AlertDispatcherService,
  CriticalEmailAlertChannel,
  InMemoryAlertChannel,
  InMemoryLogTransport,
  InMemoryObservabilityAlertStore,
  InMemoryObservabilityAuditPort,
  InMemoryReconciliationRepository,
  InMemorySpanExporter,
  InMemorySupplierHealthRepository,
  OTelMetricsRegistry,
  OTelTracer,
  SafeWebhookAlertChannel,
  assertSafeIntegerCents,
  configureDefaultObservabilityModule,
  createObservabilityModule,
  createScopedLogger,
  evaluateSupplierHealthAlerts,
  formatTraceparent,
  parseTraceparent,
  reconcileDailyFinancials,
  runWithCorrelationContext,
  type EmailAlertTransport,
} from '../index.js';

const toCents = (n: number) => assertSafeIntegerCents(n, 'test');

describe('Módulo 8 (@repo/observability) — Logger, PII Masking, Secret Prohibition & OTel', () => {
  it('createScopedLogger enmascara PII (correos parciales, teléfonos, direcciones) y prohíbe loguear secretos/tokens', () => {
    const transport = new InMemoryLogTransport();
    const logger = createScopedLogger(
      {
        correlationId: 'corr-m8-logger-001',
        module: 'checkout.prepare',
        actorId: 'carlos.mendoza@gmail.com',
      },
      {
        transport,
        serviceName: 'web-bff',
        now: () => new Date('2026-12-01T14:00:00.000Z'),
      },
    );

    logger.info(
      'Pago iniciado para juan.perez@pctienda.mx tel: +52 55 1234 5678 con Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig123456',
      {
        email: 'ana.lopez@hotmail.com',
        phone: '5512345678',
        shippingAddress: { street: 'Av. Reforma 222', postalCode: '06600' },
        stripeSecretKey: 'sk_live_superSecretKeyValue999',
        xAuthHeader: 'x-auth: my-ct-secret-token',
        otpToken: '482910',
        cardNumber: '4111-1111-1111-1234',
        orderId: 'ord-123',
        idempotencyKey: 'idem-order-123-1',
        amountCents: 1899900,
      },
    );

    expect(transport.entries).toHaveLength(1);
    const entry = transport.entries[0];
    if (!entry) throw new Error('expected log entry');
    expect(entry.correlationId).toBe('corr-m8-logger-001');
    expect(entry.actorId).toBe('ca***@gmail.com');
    expect(entry.message).toContain('ju***@pctienda.mx');
    expect(entry.message).not.toContain('juan.perez@pctienda.mx');
    expect(entry.message).not.toContain('55 1234 5678');
    expect(entry.message).toContain('******5678');
    expect(entry.message).not.toContain('eyJhbGci');
    expect(entry.message).toContain('[REDACTED_SECRET]');

    expect(entry.meta?.['email']).toBe('an***@hotmail.com');
    expect(entry.meta?.['phone']).toBe('******5678');
    expect(entry.meta?.['shippingAddress']).toBe('[REDACTED_PII]');
    expect(entry.meta?.['stripeSecretKey']).toBe('[REDACTED_SECRET]');
    expect(entry.meta?.['xAuthHeader']).toBe('[REDACTED_SECRET]');
    expect(entry.meta?.['otpToken']).toBe('[REDACTED_SECRET]');
    expect(entry.meta?.['cardNumber']).toBe('[REDACTED_SECRET]');

    // Campos seguros de trazabilidad y centavos se preservan intactos
    expect(entry.meta?.['orderId']).toBe('ord-123');
    expect(entry.meta?.['idempotencyKey']).toBe('idem-order-123-1');
    expect(entry.meta?.['amountCents']).toBe(1899900);

    // Modo estricto onSecretDetected: 'throw' prohíbe explícitamente intentar loguear secretos
    const strictLogger = createScopedLogger(
      { correlationId: 'corr-strict-1', module: 'security' },
      { transport, onSecretDetected: 'throw' },
    );
    expect(() =>
      strictLogger.error('Fallo con llave', { apiKey: 'sk_live_secret_123456' }),
    ).toThrow(/Prohibido loguear tokens o secretos/i);
  });

  it('propaga correlationId + traceId/spanId vía OpenTelemetry AsyncLocalStorage y calcula métricas p95', async () => {
    const transport = new InMemoryLogTransport();
    const exporter = new InMemorySpanExporter();
    const tracer = new OTelTracer({ serviceName: 'workers', exporter });
    const metrics = new OTelMetricsRegistry();

    const traceId = '0af7651916cd43dd8448eb211c80319c';
    const parentSpanId = 'b7ad6b7169203331';
    const parsedHeader = parseTraceparent(formatTraceparent(traceId, parentSpanId, true));
    expect(parsedHeader).toEqual({ traceId, spanId: parentSpanId, sampled: true });

    await runWithCorrelationContext(
      {
        correlationId: 'corr-otel-99',
        traceId: parsedHeader?.traceId,
        spanId: parsedHeader?.spanId,
        actorId: 'usr_ops_1',
      },
      async () => {
        await tracer.withSpan('dropship.dispatch', async (span) => {
          span.setAttribute('supplier.code', 'CT_INTERNACIONAL');
          const scoped = createScopedLogger(
            { correlationId: 'corr-otel-99', module: 'dropship.dispatcher' },
            { transport },
          );
          scoped.info('Despacho iniciado');
        });
      },
    );

    expect(exporter.spans).toHaveLength(1);
    const span = exporter.spans[0];
    if (!span) throw new Error('expected span');
    expect(span.traceId).toBe(traceId);
    expect(span.parentSpanId).toBe(parentSpanId);
    expect(span.status.code).toBe('OK');
    expect(span.correlationId).toBe('corr-otel-99');

    expect(transport.entries[0]?.traceId).toBe(traceId);
    expect(transport.entries[0]?.spanId).toBe(span.spanId);

    for (const ms of [120, 180, 240, 310, 950]) {
      metrics.recordHistogram('supplier_api_latency_ms', ms, { supplier: 'CT' });
    }
    const snap = metrics.getSnapshot().find((s) => s.name === 'supplier_api_latency_ms');
    expect(snap?.count).toBe(5);
    expect(snap?.p50).toBe(240);
    expect(snap?.p95).toBe(950);
    expect(metrics.formatPrometheusText()).toContain('supplier_api_latency_ms_p95{supplier="CT"} 950');
  });
});

describe('Módulo 8 — Alertas Multi-Canal (Slack/Discord/Email) y Anti-SSRF (R-SEC-07)', () => {
  it('bloquea URLs SSRF privadas/metadata y despacha en paralelo tolerando fallos parciales', async () => {
    const ssrfWebhook = new SafeWebhookAlertChannel({
      webhookUrl: 'http://169.254.169.254/latest/meta-data',
      allowHttpInTests: true,
    });
    await expect(
      ssrfWebhook.send({
        severity: 'CRITICAL',
        category: 'SECURITY',
        title: 'Test SSRF',
        message: 'No debe salir',
        correlationId: 'corr-ssrf-1',
      }),
    ).rejects.toThrow(/IP privada o reservada|SSRF/i);

    const slackPayloads: unknown[] = [];
    const discordPayloads: unknown[] = [];
    const emailCalls: unknown[] = [];

    const slackChannel = new SafeWebhookAlertChannel({
      webhookUrl: 'https://hooks.slack.com/services/T000/B000/XXXX',
      dnsLookup: async () => [{ address: '54.192.10.20', family: 4 }],
      fetcher: (async (_url: string | URL | Request, init?: RequestInit) => {
        slackPayloads.push(JSON.parse(String(init?.body)));
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    });

    const failingDiscord = new SafeWebhookAlertChannel({
      webhookUrl: 'https://discord.com/api/webhooks/12345/abcdef',
      dnsLookup: async () => [{ address: '162.159.135.232', family: 4 }],
      fetcher: (async () => new Response('rate limited', { status: 429 })) as typeof fetch,
    });

    const workingDiscord = new SafeWebhookAlertChannel({
      webhookUrl: 'https://discord.com/api/webhooks/99999/ok',
      dnsLookup: async () => [{ address: '162.159.135.232', family: 4 }],
      fetcher: (async (_url: string | URL | Request, init?: RequestInit) => {
        discordPayloads.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 204 });
      }) as typeof fetch,
    });

    const emailTransport: EmailAlertTransport = {
      async sendCriticalEmail(input) {
        emailCalls.push(input);
      },
    };
    const emailChannel = new CriticalEmailAlertChannel(emailTransport, {
      recipients: ['finanzas@pctienda.mx', 'cto@pctienda.mx'],
    });

    const alertStore = new InMemoryObservabilityAlertStore();
    const auditPort = new InMemoryObservabilityAuditPort();
    const dispatcher = new AlertDispatcherService({
      channels: [slackChannel, failingDiscord, workingDiscord, emailChannel],
      alertStore,
      auditPort,
    });

    const rec = await dispatcher.dispatch({
      severity: 'CRITICAL',
      category: 'RECONCILIATION_DISCREPANCY',
      title: 'Diferencia P1 detectada para cliente@dominio.mx',
      message: 'Webhook con token sk_live_secret_99999 falló',
      correlationId: 'corr-alert-dispatch-1',
    });

    expect(slackPayloads).toHaveLength(1);
    expect(discordPayloads).toHaveLength(1);
    expect(emailCalls).toHaveLength(1);
    expect(rec.channelsNotified).toEqual(['slack', 'discord', 'email']);
    expect(rec.deliveryResults.some((d) => d.channel === 'discord' && !d.delivered)).toBe(true);
    expect(rec.title).toContain('cl***@dominio.mx');
    expect(rec.message).not.toContain('sk_live_secret_99999');
    expect(alertStore.alerts).toHaveLength(1);
    expect(auditPort.entries).toHaveLength(1);
  });
});

describe('Módulo 8 — Conciliación Financiera Diaria Triple Match (R-PAY-07)', () => {
  it('cuadra a 0 centavos cuando órdenes, liquidaciones Stripe/MP, facturas proveedor y ledger coinciden', async () => {
    const repo = new InMemoryReconciliationRepository();
    const alertChannel = new InMemoryAlertChannel();
    const mod = createObservabilityModule({
      reconciliationRepo: repo,
      extraAlertChannels: [alertChannel],
    });
    configureDefaultObservabilityModule(mod);

    repo.seedPaidOrder({
      orderId: 'ord-1',
      orderNumber: 'ORD-2026-0001',
      totalCents: toCents(1_500_000),
      refundedCents: toCents(0),
      currency: 'MXN',
      status: 'COMPLETED',
      paidAtIso: '2026-12-01T10:15:00.000Z',
    });

    repo.seedGatewaySettlement({
      id: 'set-1',
      gateway: 'stripe',
      settlementRef: 'po_stripe_1',
      orderId: 'ord-1',
      grossCents: toCents(1_500_000),
      feeCents: toCents(54_300),
      netCents: toCents(1_445_700),
      refundedCents: toCents(0),
      currency: 'MXN',
      settledAtIso: '2026-12-01T18:00:00.000Z',
    });

    repo.seedSupplierFulfillment({
      fulfillmentOrderId: 'fo-1',
      orderId: 'ord-1',
      supplierId: 'sup-ct',
      supplierOrderId: 'W01-0001',
      status: 'DELIVERED',
      expectedProductCostCents: toCents(1_100_000),
      expectedShippingCents: toCents(18_900),
      expectedTotalCents: toCents(1_118_900),
      currency: 'MXN',
      acceptedAtIso: '2026-12-01T10:20:00.000Z',
    });

    repo.seedSupplierInvoice({
      id: 'inv-1',
      supplierId: 'sup-ct',
      fulfillmentOrderId: 'fo-1',
      supplierOrderId: 'W01-0001',
      invoiceFolio: 'CT-FAC-9001',
      billedCents: toCents(1_118_900),
      shippingBilledCents: toCents(18_900),
      taxCents: toCents(154_331),
      currency: 'MXN',
      billedAtIso: '2026-12-01T19:00:00.000Z',
    });

    repo.seedLedgerTransaction(
      {
        transactionId: 'ltx-1',
        referenceType: 'ORDER_PAYMENT_CAPTURE',
        referenceId: 'ord-1',
        currency: 'MXN',
        debitCents: 1_500_000,
        creditCents: 1_500_000,
        cashClearingDebitCents: 1_500_000,
        revenueCreditCents: 1_500_000,
        gatewayFeesDebitCents: 0,
        cogsSupplierDebitCents: 0,
        refundsDebitCents: 0,
      },
      '2026-12-01',
    );

    const report = await reconcileDailyFinancials('2026-12-01');
    expect(report.status).toBe('MATCHED');
    expect(report.discrepancyCents).toBe(0);
    expect(report.discrepancies).toEqual([]);
    expect(report.alertTriggered).toBe(false);
    expect(alertChannel.sent).toHaveLength(0);
    expect(repo.reports).toHaveLength(1);
  });

  it('dispara alerta CRITICAL P1 por diferencias de 1+ centavos en pasarela, proveedor o ledger', async () => {
    const repo = new InMemoryReconciliationRepository();
    const alertChannel = new InMemoryAlertChannel();
    const mod = createObservabilityModule({
      reconciliationRepo: repo,
      extraAlertChannels: [alertChannel],
    });

    repo.seedPaidOrder({
      orderId: 'ord-a',
      orderNumber: 'ORD-A',
      totalCents: toCents(100_000),
      refundedCents: toCents(0),
      currency: 'MXN',
      status: 'COMPLETED',
      paidAtIso: '2026-12-02T09:00:00.000Z',
    });
    // Liquidación pasarela faltó 1 centavo (99_999 vs 100_000)
    repo.seedGatewaySettlement({
      id: 'set-a',
      gateway: 'mercadopago',
      settlementRef: 'mp-1',
      orderId: 'ord-a',
      grossCents: toCents(99_999),
      feeCents: toCents(3_500),
      netCents: toCents(96_499),
      refundedCents: toCents(0),
      currency: 'MXN',
      settledAtIso: '2026-12-02T12:00:00.000Z',
    });
    // Mayorista facturó 5,000 centavos arriba del snapshot (R-DROP-07)
    repo.seedSupplierFulfillment({
      fulfillmentOrderId: 'fo-a',
      orderId: 'ord-a',
      supplierId: 'sup-ct',
      status: 'SUPPLIER_ACCEPTED',
      expectedProductCostCents: toCents(70_000),
      expectedShippingCents: toCents(10_000),
      expectedTotalCents: toCents(80_000),
      currency: 'MXN',
      acceptedAtIso: '2026-12-02T09:05:00.000Z',
    });
    repo.seedSupplierInvoice({
      id: 'inv-a',
      supplierId: 'sup-ct',
      fulfillmentOrderId: 'fo-a',
      invoiceFolio: 'CT-FAC-ERR',
      billedCents: toCents(85_000),
      shippingBilledCents: toCents(10_000),
      taxCents: toCents(11_724),
      currency: 'MXN',
      billedAtIso: '2026-12-02T14:00:00.000Z',
    });
    repo.seedLedgerTransaction(
      {
        transactionId: 'ltx-a',
        referenceType: 'ORDER_PAYMENT_CAPTURE',
        referenceId: 'ord-a',
        currency: 'MXN',
        debitCents: 100_000,
        creditCents: 100_000,
        cashClearingDebitCents: 100_000,
        revenueCreditCents: 100_000,
        gatewayFeesDebitCents: 0,
        cogsSupplierDebitCents: 0,
        refundsDebitCents: 0,
      },
      '2026-12-02',
    );

    const report = await mod.reconcileDailyFinancials('2026-12-02');
    expect(report.status).toBe('DISCREPANCY_FOUND');
    expect(report.discrepancyCents).toBe(5_001);
    expect(report.alertTriggered).toBe(true);
    expect(report.discrepancies.map((d) => d.type)).toEqual([
      'ORDER_VS_SETTLEMENT_AMOUNT_MISMATCH',
      'SUPPLIER_COST_OVERRUN',
    ]);

    expect(alertChannel.sent).toHaveLength(1);
    expect(alertChannel.sent[0]?.severity).toBe('CRITICAL');
    expect(alertChannel.sent[0]?.metadata?.['priority']).toBe('P1');

    // Fecha inválida rechazada
    await expect(mod.reconcileDailyFinancials('2026-02-30')).rejects.toThrow(/inexistente|inválida/i);
  });
});

describe('Módulo 8 — Salud de Mayoristas & Degradación/Circuito Smart Router', () => {
  it('degrada prioridad ante rechazos moderados/latencia y abre circuito si rechazos > 15%', async () => {
    const healthRepo = new InMemorySupplierHealthRepository();
    const alertChannel = new InMemoryAlertChannel();
    const syncOpenCircuit = vi.fn(async () => {});
    const syncPriorityDegradation = vi.fn(async () => {});

    healthRepo.seedSupplierSample({
      supplierId: 'sup-ct',
      supplierCode: 'CT_INTERNACIONAL',
      supplierName: 'CT Internacional',
      isEnabled: true,
      totalDispatches: 20,
      acceptedDispatches: 16,
      postPurchaseStockRejections: 4, // 20% = 2000 bps > 1500 bps -> OPENED_CIRCUIT
      http5xxOrTimeouts: 0,
      p95LatencyMs: 900,
      currentPriorityRank: 1,
      currentSlaScore: 98,
      currentCircuitState: 'CLOSED',
    });

    healthRepo.seedSupplierSample({
      supplierId: 'sup-cva',
      supplierCode: 'CVA_BACKUP',
      supplierName: 'CVA Backup',
      isEnabled: true,
      totalDispatches: 20,
      acceptedDispatches: 18,
      postPurchaseStockRejections: 2, // 10% = 1000 bps (>= 800 bps) -> DEGRADED_PRIORITY
      http5xxOrTimeouts: 0,
      p95LatencyMs: 1400,
      currentPriorityRank: 2,
      currentSlaScore: 95,
      currentCircuitState: 'CLOSED',
    });

    const mod = createObservabilityModule({
      supplierHealthRepo: healthRepo,
      extraAlertChannels: [alertChannel],
      circuitSync: {
        syncOpenCircuit,
        syncPriorityDegradation,
      },
    });
    configureDefaultObservabilityModule(mod);

    const evaluation = await evaluateSupplierHealthAlerts();
    expect(evaluation.alertsTriggeredCount).toBe(2);

    const ct = evaluation.suppliers.find((s) => s.supplierCode === 'CT_INTERNACIONAL');
    expect(ct?.actionTaken).toBe('OPENED_CIRCUIT');
    expect(ct?.newCircuitState).toBe('OPEN');
    expect(ct?.newPriorityRank).toBe(51);
    expect(ct?.rejectionRateBps).toBe(2000);

    const cva = evaluation.suppliers.find((s) => s.supplierCode === 'CVA_BACKUP');
    expect(cva?.actionTaken).toBe('DEGRADED_PRIORITY');
    expect(cva?.newCircuitState).toBe('CLOSED');
    expect(cva?.newPriorityRank).toBe(12);
    expect(cva?.newSlaScore).toBe(80);

    expect(syncOpenCircuit).toHaveBeenCalledTimes(1);
    expect(syncPriorityDegradation).toHaveBeenCalledTimes(1);
    expect(alertChannel.sent.map((a) => a.severity)).toEqual(['CRITICAL', 'WARNING']);
    expect(healthRepo.metricHistory).toHaveLength(2);
  });
});
