import crypto from 'node:crypto';
import type { DistributedCachePort } from '@pc-tienda/dropshipping';

export interface RedisCommandClient {
  get(key: string): Promise<string | null>;
  set: {
    (key: string, value: string, expiryMode: 'EX', seconds: number): Promise<string | null>;
    (key: string, value: string, pxMode: 'PX', ttlMs: number, condition: 'NX'): Promise<string | null>;
  };
  del(...keys: string[]): Promise<number>;
  eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>;
}

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

/**
 * Implementación de DistributedCachePort sobre Redis (`ioredis`) para tokens JWT de CT,
 * locks single-flight atómicos, circuit breaker y caché corta de live-check.
 */
export class RedisDistributedCache implements DistributedCachePort {
  constructor(private readonly redis: RedisCommandClient) {}

  public async get(key: string): Promise<string | null> {
    return this.redis.get(key);
  }

  public async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    const safeTtl = Math.max(1, Math.floor(ttlSeconds));
    await this.redis.set(key, value, 'EX', safeTtl);
  }

  public async del(key: string): Promise<void> {
    await this.redis.del(key);
  }

  public async acquireLock(key: string, ttlMs: number): Promise<string | null> {
    const token = crypto.randomUUID();
    const safeTtlMs = Math.max(100, Math.floor(ttlMs));
    const res = await this.redis.set(key, token, 'PX', safeTtlMs, 'NX');
    return res === 'OK' ? token : null;
  }

  public async releaseLock(key: string, lockToken: string): Promise<void> {
    await this.redis.eval(RELEASE_LOCK_LUA, 1, key, lockToken);
  }
}
