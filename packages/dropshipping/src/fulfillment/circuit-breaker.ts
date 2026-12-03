import { CircuitBreakerOpenError } from '../contracts/errors.js';
import type { DistributedCachePort, OutboxPublisherPort, ScopedLoggerPort } from '../ports/runtime-ports.js';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitHealthSnapshot {
  supplierId: string;
  state: CircuitState;
  totalCallsInWindow: number;
  failedCallsInWindow: number;
  errorRateBps: number;
  openedAtIso: string | null;
  nextAttemptAtIso: string | null;
}

interface StoredCircuitState {
  state: CircuitState;
  openedAtMs: number | null;
  events: Array<{ tsMs: number; ok: boolean }>;
}

export interface CircuitBreakerOptions {
  errorThresholdBps: number; // default 1500 (15%)
  windowMinutes: number; // default 30
  cooldownSeconds: number; // default 120
  minSamplesBeforeTrip: number; // evita abrir por 1 fallo aislado al arranque
  consecutiveFailuresToTrip: number; // ej. 3 errores 503 seguidos abren inmediato
  now?: (() => number) | undefined;
}

/**
 * R-DROP-08: Circuit Breaker automático por proveedor respaldado en cache distribuida (Redis).
 */
export class DropshipCircuitBreaker {
  private readonly options: Required<Omit<CircuitBreakerOptions, 'now'>> & { now: () => number };

  constructor(
    private readonly cache: DistributedCachePort,
    private readonly outbox?: OutboxPublisherPort,
    private readonly logger?: ScopedLoggerPort,
    options?: Partial<CircuitBreakerOptions>,
  ) {
    this.options = {
      errorThresholdBps: options?.errorThresholdBps ?? 1500,
      windowMinutes: options?.windowMinutes ?? 30,
      cooldownSeconds: options?.cooldownSeconds ?? 120,
      minSamplesBeforeTrip: options?.minSamplesBeforeTrip ?? 5,
      consecutiveFailuresToTrip: options?.consecutiveFailuresToTrip ?? 3,
      now: options?.now ?? (() => Date.now()),
    };
  }

  private key(supplierId: string): string {
    return `dropship:circuit:${supplierId}`;
  }

  private async load(supplierId: string): Promise<StoredCircuitState> {
    const raw = await this.cache.get(this.key(supplierId));
    if (!raw) {
      return { state: 'CLOSED', openedAtMs: null, events: [] };
    }
    try {
      const parsed = JSON.parse(raw) as StoredCircuitState;
      return {
        state: parsed.state ?? 'CLOSED',
        openedAtMs: parsed.openedAtMs ?? null,
        events: Array.isArray(parsed.events) ? parsed.events : [],
      };
    } catch {
      return { state: 'CLOSED', openedAtMs: null, events: [] };
    }
  }

  private async save(supplierId: string, state: StoredCircuitState): Promise<void> {
    const ttlSeconds = Math.max(this.options.windowMinutes * 60, this.options.cooldownSeconds * 2);
    await this.cache.set(this.key(supplierId), JSON.stringify(state), ttlSeconds);
  }

  private pruneWindow(events: Array<{ tsMs: number; ok: boolean }>, nowMs: number) {
    const cutoff = nowMs - this.options.windowMinutes * 60_000;
    return events.filter((e) => e.tsMs >= cutoff);
  }

  public async getHealthSnapshot(supplierId: string): Promise<CircuitHealthSnapshot> {
    const nowMs = this.options.now();
    const stored = await this.load(supplierId);
    const events = this.pruneWindow(stored.events, nowMs);

    let effectiveState = stored.state;
    if (
      effectiveState === 'OPEN' &&
      stored.openedAtMs !== null &&
      nowMs - stored.openedAtMs >= this.options.cooldownSeconds * 1000
    ) {
      effectiveState = 'HALF_OPEN';
    }

    const total = events.length;
    const failed = events.filter((e) => !e.ok).length;
    const errorRateBps = total > 0 ? Math.round((failed * 10_000) / total) : 0;

    return {
      supplierId,
      state: effectiveState,
      totalCallsInWindow: total,
      failedCallsInWindow: failed,
      errorRateBps,
      openedAtIso: stored.openedAtMs !== null ? new Date(stored.openedAtMs).toISOString() : null,
      nextAttemptAtIso:
        stored.openedAtMs !== null
          ? new Date(stored.openedAtMs + this.options.cooldownSeconds * 1000).toISOString()
          : null,
    };
  }

  public async isCallAllowed(supplierId: string): Promise<boolean> {
    const snapshot = await this.getHealthSnapshot(supplierId);
    return snapshot.state !== 'OPEN';
  }

  public async assertCallAllowed(supplierId: string, correlationId?: string): Promise<void> {
    const allowed = await this.isCallAllowed(supplierId);
    if (!allowed) {
      throw new CircuitBreakerOpenError(
        supplierId,
        `Proveedor ${supplierId} aislado temporalmente por Circuit Breaker`,
        correlationId,
      );
    }
  }

  public async recordSuccess(supplierId: string): Promise<void> {
    const nowMs = this.options.now();
    const stored = await this.load(supplierId);
    const events = this.pruneWindow(stored.events, nowMs);
    events.push({ tsMs: nowMs, ok: true });

    await this.save(supplierId, {
      state: 'CLOSED',
      openedAtMs: null,
      events,
    });
  }

  public async recordFailure(
    supplierId: string,
    reason: string,
    correlationId = 'system-circuit-breaker',
    forceTrip = false,
  ): Promise<CircuitState> {
    const nowMs = this.options.now();
    const stored = await this.load(supplierId);
    const events = this.pruneWindow(stored.events, nowMs);
    events.push({ tsMs: nowMs, ok: false });

    const total = events.length;
    const failed = events.filter((e) => !e.ok).length;
    const errorRateBps = total > 0 ? Math.round((failed * 10_000) / total) : 0;

    const tail = events.slice(-this.options.consecutiveFailuresToTrip);
    const consecutiveFailures =
      tail.length >= this.options.consecutiveFailuresToTrip && tail.every((e) => !e.ok);

    const exceededWindowThreshold =
      total >= this.options.minSamplesBeforeTrip && errorRateBps > this.options.errorThresholdBps;

    const shouldOpen = forceTrip || stored.state === 'HALF_OPEN' || consecutiveFailures || exceededWindowThreshold;

    const nextState: CircuitState = shouldOpen ? 'OPEN' : 'CLOSED';
    const openedAtMs = shouldOpen ? nowMs : stored.openedAtMs;

    await this.save(supplierId, {
      state: nextState,
      openedAtMs,
      events,
    });

    if (shouldOpen && stored.state !== 'OPEN') {
      this.logger?.warn(`Circuit breaker ABIERTO para proveedor ${supplierId}`, {
        supplierId,
        reason,
        errorRateBps,
        total,
        failed,
      });
      await this.outbox?.publishEvent({
        topic: 'SUPPLIER_CIRCUIT_OPENED',
        correlationId,
        payload: {
          supplierId,
          reason,
          errorRateBps,
          totalCallsInWindow: total,
          failedCallsInWindow: failed,
        },
      });
    }

    return nextState;
  }
}
