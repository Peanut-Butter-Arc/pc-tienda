import { ValidationError } from '@repo/contracts';

/**
 * R-OPS-02 / Módulo 6:
 * Escalonamiento oficial de reintentos: 1m, 5m, 15m, 1h (5 intentos totales antes de DLQ).
 */
export const MODULE6_RETRY_DELAYS_MS = [
  60_000,    // Intento 1 -> 1 minuto
  300_000,   // Intento 2 -> 5 minutos
  900_000,   // Intento 3 -> 15 minutos
  3_600_000, // Intento 4 -> 1 hora
] as const;

export const DEFAULT_MAX_ATTEMPTS = 5;

export interface RetryPolicyConfig {
  delaysMs: readonly number[];
  maxAttempts: number;
  jitterRatio: number;
  maxJitterMs: number;
  randomFn?: (() => number) | undefined;
}

export const DEFAULT_RETRY_POLICY: RetryPolicyConfig = {
  delaysMs: MODULE6_RETRY_DELAYS_MS,
  maxAttempts: DEFAULT_MAX_ATTEMPTS,
  jitterRatio: 0.15,
  maxJitterMs: 30_000,
};

/**
 * Calcula el retraso en ms para el reintento `attemptsMade` (1-indexed)
 * aplicando escalonamiento 1m -> 5m -> 15m -> 1h + jitter aleatorio acotado.
 */
export function calculateStaggeredRetryDelayMs(
  attemptsMade: number,
  config: Partial<RetryPolicyConfig> = {},
): number {
  const delays = config.delaysMs ?? DEFAULT_RETRY_POLICY.delaysMs;
  if (delays.length === 0) {
    throw new ValidationError('delaysMs debe contener al menos 1 intervalo');
  }

  const jitterRatio = config.jitterRatio ?? DEFAULT_RETRY_POLICY.jitterRatio;
  const maxJitterMs = config.maxJitterMs ?? DEFAULT_RETRY_POLICY.maxJitterMs;
  const randomFn = config.randomFn ?? Math.random;

  const index = Math.min(Math.max(1, Math.floor(attemptsMade)) - 1, delays.length - 1);
  const baseMs = delays[index] ?? 3_600_000;

  if (jitterRatio <= 0 || maxJitterMs <= 0) {
    return baseMs;
  }

  const maxBoundedJitter = Math.min(maxJitterMs, Math.floor(baseMs * jitterRatio));
  const jitter = Math.floor(Math.max(0, Math.min(0.999999, randomFn())) * maxBoundedJitter);
  return baseMs + jitter;
}

export function calculateStaggeredRetryDelaySeconds(
  attemptsMade: number,
  config: Partial<RetryPolicyConfig> = {},
): number {
  return Math.max(1, Math.ceil(calculateStaggeredRetryDelayMs(attemptsMade, config) / 1000));
}

export function createModule6BullMqBackoffStrategy(
  config: Partial<RetryPolicyConfig> = {},
): (attemptsMade: number) => number {
  return (attemptsMade: number) => calculateStaggeredRetryDelayMs(attemptsMade, config);
}
