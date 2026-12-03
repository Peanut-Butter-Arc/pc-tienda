import { ProxyAgent, type Dispatcher } from 'undici';
import type { z } from 'zod';
import { SupplierIntegrationError } from '../../contracts/errors.js';
import type { DropshipCircuitBreaker } from '../../fulfillment/circuit-breaker.js';
import type { DistributedCachePort, ScopedLoggerPort } from '../../ports/runtime-ports.js';
import type { CtConfig } from './ct.config.js';
import { CtErrorResponseSchema } from './ct.schemas.js';
import { CtTokenProvider, type FetchLike } from './ct.token-provider.js';

export interface CtRequestOptions<T> {
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
  responseSchema: z.ZodType<T, z.ZodTypeDef, unknown>;
  kind: 'read' | 'order';
  correlationId?: string | undefined;
}

/**
 * R-CT-01, R-CT-02, R-DROP-08:
 * Wrapper HTTP estricto para API-CONNECT 1.0.11:
 * - Header `x-auth` (NUNCA `Authorization: Bearer`)
 * - Egress proxy de IP fija vía `undici.ProxyAgent` cuando `CT_EGRESS_PROXY_URL` está configurado
 * - Timeouts diferenciados (3s lectura / 8s pedido)
 * - Rate limiter local de ventana deslizante anti-429
 * - Retry único automático tras 401 renovando token
 * - Integración directa con Circuit Breaker ante 503/5xx/timeouts
 */
export class CtHttpClient {
  public readonly tokenProvider: CtTokenProvider;
  private readonly dispatcher: ProxyAgent | undefined;
  private readonly fetcher: FetchLike;
  private readonly requestTimestamps: number[] = [];

  constructor(
    private readonly config: CtConfig,
    cache: DistributedCachePort,
    private readonly circuitBreaker?: DropshipCircuitBreaker,
    private readonly logger?: ScopedLoggerPort,
    fetcher?: FetchLike,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.dispatcher = config.CT_EGRESS_PROXY_URL
      ? new ProxyAgent(config.CT_EGRESS_PROXY_URL)
      : undefined;
    this.fetcher = fetcher ?? ((input, init) => fetch(input, init));
    this.tokenProvider = new CtTokenProvider(
      config,
      cache,
      this.fetcher,
      this.dispatcher,
      logger,
      this.now,
    );
  }

  public async request<T>(opts: CtRequestOptions<T>): Promise<T> {
    if (this.circuitBreaker) {
      await this.circuitBreaker.assertCallAllowed('ct-online', opts.correlationId);
    }

    await this.enforceLocalRateLimit(opts.path, opts.correlationId);

    let token = await this.tokenProvider.getAuthToken(false);
    const firstAttempt = await this.executeHttp(opts, token);

    if (firstAttempt.status === 401) {
      this.logger?.warn('CT devolvió 401; invalidando token y reintentando 1 vez', {
        path: opts.path,
        correlationId: opts.correlationId,
      });
      await this.tokenProvider.invalidateToken();
      token = await this.tokenProvider.getAuthToken(true);
      const retryAttempt = await this.executeHttp(opts, token);
      return this.handleParsedResponse(opts, retryAttempt);
    }

    return this.handleParsedResponse(opts, firstAttempt);
  }

  private async enforceLocalRateLimit(path: string, correlationId?: string): Promise<void> {
    const nowMs = this.now();
    const oneMinuteAgo = nowMs - 60_000;
    while (this.requestTimestamps.length > 0 && (this.requestTimestamps[0] ?? 0) < oneMinuteAgo) {
      this.requestTimestamps.shift();
    }
    if (this.requestTimestamps.length >= this.config.CT_MAX_REQUESTS_PER_MINUTE) {
      throw new SupplierIntegrationError({
        supplierId: 'ct-online',
        code: 'CT_LOCAL_RATE_LIMIT_GUARD',
        message: `Límite preventivo anti-429 alcanzado (${this.config.CT_MAX_REQUESTS_PER_MINUTE}/min) antes de llamar ${path}`,
        retryable: true,
        upstreamStatus: 429,
        correlationId,
      });
    }
    this.requestTimestamps.push(nowMs);
  }

  private async executeHttp<T>(
    opts: CtRequestOptions<T>,
    token: string,
  ): Promise<{ status: number; jsonBody: unknown; rawText: string }> {
    const timeoutMs =
      opts.kind === 'order' ? this.config.CT_ORDER_TIMEOUT_MS : this.config.CT_READ_TIMEOUT_MS;
    const url = `${this.config.CT_BASE_URL}${opts.path}`;

    const init: RequestInit & { dispatcher?: Dispatcher } = {
      method: opts.method,
      headers: {
        'x-auth': token,
        Accept: 'application/json',
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (this.dispatcher) {
      init.dispatcher = this.dispatcher;
    }

    let response: Response;
    try {
      response = await this.fetcher(url, init);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.circuitBreaker?.recordFailure(
        'ct-online',
        `Network/Timeout error on ${opts.path}: ${message}`,
        opts.correlationId,
      );
      throw new SupplierIntegrationError({
        supplierId: 'ct-online',
        code: 'CT_NETWORK_OR_TIMEOUT',
        message: `Fallo de red o timeout (${timeoutMs}ms) llamando ${opts.path}: ${message}`,
        retryable: true,
        upstreamStatus: 504,
        correlationId: opts.correlationId,
      });
    }

    const rawText = await response.text();
    let jsonBody: unknown = null;
    try {
      jsonBody = rawText ? JSON.parse(rawText) : null;
    } catch {
      jsonBody = null;
    }
    return { status: response.status, jsonBody, rawText };
  }

  private async handleParsedResponse<T>(
    opts: CtRequestOptions<T>,
    attempt: { status: number; jsonBody: unknown; rawText: string },
  ): Promise<T> {
    if (attempt.status < 200 || attempt.status >= 300) {
      const errParsed = CtErrorResponseSchema.safeParse(attempt.jsonBody);
      const isMaintenance503 = attempt.status === 503;
      const isRetryable =
        attempt.status === 408 ||
        attempt.status === 429 ||
        attempt.status === 503 ||
        attempt.status >= 500;

      if (isMaintenance503 || attempt.status >= 500 || attempt.status === 408) {
        await this.circuitBreaker?.recordFailure(
          'ct-online',
          `HTTP ${attempt.status} en ${opts.path}`,
          opts.correlationId,
          isMaintenance503,
        );
      }

      throw new SupplierIntegrationError({
        supplierId: 'ct-online',
        code: errParsed.success ? `CT_${errParsed.data.errorCode}` : `CT_HTTP_${attempt.status}`,
        message: errParsed.success
          ? `${errParsed.data.errorMessage} (${errParsed.data.errorReference})`
          : `Error HTTP ${attempt.status} en ${opts.path}`,
        retryable: isRetryable,
        upstreamStatus: attempt.status,
        details: { path: opts.path, errorBody: attempt.jsonBody ?? attempt.rawText },
        correlationId: opts.correlationId,
      });
    }

    const validated = opts.responseSchema.safeParse(attempt.jsonBody);
    if (!validated.success) {
      throw new SupplierIntegrationError({
        supplierId: 'ct-online',
        code: 'CT_RESPONSE_SCHEMA_MISMATCH',
        message: `Respuesta de ${opts.path} no cumple el esquema Zod: ${validated.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
        retryable: false,
        upstreamStatus: attempt.status,
        correlationId: opts.correlationId,
      });
    }

    await this.circuitBreaker?.recordSuccess('ct-online');
    return validated.data;
  }

  public async close(): Promise<void> {
    if (this.dispatcher) {
      await this.dispatcher.close();
    }
  }
}
