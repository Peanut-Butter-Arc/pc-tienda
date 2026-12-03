import { z } from 'zod';
import { toMoneyCents } from '../contracts/money.js';
import type { DropshippingBusinessConfig } from '../ports/runtime-ports.js';

const DropshipEnvSchema = z.object({
  STORE_BASE_ZIP: z.string().regex(/^\d{5}$/).default('83000'),
  STORE_PREFERRED_CT_WAREHOUSE: z.string().min(2).default('01A'),
  DROPSHIP_DEFAULT_STOCK_BUFFER: z.coerce.number().int().nonnegative().default(2),
  DROPSHIP_HIGH_RISK_STOCK_BUFFER: z.coerce.number().int().nonnegative().default(3),
  DROPSHIP_MIN_MARGIN_BPS: z.coerce.number().int().nonnegative().default(800),
  DROPSHIP_TARGET_MARGIN_BPS: z.coerce.number().int().nonnegative().default(1500),
  DROPSHIP_RMA_RESERVE_BPS: z.coerce.number().int().nonnegative().default(200),
  DROPSHIP_PAYMENT_FEE_BPS: z.coerce.number().int().nonnegative().default(360),
  DROPSHIP_PAYMENT_FIXED_FEE_CENTS: z.coerce.number().int().nonnegative().default(300),
  DROPSHIP_TAX_BPS: z.coerce.number().int().nonnegative().default(1600),
  CT_FX_SPREAD_BPS: z.coerce.number().int().nonnegative().default(150),
  DROPSHIP_LIVE_CHECK_MAX_AGE_MINUTES: z.coerce.number().int().positive().default(10),
  DROPSHIP_LIVE_CHECK_TIMEOUT_MS: z.coerce.number().int().positive().default(2500),
  DROPSHIP_CIRCUIT_ERROR_THRESHOLD_BPS: z.coerce.number().int().positive().default(1500),
  DROPSHIP_CIRCUIT_WINDOW_MINUTES: z.coerce.number().int().positive().default(30),
  DROPSHIP_CIRCUIT_COOLDOWN_SECONDS: z.coerce.number().int().positive().default(120),
  DROPSHIP_MAX_DISPATCH_ATTEMPTS: z.coerce.number().int().positive().default(5),
});

export function loadDropshippingBusinessConfig(
  env: Record<string, string | undefined> = process.env,
): DropshippingBusinessConfig {
  const parsed = DropshipEnvSchema.parse({
    STORE_BASE_ZIP: env.STORE_BASE_ZIP || undefined,
    STORE_PREFERRED_CT_WAREHOUSE: env.STORE_PREFERRED_CT_WAREHOUSE || undefined,
    DROPSHIP_DEFAULT_STOCK_BUFFER: env.DROPSHIP_DEFAULT_STOCK_BUFFER || undefined,
    DROPSHIP_HIGH_RISK_STOCK_BUFFER: env.DROPSHIP_HIGH_RISK_STOCK_BUFFER || undefined,
    DROPSHIP_MIN_MARGIN_BPS: env.DROPSHIP_MIN_MARGIN_BPS || undefined,
    DROPSHIP_TARGET_MARGIN_BPS: env.DROPSHIP_TARGET_MARGIN_BPS || undefined,
    DROPSHIP_RMA_RESERVE_BPS: env.DROPSHIP_RMA_RESERVE_BPS || undefined,
    DROPSHIP_PAYMENT_FEE_BPS: env.DROPSHIP_PAYMENT_FEE_BPS || undefined,
    DROPSHIP_PAYMENT_FIXED_FEE_CENTS: env.DROPSHIP_PAYMENT_FIXED_FEE_CENTS || undefined,
    DROPSHIP_TAX_BPS: env.DROPSHIP_TAX_BPS || undefined,
    CT_FX_SPREAD_BPS: env.CT_FX_SPREAD_BPS || undefined,
    DROPSHIP_LIVE_CHECK_MAX_AGE_MINUTES: env.DROPSHIP_LIVE_CHECK_MAX_AGE_MINUTES || undefined,
    DROPSHIP_LIVE_CHECK_TIMEOUT_MS: env.DROPSHIP_LIVE_CHECK_TIMEOUT_MS || undefined,
    DROPSHIP_CIRCUIT_ERROR_THRESHOLD_BPS: env.DROPSHIP_CIRCUIT_ERROR_THRESHOLD_BPS || undefined,
    DROPSHIP_CIRCUIT_WINDOW_MINUTES: env.DROPSHIP_CIRCUIT_WINDOW_MINUTES || undefined,
    DROPSHIP_CIRCUIT_COOLDOWN_SECONDS: env.DROPSHIP_CIRCUIT_COOLDOWN_SECONDS || undefined,
    DROPSHIP_MAX_DISPATCH_ATTEMPTS: env.DROPSHIP_MAX_DISPATCH_ATTEMPTS || undefined,
  });

  return {
    storeBaseZip: parsed.STORE_BASE_ZIP,
    preferredCtWarehouse: parsed.STORE_PREFERRED_CT_WAREHOUSE,
    defaultStockBuffer: parsed.DROPSHIP_DEFAULT_STOCK_BUFFER,
    highRiskStockBuffer: parsed.DROPSHIP_HIGH_RISK_STOCK_BUFFER,
    minMarginBps: parsed.DROPSHIP_MIN_MARGIN_BPS,
    targetMarginBps: parsed.DROPSHIP_TARGET_MARGIN_BPS,
    rmaReserveBps: parsed.DROPSHIP_RMA_RESERVE_BPS,
    paymentFeeBps: parsed.DROPSHIP_PAYMENT_FEE_BPS,
    paymentFixedFeeCents: toMoneyCents(parsed.DROPSHIP_PAYMENT_FIXED_FEE_CENTS, 'MXN'),
    taxBps: parsed.DROPSHIP_TAX_BPS,
    fxSpreadBps: parsed.CT_FX_SPREAD_BPS,
    liveCheckMaxAgeMinutes: parsed.DROPSHIP_LIVE_CHECK_MAX_AGE_MINUTES,
    liveCheckTimeoutMs: parsed.DROPSHIP_LIVE_CHECK_TIMEOUT_MS,
    circuitErrorThresholdBps: parsed.DROPSHIP_CIRCUIT_ERROR_THRESHOLD_BPS,
    circuitWindowMinutes: parsed.DROPSHIP_CIRCUIT_WINDOW_MINUTES,
    circuitCooldownSeconds: parsed.DROPSHIP_CIRCUIT_COOLDOWN_SECONDS,
    maxDispatchAttempts: parsed.DROPSHIP_MAX_DISPATCH_ATTEMPTS,
  };
}
