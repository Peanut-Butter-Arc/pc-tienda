import type { DbQueryExecutor } from '@repo/db';
import {
  InMemoryObservabilityAlertStore,
  InMemoryObservabilityAuditPort,
  InMemoryReconciliationRepository,
  InMemorySupplierHealthRepository,
} from './adapters/in-memory-observability-stores.js';
import {
  PostgresObservabilityAlertStore,
  PostgresObservabilityAuditPort,
  PostgresReconciliationRepository,
  PostgresSupplierHealthObservabilityRepository,
} from './adapters/postgres-observability-stores.js';
import {
  AlertDispatcherService,
  CriticalEmailAlertChannel,
  HttpEmailAlertTransport,
  SafeWebhookAlertChannel,
} from './alerts/alert-dispatcher.js';
import {
  SupplierHealthMonitorService,
  type SupplierHealthMonitorOptions,
} from './alerts/supplier-health.service.js';
import {
  ObservabilityConfigurationError,
  type ReconciliationReport,
  type SupplierHealthEvaluationReport,
} from './contracts/index.js';
import {
  createScopedLogger as createScopedLoggerBase,
  getDefaultLogTransport,
  type ScopedLoggerOptions,
} from './logging/scoped-logger.js';
import type {
  DistributedCircuitSyncPort,
  EmailAlertTransport,
  LogTransport,
  ObservabilityAlertChannel,
  ObservabilityAlertStore,
  ObservabilityAuditPort,
  ReconciliationDataRepository,
  StructuredLogger,
  SupplierHealthObservabilityRepository,
} from './ports/observability-ports.js';
import {
  DailyFinancialReconciliationService,
  type ReconcileDailyOptions,
} from './reconciliation/daily-reconciliation.service.js';
import {
  HttpOtlpSpanExporter,
  OTelMetricsRegistry,
  OTelTracer,
  type SpanExporter,
} from './telemetry/otel.js';

export * from './contracts/index.js';
export * from './ports/observability-ports.js';
export * from './logging/redactor.js';
export * from './logging/scoped-logger.js';
export * from './telemetry/otel.js';
export * from './alerts/alert-dispatcher.js';
export * from './alerts/supplier-health.service.js';
export * from './reconciliation/daily-reconciliation.service.js';
export * from './adapters/in-memory-observability-stores.js';
export * from './adapters/postgres-observability-stores.js';

export interface ObservabilityModuleOptions {
  db?: DbQueryExecutor | undefined;
  serviceName?: string | undefined;
  logTransport?: LogTransport | undefined;
  spanExporter?: SpanExporter | undefined;
  otlpEndpointUrl?: string | undefined;
  slackWebhookUrl?: string | undefined;
  discordWebhookUrl?: string | undefined;
  emailAlertTransport?: EmailAlertTransport | undefined;
  emailWebhookUrl?: string | undefined;
  emailRecipients?: string[] | undefined;
  allowInsecureHttpInTests?: boolean | undefined;
  extraAlertChannels?: ObservabilityAlertChannel[] | undefined;
  reconciliationRepo?: ReconciliationDataRepository | undefined;
  supplierHealthRepo?: SupplierHealthObservabilityRepository | undefined;
  alertStore?: ObservabilityAlertStore | undefined;
  auditPort?: ObservabilityAuditPort | undefined;
  circuitSync?: DistributedCircuitSyncPort | undefined;
  supplierHealthDefaults?: SupplierHealthMonitorOptions | undefined;
  now?: (() => Date) | undefined;
}

export interface ObservabilityModule {
  readonly mode: 'postgres' | 'in-memory';
  readonly tracer: OTelTracer;
  readonly metrics: OTelMetricsRegistry;
  readonly alertDispatcher: AlertDispatcherService;
  readonly reconciliationService: DailyFinancialReconciliationService;
  readonly supplierHealthMonitor: SupplierHealthMonitorService;
  readonly reconciliationRepo: ReconciliationDataRepository;
  readonly supplierHealthRepo: SupplierHealthObservabilityRepository;
  readonly alertStore: ObservabilityAlertStore;
  readonly auditPort: ObservabilityAuditPort;
  createScopedLogger(
    context: { correlationId: string; module: string; actorId?: string | undefined },
    options?: ScopedLoggerOptions,
  ): StructuredLogger;
  reconcileDailyFinancials(
    targetDateISO: string,
    options?: ReconcileDailyOptions,
  ): Promise<ReconciliationReport>;
  evaluateSupplierHealthAlerts(
    options?: SupplierHealthMonitorOptions & { correlationId?: string | undefined },
  ): Promise<SupplierHealthEvaluationReport>;
}

/**
 * Ensambla el Módulo 8 (`@repo/observability`) con soporte automático para Postgres
 * en producción o adaptadores InMemory en sandbox/tests, propagación OpenTelemetry,
 * alertas multi-canal (Slack/Discord/Email) y conciliación Triple Match (R-PAY-07).
 */
export function createObservabilityModule(
  options: ObservabilityModuleOptions = {},
): ObservabilityModule {
  const serviceName = options.serviceName ?? 'pc-tienda-platform';
  const logTransport = options.logTransport ?? getDefaultLogTransport();
  const spanExporter =
    options.spanExporter ??
    (options.otlpEndpointUrl
      ? new HttpOtlpSpanExporter(options.otlpEndpointUrl, {
          allowHttpInTests: options.allowInsecureHttpInTests,
        })
      : undefined);

  const nowFn = options.now;
  const tracer = new OTelTracer({
    serviceName,
    exporter: spanExporter,
    nowMs: nowFn ? () => nowFn().getTime() : undefined,
  });
  const metrics = new OTelMetricsRegistry();

  const reconciliationRepo: ReconciliationDataRepository =
    options.reconciliationRepo ??
    (options.db
      ? new PostgresReconciliationRepository(options.db)
      : new InMemoryReconciliationRepository());

  const supplierHealthRepo: SupplierHealthObservabilityRepository =
    options.supplierHealthRepo ??
    (options.db
      ? new PostgresSupplierHealthObservabilityRepository(options.db)
      : new InMemorySupplierHealthRepository());

  const alertStore: ObservabilityAlertStore =
    options.alertStore ??
    (options.db
      ? new PostgresObservabilityAlertStore(options.db)
      : new InMemoryObservabilityAlertStore());

  const auditPort: ObservabilityAuditPort =
    options.auditPort ??
    (options.db
      ? new PostgresObservabilityAuditPort(options.db)
      : new InMemoryObservabilityAuditPort());

  const channels: ObservabilityAlertChannel[] = [...(options.extraAlertChannels ?? [])];
  if (options.slackWebhookUrl) {
    channels.push(
      new SafeWebhookAlertChannel({
        webhookUrl: options.slackWebhookUrl,
        channelType: 'slack',
        allowHttpInTests: options.allowInsecureHttpInTests,
      }),
    );
  }
  if (options.discordWebhookUrl) {
    channels.push(
      new SafeWebhookAlertChannel({
        webhookUrl: options.discordWebhookUrl,
        channelType: 'discord',
        allowHttpInTests: options.allowInsecureHttpInTests,
      }),
    );
  }
  const emailTransport =
    options.emailAlertTransport ??
    (options.emailWebhookUrl
      ? new HttpEmailAlertTransport(options.emailWebhookUrl, {
          allowHttpInTests: options.allowInsecureHttpInTests,
        })
      : undefined);
  if (emailTransport && options.emailRecipients && options.emailRecipients.length > 0) {
    channels.push(
      new CriticalEmailAlertChannel(emailTransport, {
        recipients: options.emailRecipients,
      }),
    );
  }

  const createLogger = (
    context: { correlationId: string; module: string; actorId?: string | undefined },
    overrides: ScopedLoggerOptions = {},
  ): StructuredLogger =>
    createScopedLoggerBase(context, {
      serviceName,
      transport: logTransport,
      now: options.now,
      ...overrides,
    });

  const alertDispatcher = new AlertDispatcherService({
    channels,
    alertStore,
    auditPort,
    metrics,
    loggerFactory: (correlationId) => createLogger({ correlationId, module: 'observability.alerts' }),
    now: options.now,
  });

  const reconciliationService = new DailyFinancialReconciliationService({
    repository: reconciliationRepo,
    alertDispatcher,
    tracer,
    metrics,
    loggerFactory: (correlationId) =>
      createLogger({ correlationId, module: 'observability.reconciliation' }),
    now: options.now,
  });

  const supplierHealthMonitor = new SupplierHealthMonitorService({
    repository: supplierHealthRepo,
    alertDispatcher,
    circuitSync: options.circuitSync,
    tracer,
    metrics,
    loggerFactory: (correlationId) =>
      createLogger({ correlationId, module: 'observability.supplier-health' }),
    defaults: options.supplierHealthDefaults,
    now: options.now,
  });

  return {
    mode: options.db ? 'postgres' : 'in-memory',
    tracer,
    metrics,
    alertDispatcher,
    reconciliationService,
    supplierHealthMonitor,
    reconciliationRepo,
    supplierHealthRepo,
    alertStore,
    auditPort,
    createScopedLogger: createLogger,
    reconcileDailyFinancials(targetDateISO, reconcileOpts) {
      return reconciliationService.reconcileDailyFinancials(targetDateISO, reconcileOpts);
    },
    evaluateSupplierHealthAlerts(evalOpts) {
      return supplierHealthMonitor.evaluateSupplierHealthAlerts(evalOpts);
    },
  };
}

let defaultObservabilityModule: ObservabilityModule | null = null;

export function configureDefaultObservabilityModule(module: ObservabilityModule): void {
  defaultObservabilityModule = module;
}

export function getDefaultObservabilityModule(): ObservabilityModule {
  if (!defaultObservabilityModule) {
    throw new ObservabilityConfigurationError(
      'Módulo @repo/observability no inicializado. Llama configureDefaultObservabilityModule() o pasa un ObservabilityModule explícito.',
    );
  }
  return defaultObservabilityModule;
}

/**
 * Firma contractual #1 del Paper Maestro (Módulo 8):
 * `createScopedLogger(context: { correlationId: string; module: string; actorId?: string }): StructuredLogger`
 * Enmascara automáticamente PII (correos parciales, teléfonos) y prohíbe loguear tokens/secretos.
 */
export function createScopedLogger(
  context: { correlationId: string; module: string; actorId?: string | undefined },
  options?: ScopedLoggerOptions,
): StructuredLogger {
  if (!options && defaultObservabilityModule) {
    return defaultObservabilityModule.createScopedLogger(context);
  }
  return createScopedLoggerBase(context, options);
}

/**
 * Firma contractual #2 del Paper Maestro (Módulo 8):
 * `reconcileDailyFinancials(targetDateISO: string): Promise<ReconciliationReport>`
 * Cruza `orders` pagadas vs liquidaciones Stripe/MercadoPago vs facturas de mayoristas + `ledger_entries`.
 * Emite alerta `CRITICAL` (P1) si `discrepancyCents !== 0` (R-PAY-07).
 */
export function reconcileDailyFinancials(
  targetDateISO: string,
  options?: ReconcileDailyOptions & { module?: ObservabilityModule | undefined },
): Promise<ReconciliationReport> {
  const target = options?.module ?? getDefaultObservabilityModule();
  return target.reconcileDailyFinancials(targetDateISO, options);
}

/**
 * Firma contractual #3 del Paper Maestro (Módulo 8):
 * `evaluateSupplierHealthAlerts(): Promise<SupplierHealthEvaluationReport>` (asignable a `Promise<void>`)
 * Calcula tasa de rechazo de stock post-compra por mayorista; si supera umbral, abre circuito
 * o degrada prioridad en el Smart Router.
 */
export function evaluateSupplierHealthAlerts(
  options?: SupplierHealthMonitorOptions & {
    correlationId?: string | undefined;
    module?: ObservabilityModule | undefined;
  },
): Promise<SupplierHealthEvaluationReport> {
  const target = options?.module ?? getDefaultObservabilityModule();
  return target.evaluateSupplierHealthAlerts(options);
}
