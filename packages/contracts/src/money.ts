import { z } from 'zod';

/**
 * Monedas soportadas en contratos del sistema.
 * El storefront opera en MXN; los mayoristas (ej. CT Internacional) pueden cotizar en USD o MXN.
 */
export const CurrencyISOSchema = z.enum(['MXN', 'USD']);
export type CurrencyISO = z.infer<typeof CurrencyISOSchema>;

/**
 * Moneda operativa obligatoria del storefront y cobros al cliente (México).
 */
export const StorefrontCurrencySchema = z.literal('MXN');
export type StorefrontCurrency = z.infer<typeof StorefrontCurrencySchema>;

/**
 * R-ARCH-01: Tipo nominal entero en centavos (unidad mínima monetaria).
 * Prohibido transportar o calcular dinero en punto flotante.
 */
export type MoneyCents = number & { readonly __brand: 'MoneyCents' };
export type SignedMoneyCents = number & { readonly __brand: 'SignedMoneyCents' };

export const MoneyCentsSchema = z
  .number()
  .int('R-ARCH-01: El monto debe ser un entero exacto en centavos')
  .min(0, 'El monto en centavos no puede ser negativo')
  .refine((val) => Number.isSafeInteger(val), 'El monto debe ser un entero seguro (SafeInteger)')
  .transform((val) => val as MoneyCents);

export const SignedMoneyCentsSchema = z
  .number()
  .int('R-ARCH-01: El monto firmado debe ser un entero exacto en centavos')
  .refine((val) => Number.isSafeInteger(val), 'El monto debe ser un entero seguro (SafeInteger)')
  .transform((val) => val as SignedMoneyCents);

export const MoneyAmountSchema = z.object({
  amountCents: MoneyCentsSchema,
  currency: CurrencyISOSchema.default('MXN'),
});
export type MoneyAmount = z.infer<typeof MoneyAmountSchema>;

/**
 * Base porcentual entera en basis points (100 bps = 1%, 10000 bps = 100%).
 */
export const BPS_SCALE = 10_000 as const;

export const BasisPointsSchema = z
  .number()
  .int('Los basis points deben ser un entero')
  .min(0, 'Los basis points no pueden ser negativos')
  .max(100_000, 'Los basis points no pueden exceder 1000%')
  .refine((val) => Number.isSafeInteger(val), 'Basis points fuera de rango seguro');
export type BasisPoints = z.infer<typeof BasisPointsSchema>;

export const RoundingModeSchema = z.enum(['ceil', 'half-even', 'floor']);
export type RoundingMode = z.infer<typeof RoundingModeSchema>;

/**
 * R-ARCH-06: Identificadores obligatorios de trazabilidad e idempotencia.
 */
export const CorrelationIdSchema = z
  .string()
  .min(8, 'correlationId demasiado corto')
  .max(128, 'correlationId demasiado largo');
export type CorrelationId = z.infer<typeof CorrelationIdSchema>;

export const IdempotencyKeySchema = z
  .string()
  .min(8, 'idempotencyKey demasiado corta')
  .max(128, 'idempotencyKey demasiado larga');
export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;
