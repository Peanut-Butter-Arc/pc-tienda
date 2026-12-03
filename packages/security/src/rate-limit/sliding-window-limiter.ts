import { randomUUID } from 'node:crypto';
import { Redis } from '@upstash/redis';
import { RateLimitExceededError, type RateLimitResult } from '../contracts/index.js';

export type RateLimitPolicyName =
  | 'AUTH_LOGIN'
  | 'CHECKOUT_PREPARE'
  | 'REPAIR_QUOTE_OTP'
  | 'PUBLIC_CATALOG';

export interface RateLimitPolicyConfig {
  limit: number;
  windowMs: number;
}

export const RATE_LIMIT_POLICIES: Record<RateLimitPolicyName, RateLimitPolicyConfig> = {
  AUTH_LOGIN: { limit: 10, windowMs: 60_000 },
  CHECKOUT_PREPARE: { limit: 20, windowMs: 60_000 },
  REPAIR_QUOTE_OTP: { limit: 5, windowMs: 300_000 },
  PUBLIC_CATALOG: { limit: 120, windowMs: 60_000 },
};

export interface RateLimitStore {
  consumeSlidingWindow(
    namespacedKey: string,
    limit: number,
    windowMs: number,
    nowMs: number
  ): Promise<RateLimitResult>;
}

export class InMemorySlidingWindowStore implements RateLimitStore {
  private readonly buckets = new Map<string, number[]>();

  async consumeSlidingWindow(
    namespacedKey: string,
    limit: number,
    windowMs: number,
    nowMs: number
  ): Promise<RateLimitResult> {
    const windowStart = nowMs - windowMs;
    const existing = this.buckets.get(namespacedKey) ?? [];
    const active = existing.filter((ts) => ts > windowStart);

    if (active.length >= limit) {
      this.buckets.set(namespacedKey, active);
      const oldest = active[0] ?? nowMs;
      const resetAtEpochMs = oldest + windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAtEpochMs - nowMs) / 1000));
      return {
        allowed: false,
        limit,
        remaining: 0,
        resetAtEpochMs,
        retryAfterSeconds,
      };
    }

    active.push(nowMs);
    this.buckets.set(namespacedKey, active);
    const oldest = active[0] ?? nowMs;
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - active.length),
      resetAtEpochMs: oldest + windowMs,
      retryAfterSeconds: 0,
    };
  }
}

export class UpstashRedisRateLimitStore implements RateLimitStore {
  private readonly redis: Redis;

  constructor(config?: { url?: string; token?: string; client?: Redis }) {
    if (config?.client) {
      this.redis = config.client;
      return;
    }
    const url = config?.url ?? process.env['UPSTASH_REDIS_REST_URL'];
    const token = config?.token ?? process.env['UPSTASH_REDIS_REST_TOKEN'];
    if (!url || !token) {
      throw new Error(
        'UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN son requeridos para UpstashRedisRateLimitStore'
      );
    }
    this.redis = new Redis({ url, token });
  }

  async consumeSlidingWindow(
    namespacedKey: string,
    limit: number,
    windowMs: number,
    nowMs: number
  ): Promise<RateLimitResult> {
    const windowStart = nowMs - windowMs;
    const member = `${nowMs}:${randomUUID()}`;

    const pipeline = this.redis.pipeline();
    pipeline.zremrangebyscore(namespacedKey, 0, windowStart);
    pipeline.zcard(namespacedKey);
    const preResults = await pipeline.exec<[number, number]>();
    const currentCount = Number(preResults[1] ?? 0);

    if (currentCount >= limit) {
      const oldestRows = await this.redis.zrange<string[]>(namespacedKey, 0, 0, {
        withScores: true,
      });
      const oldestScore = oldestRows.length >= 2 ? Number(oldestRows[1]) : nowMs;
      const resetAtEpochMs = Number.isFinite(oldestScore) ? oldestScore + windowMs : nowMs + windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAtEpochMs - nowMs) / 1000));
      return {
        allowed: false,
        limit,
        remaining: 0,
        resetAtEpochMs,
        retryAfterSeconds,
      };
    }

    const writePipeline = this.redis.pipeline();
    writePipeline.zadd(namespacedKey, { score: nowMs, member });
    writePipeline.pexpire(namespacedKey, windowMs);
    await writePipeline.exec();

    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - (currentCount + 1)),
      resetAtEpochMs: nowMs + windowMs,
      retryAfterSeconds: 0,
    };
  }
}

const defaultInMemoryStore = new InMemorySlidingWindowStore();
let cachedUpstashStore: RateLimitStore | null = null;

/**
 * Wrapper híbrido para Upstash Redis con respaldo configurable en memoria cuando
 * Redis no es alcanzable en desarrollo/sandbox (en producción estricta propaga el error).
 */
export class HybridRateLimitStore implements RateLimitStore {
  constructor(
    private readonly primary: RateLimitStore,
    private readonly fallback: RateLimitStore = defaultInMemoryStore,
    private readonly allowFallback = process.env['SANDBOX_MODE'] !== 'false' ||
      process.env['NODE_ENV'] !== 'production'
  ) {}

  async consumeSlidingWindow(
    namespacedKey: string,
    limit: number,
    windowMs: number,
    nowMs: number
  ): Promise<RateLimitResult> {
    try {
      return await this.primary.consumeSlidingWindow(namespacedKey, limit, windowMs, nowMs);
    } catch (err) {
      if (!this.allowFallback) {
        throw err;
      }
      return this.fallback.consumeSlidingWindow(namespacedKey, limit, windowMs, nowMs);
    }
  }
}

export function resolveRateLimitStore(explicitStore?: RateLimitStore): RateLimitStore {
  if (explicitStore) {
    return explicitStore;
  }
  const hasUpstashEnv =
    Boolean(process.env['UPSTASH_REDIS_REST_URL']) &&
    Boolean(process.env['UPSTASH_REDIS_REST_TOKEN']);

  if (hasUpstashEnv) {
    if (!cachedUpstashStore) {
      cachedUpstashStore = new HybridRateLimitStore(new UpstashRedisRateLimitStore());
    }
    return cachedUpstashStore;
  }

  return defaultInMemoryStore;
}

export async function enforceRateLimit(
  key: string,
  policy: RateLimitPolicyName,
  options?: { store?: RateLimitStore; nowMs?: number }
): Promise<RateLimitResult> {
  const cfg = RATE_LIMIT_POLICIES[policy];
  const store = resolveRateLimitStore(options?.store);
  const nowMs = options?.nowMs ?? Date.now();
  const namespacedKey = `rl:${policy}:${key}`;

  const result = await store.consumeSlidingWindow(namespacedKey, cfg.limit, cfg.windowMs, nowMs);
  if (!result.allowed) {
    throw new RateLimitExceededError(
      `Límite de peticiones excedido para ${policy}; reintenta en ${result.retryAfterSeconds}s`,
      result.retryAfterSeconds,
      { policy, key }
    );
  }
  return result;
}
