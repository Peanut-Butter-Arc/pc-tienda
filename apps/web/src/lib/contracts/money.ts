import { z } from 'zod';

export const CurrencyISOSchema = z.enum(['MXN', 'USD']);
export type CurrencyISO = z.infer<typeof CurrencyISOSchema>;

export type MoneyCents = number & { readonly __brand: 'MoneyCents' };
export type SignedMoneyCents = number & { readonly __brand: 'SignedMoneyCents' };

export const MoneyCentsSchema = z
  .number()
  .int('El monto debe ser un entero en centavos (R-ARCH-01)')
  .min(0, 'El monto en centavos no puede ser negativo')
  .refine((val) => Number.isSafeInteger(val), 'El monto debe ser un entero seguro')
  .transform((val) => val as MoneyCents);

export const SignedMoneyCentsSchema = z
  .number()
  .int('El monto contable debe ser un entero en centavos')
  .refine((val) => Number.isSafeInteger(val), 'El monto debe ser un entero seguro')
  .transform((val) => val as SignedMoneyCents);

export const MoneyAmountSchema = z.object({
  amountCents: MoneyCentsSchema,
  currency: CurrencyISOSchema.default('MXN'),
});
export type MoneyAmount = z.infer<typeof MoneyAmountSchema>;
