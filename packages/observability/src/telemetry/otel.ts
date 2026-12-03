import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { assertSafeExternalUrl } from '@repo/security';
import type {
  OTelSpanEvent,
  OTelSpanRecord,
  SpanAttributeValue,
  SpanKind,
} from '../contracts/index.js';
import { sanitizeLogText } from '../logging/redactor.js';

export interface TelemetryContext {
  correlationId: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string | undefined;
  actorId?: string | undefined;
}

const telemetryAls = new AsyncLocalStorage<TelemetryContext>();

export function generateTraceId(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function generateSpanId(): string {
  return crypto.randomBytes(8).toString('hex');
}

export function getActiveTelemetryContext(): TelemetryContext | undefined {
  return telemetryAls.getStore();
}

export function parseTraceparent(
  header: string | null | undefined,
): { traceId: string; spanId: string; sampled: boolean } | null {
  if (!header) return null;
  const match = /^00-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})$/i.exec(header.trim());
  if (!match) return null;
  const traceId = (match[1] ?? '').toLowerCase();
  const spanId = (match[2] ?? '').toLowerCase();
  const flagsHex = match[3] ?? '00';
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) {
    return null;
  }
  return {
    traceId,
    spanId,
    sampled: (Number.parseInt(flagsHex, 16) & 1) === 1,
  };
}

export function formatTraceparent(traceId: string, spanId: string, sampled = true): string {
  return `00-${traceId.toLowerCase()}-${spanId.toLowerCase()}-${sampled ? '01' : '00'}`;
}

export function runWithCorrelationContext<T>(
  input: {
    correlationId: string;
    traceId?: string | undefined;
    spanId?: string | undefined;
    parentSpanId?: string | undefined;
    actorId?: string | undefined;
  },
  fn: () => T,
): T {
  const existing = telemetryAls.getStore();
  const nextContext: TelemetryContext = {
    correlationId: input.correlationId,
    traceId: input.traceId ?? existing?.traceId ?? generateTraceId(),
    spanId: input.spanId ?? existing?.spanId ?? generateSpanId(),
    parentSpanId: input.parentSpanId ?? existing?.spanId,
    actorId: input.actorId ?? existing?.actorId,
  };
  return telemetryAls.run(nextContext, fn);
}

export interface SpanExporter {
  exportSpan(span: OTelSpanRecord): Promise<void> | void;
}

export class InMemorySpanExporter implements SpanExporter {
  public readonly spans: OTelSpanRecord[] = [];

  public exportSpan(span: OTelSpanRecord): void {
    this.spans.push(span);
  }

  public clear(): void {
    this.spans.length = 0;
  }
}

export class HttpOtlpSpanExporter implements SpanExporter {
  private readonly fetcher: typeof fetch;
  private readonly allowHttpInTests: boolean;
  private readonly timeoutMs: number;
  private readonly headers: Record<string, string>;
  private readonly dnsLookup: ((hostname: string) => Promise<Array<{ address: string; family: number }>>) | undefined;

  constructor(
    private readonly endpointUrl: string,
    options: {
      headers?: Record<string, string> | undefined;
      timeoutMs?: number | undefined;
      allowHttpInTests?: boolean | undefined;
      fetcher?: typeof fetch | undefined;
      dnsLookup?: ((hostname: string) => Promise<Array<{ address: string; family: number }>>) | undefined;
    } = {},
  ) {
    this.headers = options.headers ?? {};
    this.timeoutMs = options.timeoutMs ?? 2500;
    this.allowHttpInTests = options.allowHttpInTests ?? false;
    this.fetcher = options.fetcher ?? fetch;
    this.dnsLookup = options.dnsLookup;
  }

  public async exportSpan(span: OTelSpanRecord): Promise<void> {
    const safeUrl = await assertSafeExternalUrl(this.endpointUrl, {
      allowedProtocols: this.allowHttpInTests ? ['https:', 'http:'] : ['https:'],
      ...(this.dnsLookup ? { dnsLookup: this.dnsLookup } : {}),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      await this.fetcher(safeUrl.toString(), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...this.headers,
        },
        body: JSON.stringify({
          resourceSpans: [
            {
              resource: {
                attributes: [
                  { key: 'service.name', value: { stringValue: span.serviceName } },
                ],
              },
              scopeSpans: [
                {
                  scope: { name: '@repo/observability', version: '0.1.0' },
                  spans: [span],
                },
              ],
            },
          ],
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface OTelSpan {
  readonly traceId: string;
  readonly spanId: string;
  setAttribute(key: string, value: SpanAttributeValue): void;
  addEvent(name: string, attributes?: Record<string, SpanAttributeValue>): void;
  recordError(err: unknown): void;
  end(statusCode?: 'OK' | 'ERROR', statusMessage?: string): OTelSpanRecord;
}

function nowUnixNano(nowMs: number): string {
  return (BigInt(Math.trunc(nowMs)) * 1_000_000n).toString();
}

export interface StartSpanOptions {
  kind?: SpanKind | undefined;
  correlationId?: string | undefined;
  attributes?: Record<string, SpanAttributeValue> | undefined;
}

/**
 * Tracer compatible con OpenTelemetry & W3C TraceContext.
 * Propaga `correlationId`, `traceId` y `spanId` automáticamente vía AsyncLocalStorage.
 */
export class OTelTracer {
  private readonly serviceName: string;
  private readonly exporter: SpanExporter | undefined;
  private readonly nowMs: () => number;

  constructor(options: {
    serviceName?: string | undefined;
    exporter?: SpanExporter | undefined;
    nowMs?: (() => number) | undefined;
  } = {}) {
    this.serviceName = options.serviceName ?? 'pc-tienda-platform';
    this.exporter = options.exporter;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  public startSpan(name: string, options: StartSpanOptions = {}): OTelSpan {
    const parent = telemetryAls.getStore();
    const traceId = parent?.traceId ?? generateTraceId();
    const spanId = generateSpanId();
    const parentSpanId = parent?.spanId;
    const correlationId = options.correlationId ?? parent?.correlationId;
    const startMs = this.nowMs();
    const startHr = process.hrtime.bigint();
    const attributes: Record<string, SpanAttributeValue> = {
      ...(correlationId ? { 'pc_tienda.correlation_id': correlationId } : {}),
      ...(options.attributes ?? {}),
    };
    const events: OTelSpanEvent[] = [];
    let ended = false;
    let status: OTelSpanRecord['status'] = { code: 'UNSET' };

    const exporter = this.exporter;
    const serviceName = this.serviceName;
    const kind = options.kind ?? 'INTERNAL';

    const spanObj: OTelSpan = {
      traceId,
      spanId,
      setAttribute(key, value) {
        if (typeof value === 'string') {
          attributes[key] = sanitizeLogText(value).text;
        } else {
          attributes[key] = value;
        }
      },
      addEvent(eventName, eventAttrs) {
        const cleanAttrs: Record<string, SpanAttributeValue> | undefined = eventAttrs
          ? Object.fromEntries(
              Object.entries(eventAttrs).map(([k, v]) => [
                k,
                typeof v === 'string' ? sanitizeLogText(v).text : v,
              ]),
            )
          : undefined;
        events.push({
          name: eventName,
          timeUnixNano: nowUnixNano(Date.now()),
          ...(cleanAttrs ? { attributes: cleanAttrs } : {}),
        });
      },
      recordError(err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const safeMsg = sanitizeLogText(rawMsg).text;
        status = { code: 'ERROR', message: safeMsg };
        events.push({
          name: 'exception',
          timeUnixNano: nowUnixNano(Date.now()),
          attributes: {
            'exception.type': err instanceof Error ? err.name : 'Error',
            'exception.message': safeMsg,
          },
        });
      },
      end(statusCode, statusMessage) {
        if (statusCode) {
          status = {
            code: statusCode,
            ...(statusMessage ? { message: sanitizeLogText(statusMessage).text } : {}),
          };
        } else if (status.code === 'UNSET') {
          status = { code: 'OK' };
        }
        const elapsedNs = Number(process.hrtime.bigint() - startHr);
        const durationMs = Math.max(0, Math.round((elapsedNs / 1_000_000) * 100) / 100);
        const endMs = Math.max(startMs, Math.round(startMs + durationMs));
        const record: OTelSpanRecord = {
          traceId,
          spanId,
          ...(parentSpanId ? { parentSpanId } : {}),
          name,
          kind,
          serviceName,
          ...(correlationId ? { correlationId } : {}),
          startTimeUnixNano: nowUnixNano(startMs),
          endTimeUnixNano: nowUnixNano(endMs),
          durationMs,
          status,
          attributes: { ...attributes },
          events: [...events],
        };
        if (!ended) {
          ended = true;
          if (exporter) {
            Promise.resolve(exporter.exportSpan(record)).catch(() => undefined);
          }
        }
        return record;
      },
    };

    return spanObj;
  }

  public async withSpan<T>(
    name: string,
    fn: (span: OTelSpan) => Promise<T> | T,
    options: StartSpanOptions = {},
  ): Promise<T> {
    const parent = telemetryAls.getStore();
    const span = this.startSpan(name, options);
    const nextCtx: TelemetryContext = {
      correlationId: options.correlationId ?? parent?.correlationId ?? span.traceId,
      traceId: span.traceId,
      spanId: span.spanId,
      parentSpanId: parent?.spanId,
      actorId: parent?.actorId,
    };

    return telemetryAls.run(nextCtx, async () => {
      try {
        const result = await fn(span);
        span.end('OK');
        return result;
      } catch (err) {
        span.recordError(err);
        span.end('ERROR', err instanceof Error ? err.message : String(err));
        throw err;
      }
    });
  }
}

export interface MetricSampleSnapshot {
  name: string;
  type: 'counter' | 'gauge' | 'histogram';
  labels: Record<string, string>;
  value: number;
  count?: number | undefined;
  sum?: number | undefined;
  min?: number | undefined;
  max?: number | undefined;
  p50?: number | undefined;
  p95?: number | undefined;
}

function serializeMetricKey(name: string, labels: Record<string, string> = {}): {
  key: string;
  normalizedLabels: Record<string, string>;
} {
  const sortedEntries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  const normalizedLabels = Object.fromEntries(sortedEntries);
  const labelPart = sortedEntries.map(([k, v]) => `${k}=${v}`).join(',');
  return {
    key: `${name}|${labelPart}`,
    normalizedLabels,
  };
}

function percentile(sorted: number[], pct: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

/**
 * Registro de métricas OpenTelemetry (counters, gauges e histogramas con percentiles p50/p95).
 */
export class OTelMetricsRegistry {
  private readonly counters = new Map<string, { name: string; labels: Record<string, string>; value: number }>();
  private readonly gauges = new Map<string, { name: string; labels: Record<string, string>; value: number }>();
  private readonly histograms = new Map<string, { name: string; labels: Record<string, string>; values: number[] }>();

  public incrementCounter(name: string, delta = 1, labels: Record<string, string> = {}): number {
    const { key, normalizedLabels } = serializeMetricKey(name, labels);
    const current = this.counters.get(key) ?? { name, labels: normalizedLabels, value: 0 };
    current.value += delta;
    this.counters.set(key, current);
    return current.value;
  }

  public setGauge(name: string, value: number, labels: Record<string, string> = {}): void {
    const { key, normalizedLabels } = serializeMetricKey(name, labels);
    this.gauges.set(key, { name, labels: normalizedLabels, value });
  }

  public recordHistogram(name: string, value: number, labels: Record<string, string> = {}): void {
    const { key, normalizedLabels } = serializeMetricKey(name, labels);
    const current = this.histograms.get(key) ?? { name, labels: normalizedLabels, values: [] };
    current.values.push(value);
    if (current.values.length > 5000) {
      current.values.shift();
    }
    this.histograms.set(key, current);
  }

  public getSnapshot(): MetricSampleSnapshot[] {
    const out: MetricSampleSnapshot[] = [];
    for (const c of this.counters.values()) {
      out.push({ name: c.name, type: 'counter', labels: { ...c.labels }, value: c.value });
    }
    for (const g of this.gauges.values()) {
      out.push({ name: g.name, type: 'gauge', labels: { ...g.labels }, value: g.value });
    }
    for (const h of this.histograms.values()) {
      const sorted = [...h.values].sort((a, b) => a - b);
      const count = sorted.length;
      const sum = sorted.reduce((acc, n) => acc + n, 0);
      out.push({
        name: h.name,
        type: 'histogram',
        labels: { ...h.labels },
        value: count > 0 ? Math.round((sum / count) * 100) / 100 : 0,
        count,
        sum,
        min: sorted[0] ?? 0,
        max: sorted[count - 1] ?? 0,
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
      });
    }
    return out;
  }

  public formatPrometheusText(): string {
    const lines: string[] = [];
    const fmtLabels = (labels: Record<string, string>) => {
      const entries = Object.entries(labels);
      if (entries.length === 0) return '';
      return `{${entries.map(([k, v]) => `${k}="${v.replace(/"/g, '\\"')}"`).join(',')}}`;
    };
    for (const sample of this.getSnapshot()) {
      const safeName = sample.name.replace(/[^a-zA-Z0-9_:]/g, '_');
      if (sample.type === 'histogram') {
        lines.push(`${safeName}_count${fmtLabels(sample.labels)} ${sample.count ?? 0}`);
        lines.push(`${safeName}_sum${fmtLabels(sample.labels)} ${sample.sum ?? 0}`);
        lines.push(`${safeName}_p95${fmtLabels(sample.labels)} ${sample.p95 ?? 0}`);
      } else {
        lines.push(`${safeName}${fmtLabels(sample.labels)} ${sample.value}`);
      }
    }
    return lines.join('\n');
  }

  public reset(): void {
    this.counters.clear();
    this.gauges.clear();
    this.histograms.clear();
  }
}
