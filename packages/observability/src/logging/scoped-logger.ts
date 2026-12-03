import {
  LogLevelSchema,
  ObservabilityConfigurationError,
  ScopedLoggerContextSchema,
  type LogLevel,
  type ScopedLoggerContext,
  type StructuredLogEntry,
} from '../contracts/index.js';
import type { LogTransport, StructuredLogger } from '../ports/observability-ports.js';
import { getActiveTelemetryContext } from '../telemetry/otel.js';
import { sanitizeLogMeta, sanitizeLogText } from './redactor.js';

export class StdioJsonLogTransport implements LogTransport {
  public write(entry: StructuredLogEntry): void {
    const line = `${JSON.stringify(entry)}\n`;
    if (entry.level === 'error' || entry.level === 'fatal') {
      process.stderr.write(line);
      return;
    }
    process.stdout.write(line);
  }
}

export class InMemoryLogTransport implements LogTransport {
  public readonly entries: StructuredLogEntry[] = [];

  public write(entry: StructuredLogEntry): void {
    this.entries.push(entry);
  }

  public clear(): void {
    this.entries.length = 0;
  }
}

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  fatal: 50,
};

export interface ScopedLoggerOptions {
  transport?: LogTransport | undefined;
  minLevel?: LogLevel | undefined;
  serviceName?: string | undefined;
  onSecretDetected?: 'redact' | 'throw' | undefined;
  now?: (() => Date) | undefined;
}

let defaultLogTransport: LogTransport = new StdioJsonLogTransport();

export function configureDefaultLogTransport(transport: LogTransport): void {
  defaultLogTransport = transport;
}

export function getDefaultLogTransport(): LogTransport {
  return defaultLogTransport;
}

/**
 * Firma contractual #1 del Paper Maestro (Módulo 8):
 * Logger JSON estructurado con propagación de `correlationId`, enlace automático
 * con trazas OpenTelemetry (`traceId`/`spanId`), enmascaramiento de PII
 * y prohibición de fuga de tokens/secretos.
 */
export function createScopedLogger(
  context: { correlationId: string; module: string; actorId?: string | undefined },
  options: ScopedLoggerOptions = {},
): StructuredLogger {
  const parsedCtx = ScopedLoggerContextSchema.safeParse(context);
  if (!parsedCtx.success) {
    throw new ObservabilityConfigurationError(
      `Contexto inválido para createScopedLogger: ${parsedCtx.error.issues.map((i) => i.message).join('; ')}`,
    );
  }

  const normalizedBase: ScopedLoggerContext = {
    correlationId: parsedCtx.data.correlationId,
    module: parsedCtx.data.module,
    ...(parsedCtx.data.actorId ? { actorId: sanitizeLogText(parsedCtx.data.actorId).text } : {}),
    ...(parsedCtx.data.service ? { service: parsedCtx.data.service } : {}),
    ...(parsedCtx.data.traceId ? { traceId: parsedCtx.data.traceId } : {}),
    ...(parsedCtx.data.spanId ? { spanId: parsedCtx.data.spanId } : {}),
  };

  const minLevel = LogLevelSchema.parse(options.minLevel ?? 'debug');
  const transport = options.transport ?? defaultLogTransport;
  const serviceName = options.serviceName ?? normalizedBase.service ?? 'pc-tienda-platform';
  const onSecretDetected = options.onSecretDetected ?? 'redact';
  const now = options.now ?? (() => new Date());

  const emit = (level: LogLevel, message: string, meta?: Record<string, unknown>): void => {
    if (LOG_LEVEL_WEIGHT[level] < LOG_LEVEL_WEIGHT[minLevel]) {
      return;
    }

    const msgRedacted = sanitizeLogText(message);
    const metaRedacted = sanitizeLogMeta(meta);

    if (
      onSecretDetected === 'throw' &&
      (msgRedacted.secretsRedacted > 0 || metaRedacted.secretsRedacted > 0)
    ) {
      throw new ObservabilityConfigurationError(
        'Prohibido loguear tokens o secretos en logs estructurados (Módulo 8 / R-SEC-03)',
      );
    }

    const activeOtel = getActiveTelemetryContext();
    const traceId = normalizedBase.traceId ?? activeOtel?.traceId;
    const spanId = normalizedBase.spanId ?? activeOtel?.spanId;
    const actorId = normalizedBase.actorId ?? (activeOtel?.actorId ? sanitizeLogText(activeOtel.actorId).text : undefined);

    const entry: StructuredLogEntry = {
      ts: now().toISOString(),
      level,
      service: serviceName,
      module: normalizedBase.module,
      correlationId: normalizedBase.correlationId,
      ...(actorId ? { actorId } : {}),
      ...(traceId ? { traceId } : {}),
      ...(spanId ? { spanId } : {}),
      message: msgRedacted.text,
      ...(metaRedacted.sanitized ? { meta: metaRedacted.sanitized } : {}),
    };

    transport.write(entry);
  };

  return {
    debug: (message, meta) => emit('debug', message, meta),
    info: (message, meta) => emit('info', message, meta),
    warn: (message, meta) => emit('warn', message, meta),
    error: (message, meta) => emit('error', message, meta),
    fatal: (message, meta) => emit('fatal', message, meta),
    child(overrides) {
      return createScopedLogger(
        {
          correlationId: overrides.correlationId ?? normalizedBase.correlationId,
          module: overrides.module ?? normalizedBase.module,
          actorId: overrides.actorId ?? normalizedBase.actorId,
        },
        {
          ...options,
          serviceName: overrides.service ?? serviceName,
          transport,
          minLevel,
          onSecretDetected,
          now,
        },
      );
    },
    getContext() {
      return { ...normalizedBase };
    },
  };
}
