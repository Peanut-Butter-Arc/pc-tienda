import type { Dispatcher } from 'undici';
import { SupplierIntegrationError } from '../../contracts/errors.js';
import type { DistributedCachePort, ScopedLoggerPort } from '../../ports/runtime-ports.js';
import type { CtConfig } from './ct.config.js';
import { CtErrorResponseSchema, CtTokenResponseSchema } from './ct.schemas.js';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface CachedTokenPayload {
  token: string;
  obtainedAtMs: number;
}

/**
 * R-CT-02: Gestión de `POST /cliente/token` con caché en Redis + lock single-flight
 * y deduplicación en memoria para evitar ráfagas de autenticación o errores 429.
 */
export class CtTokenProvider {
  private static readonly CACHE_KEY = 'ct:auth:jwt_token';
  private static readonly LOCK_KEY = 'ct:auth:jwt_refresh_lock';
  private inFlightPromise: Promise<string> | null = null;

  constructor(
    private readonly config: CtConfig,
    private readonly cache: DistributedCachePort,
    private readonly fetcher: FetchLike,
    private readonly dispatcher?: Dispatcher,
    private readonly logger?: ScopedLoggerPort,
    private readonly now: () => number = () => Date.now(),
  ) {}

  public async getAuthToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh) {
      const cachedRaw = await this.cache.get(CtTokenProvider.CACHE_KEY);
      if (cachedRaw) {
        try {
          const parsed = JSON.parse(cachedRaw) as CachedTokenPayload;
          if (parsed.token) {
            return parsed.token;
          }
        } catch {
          // Cache corrupta: continuar a refresco
        }
      }
    } else {
      await this.cache.del(CtTokenProvider.CACHE_KEY);
    }

    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    this.inFlightPromise = this.acquireAndRefreshToken(forceRefresh).finally(() => {
      this.inFlightPromise = null;
    });
    return this.inFlightPromise;
  }

  public async invalidateToken(): Promise<void> {
    await this.cache.del(CtTokenProvider.CACHE_KEY);
  }

  private async acquireAndRefreshToken(forceRefresh: boolean): Promise<string> {
    const lockToken = await this.cache.acquireLock(CtTokenProvider.LOCK_KEY, 10_000);
    if (!lockToken) {
      // Otro worker está renovando: esperar brevemente y leer caché
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const cachedRaw = await this.cache.get(CtTokenProvider.CACHE_KEY);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw) as CachedTokenPayload;
          if (parsed.token) return parsed.token;
        }
      }
      return this.requestNewTokenFromCt();
    }

    try {
      if (!forceRefresh) {
        const recheck = await this.cache.get(CtTokenProvider.CACHE_KEY);
        if (recheck) {
          const parsed = JSON.parse(recheck) as CachedTokenPayload;
          if (parsed.token) return parsed.token;
        }
      }
      return await this.requestNewTokenFromCt();
    } finally {
      await this.cache.releaseLock(CtTokenProvider.LOCK_KEY, lockToken);
    }
  }

  private async requestNewTokenFromCt(): Promise<string> {
    const url = `${this.config.CT_BASE_URL}/cliente/token`;
    const init: RequestInit & { dispatcher?: Dispatcher } = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        email: this.config.CT_EMAIL,
        cliente: this.config.CT_CLIENTE,
        rfc: this.config.CT_RFC,
      }),
      signal: AbortSignal.timeout(this.config.CT_ORDER_TIMEOUT_MS),
    };
    if (this.dispatcher) {
      init.dispatcher = this.dispatcher;
    }

    const res = await this.fetcher(url, init);
    const bodyText = await res.text();
    let jsonBody: unknown = null;
    try {
      jsonBody = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      jsonBody = null;
    }

    if (!res.ok) {
      const errParsed = CtErrorResponseSchema.safeParse(jsonBody);
      const retryable = res.status === 503 || res.status === 429 || res.status >= 500;
      throw new SupplierIntegrationError({
        supplierId: 'ct-online',
        code: errParsed.success ? `CT_AUTH_${errParsed.data.errorCode}` : `CT_AUTH_HTTP_${res.status}`,
        message: errParsed.success
          ? `${errParsed.data.errorMessage} (${errParsed.data.errorReference})`
          : `Error HTTP ${res.status} obteniendo token CT`,
        retryable,
        upstreamStatus: res.status,
      });
    }

    const tokenParsed = CtTokenResponseSchema.safeParse(jsonBody);
    if (!tokenParsed.success) {
      throw new SupplierIntegrationError({
        supplierId: 'ct-online',
        code: 'CT_TOKEN_SCHEMA_INVALID',
        message: 'Respuesta de POST /cliente/token no coincide con contrato API-CONNECT 1.0.11',
        retryable: false,
        upstreamStatus: res.status,
      });
    }

    const effectiveTtl = Math.max(
      60,
      this.config.CT_TOKEN_TTL_SECONDS - this.config.CT_TOKEN_REFRESH_MARGIN_SECONDS,
    );
    await this.cache.set(
      CtTokenProvider.CACHE_KEY,
      JSON.stringify({
        token: tokenParsed.data.token,
        obtainedAtMs: this.now(),
      } satisfies CachedTokenPayload),
      effectiveTtl,
    );

    this.logger?.info('Token JWT de CT-Connect renovado correctamente', {
      ttlSeconds: effectiveTtl,
    });

    return tokenParsed.data.token;
  }
}
