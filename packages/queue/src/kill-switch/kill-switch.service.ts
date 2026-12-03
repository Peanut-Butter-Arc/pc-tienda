import {
  KillSwitchActiveError,
  ValidationError,
  type KillSwitchSnapshot,
} from '@repo/contracts';
import type {
  KillSwitchCachePort,
  KillSwitchStorePort,
  QueueAuditPort,
} from '../ports/queue-ports.js';

export const MAX_KILL_SWITCH_CACHE_TTL_MS = 5000;

export const KILL_SWITCH_FLAG_KEYS = {
  DROPSHIPPING_ENABLED: 'dropshipping.enabled',
  SUPPLIER_PREFIX: 'supplier.',
  CATEGORY_PREFIX: 'category.',
} as const;

export function supplierFlagKey(supplierId: string): string {
  return `${KILL_SWITCH_FLAG_KEYS.SUPPLIER_PREFIX}${supplierId}.enabled`;
}

export function categoryFlagKey(category: string): string {
  return `${KILL_SWITCH_FLAG_KEYS.CATEGORY_PREFIX}${category.toUpperCase()}.enabled`;
}

export interface KillSwitchManagerOptions {
  store: KillSwitchStorePort;
  cache?: KillSwitchCachePort | undefined;
  audit?: QueueAuditPort | undefined;
  /** R-OPS-03: TTL máximo estricto de 5000 ms (5 segundos). */
  cacheTtlMs?: number | undefined;
  nowMs?: (() => number) | undefined;
}

interface L1CacheEntry {
  enabled: boolean;
  expiresAtMs: number;
}

/**
 * R-OPS-03: Gestor de Kill-Switch operativo instantáneo (< 5s).
 * Compatible estructuralmente con `KillSwitchPort` de `@pc-tienda/dropshipping`.
 */
export class KillSwitchManager {
  private readonly cacheTtlMs: number;
  private readonly cacheTtlSeconds: number;
  private readonly nowMs: () => number;
  private readonly l1Cache = new Map<string, L1CacheEntry>();

  constructor(private readonly options: KillSwitchManagerOptions) {
    const ttlMs = options.cacheTtlMs ?? MAX_KILL_SWITCH_CACHE_TTL_MS;
    if (!Number.isFinite(ttlMs) || ttlMs < 0 || ttlMs > MAX_KILL_SWITCH_CACHE_TTL_MS) {
      throw new ValidationError(
        `R-OPS-03: El TTL de caché de Kill-Switch no puede exceder ${MAX_KILL_SWITCH_CACHE_TTL_MS}ms`,
        { cacheTtlMs: ttlMs },
      );
    }
    this.cacheTtlMs = ttlMs;
    this.cacheTtlSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  public async isDropshippingEnabled(): Promise<boolean> {
    return this.readBooleanFlag(KILL_SWITCH_FLAG_KEYS.DROPSHIPPING_ENABLED, true);
  }

  public async isSupplierEnabled(supplierId: string): Promise<boolean> {
    const globalEnabled = await this.isDropshippingEnabled();
    if (!globalEnabled) return false;
    return this.readBooleanFlag(supplierFlagKey(supplierId), true);
  }

  public async isCategoryEnabled(category: string): Promise<boolean> {
    return this.readBooleanFlag(categoryFlagKey(category), true);
  }

  public async assertDropshippingAllowed(correlationId?: string): Promise<void> {
    if (!(await this.isDropshippingEnabled())) {
      throw new KillSwitchActiveError('global_dropshipping', undefined, correlationId);
    }
  }

  public async assertSupplierAllowed(supplierId: string, correlationId?: string): Promise<void> {
    await this.assertDropshippingAllowed(correlationId);
    if (!(await this.readBooleanFlag(supplierFlagKey(supplierId), true))) {
      throw new KillSwitchActiveError(`supplier:${supplierId}`, undefined, correlationId);
    }
  }

  public async assertCategoryAllowed(category: string, correlationId?: string): Promise<void> {
    if (!(await this.isCategoryEnabled(category))) {
      throw new KillSwitchActiveError(`category:${category}`, undefined, correlationId);
    }
  }

  public async setDropshippingEnabled(
    enabled: boolean,
    actorId: string,
    correlationId: string,
    reason?: string,
  ): Promise<void> {
    await this.writeBooleanFlag(
      KILL_SWITCH_FLAG_KEYS.DROPSHIPPING_ENABLED,
      enabled,
      actorId,
      correlationId,
      reason,
    );
  }

  public async setSupplierEnabled(
    supplierId: string,
    enabled: boolean,
    actorId: string,
    correlationId: string,
    reason?: string,
  ): Promise<void> {
    await this.writeBooleanFlag(
      supplierFlagKey(supplierId),
      enabled,
      actorId,
      correlationId,
      reason,
    );
  }

  public async setCategoryEnabled(
    category: string,
    enabled: boolean,
    actorId: string,
    correlationId: string,
    reason?: string,
  ): Promise<void> {
    await this.writeBooleanFlag(
      categoryFlagKey(category),
      enabled,
      actorId,
      correlationId,
      reason,
    );
  }

  public async getSnapshot(): Promise<KillSwitchSnapshot> {
    const dropshippingEnabled = await this.readBooleanFlag(
      KILL_SWITCH_FLAG_KEYS.DROPSHIPPING_ENABLED,
      true,
    );
    const supplierFlags = await this.options.store.listFlagsByPrefix(
      KILL_SWITCH_FLAG_KEYS.SUPPLIER_PREFIX,
    );
    const categoryFlags = await this.options.store.listFlagsByPrefix(
      KILL_SWITCH_FLAG_KEYS.CATEGORY_PREFIX,
    );

    const disabledSuppliers = supplierFlags
      .filter((f) => f.flagValue['enabled'] === false)
      .map((f) =>
        f.flagKey
          .slice(KILL_SWITCH_FLAG_KEYS.SUPPLIER_PREFIX.length)
          .replace(/\.enabled$/, ''),
      );

    const disabledCategories = categoryFlags
      .filter((f) => f.flagValue['enabled'] === false)
      .map((f) =>
        f.flagKey
          .slice(KILL_SWITCH_FLAG_KEYS.CATEGORY_PREFIX.length)
          .replace(/\.enabled$/, ''),
      );

    return {
      dropshippingEnabled,
      disabledSuppliers,
      disabledCategories,
      updatedAt: new Date(this.nowMs()).toISOString(),
    };
  }

  public invalidateCache(flagKey?: string): void {
    if (flagKey) {
      this.l1Cache.delete(flagKey);
      return;
    }
    this.l1Cache.clear();
  }

  private cacheKey(flagKey: string): string {
    return `runtime:kill-switch:${flagKey}`;
  }

  private async readBooleanFlag(flagKey: string, defaultValue: boolean): Promise<boolean> {
    const now = this.nowMs();
    if (this.cacheTtlMs > 0) {
      const l1 = this.l1Cache.get(flagKey);
      if (l1 && now < l1.expiresAtMs) {
        return l1.enabled;
      }

      if (this.options.cache) {
        const l2Raw = await this.options.cache.get(this.cacheKey(flagKey));
        if (l2Raw !== null) {
          try {
            const parsed = JSON.parse(l2Raw) as { enabled?: unknown };
            if (typeof parsed.enabled === 'boolean') {
              this.l1Cache.set(flagKey, {
                enabled: parsed.enabled,
                expiresAtMs: now + this.cacheTtlMs,
              });
              return parsed.enabled;
            }
          } catch {
            // Ignorar valor corrupto en cache y consultar fuente autoritativa
          }
        }
      }
    }

    const row = await this.options.store.getFlag(flagKey);
    const enabled =
      row && typeof row.flagValue['enabled'] === 'boolean'
        ? row.flagValue['enabled']
        : defaultValue;

    if (this.cacheTtlMs > 0) {
      this.l1Cache.set(flagKey, {
        enabled,
        expiresAtMs: now + this.cacheTtlMs,
      });
      if (this.options.cache) {
        await this.options.cache.set(
          this.cacheKey(flagKey),
          JSON.stringify({ enabled }),
          this.cacheTtlSeconds,
        );
      }
    }

    return enabled;
  }

  private async writeBooleanFlag(
    flagKey: string,
    enabled: boolean,
    actorId: string,
    correlationId: string,
    reason?: string,
  ): Promise<void> {
    const previous = await this.options.store.getFlag(flagKey);
    const nextPayload: Record<string, unknown> = {
      enabled,
      ...(reason ? { reason } : {}),
    };

    await this.options.store.upsertFlag(flagKey, nextPayload, actorId);

    if (this.cacheTtlMs > 0) {
      this.l1Cache.set(flagKey, {
        enabled,
        expiresAtMs: this.nowMs() + this.cacheTtlMs,
      });
    } else {
      this.l1Cache.delete(flagKey);
    }

    if (this.options.cache) {
      await this.options.cache.set(
        this.cacheKey(flagKey),
        JSON.stringify({ enabled }),
        this.cacheTtlSeconds,
      );
    }

    if (this.options.audit) {
      await this.options.audit.writeAuditLog({
        actorId,
        actorRole: 'admin',
        action: 'KILL_SWITCH_UPDATED',
        entityType: 'system_runtime_flags',
        entityId: flagKey,
        beforeState: previous ? previous.flagValue : null,
        afterState: nextPayload,
        correlationId,
      });
    }
  }
}
