import { z } from 'zod';

export const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  'mailinator.com',
  '10minutemail.com',
  'guerrillamail.com',
  'tempmail.com',
  'temp-mail.org',
  'yopmail.com',
  'trashmail.com',
  'throwawaymail.com',
  'getnada.com',
  'sharklasers.com',
  'dispostable.com',
]);

export const FraudEvaluationInputSchema = z.object({
  orderId: z.string().min(1),
  amountUsdCents: z.number().int().nonnegative(),
  isFirstOrder: z.boolean(),
  billingSameAsShipping: z.boolean(),
  failedCardAttemptsLast30m: z.number().int().nonnegative(),
  customerEmail: z.string().email(),
  ipCountry: z.string().length(2).nullable().optional(),
  cardBinCountry: z.string().length(2).nullable().optional(),
  isProxyOrTor: z.boolean().default(false),
  distinctAccountsSameShipping24h: z.number().int().nonnegative().default(1),
});

export type FraudEvaluationInput = z.input<typeof FraudEvaluationInputSchema>;

export interface FraudRuleHit {
  ruleId: string;
  points: number;
  reason: string;
}

export function isDisposableEmail(email: string): boolean {
  const atIndex = email.lastIndexOf('@');
  if (atIndex === -1) {
    return false;
  }
  const domain = email.slice(atIndex + 1).trim().toLowerCase();
  return DISPOSABLE_EMAIL_DOMAINS.has(domain);
}

export function evaluateHardwareFraudRules(
  input: z.infer<typeof FraudEvaluationInputSchema>
): FraudRuleHit[] {
  const hits: FraudRuleHit[] = [];

  // Regla 1: Monto > $500 USD (50,000 cents) + primera compra + envío distinto a facturación (+35 pts)
  if (input.amountUsdCents > 50_000 && input.isFirstOrder && !input.billingSameAsShipping) {
    hits.push({
      ruleId: 'HIGH_TICKET_FIRST_ORDER_ADDR_MISMATCH',
      points: 35,
      reason: 'Pedido > $500 USD en primera compra con dirección de envío distinta a facturación',
    });
  }

  // Regla 2: 3+ intentos fallidos de tarjeta en últimos 30 min (+45 pts)
  if (input.failedCardAttemptsLast30m >= 3) {
    hits.push({
      ruleId: 'CARD_VELOCITY_FAILURES',
      points: 45,
      reason: '3 o más intentos fallidos de tarjeta en los últimos 30 minutos',
    });
  }

  // Regla 3: Email temporal/desechable (+25 pts)
  if (isDisposableEmail(input.customerEmail)) {
    hits.push({
      ruleId: 'DISPOSABLE_EMAIL',
      points: 25,
      reason: 'Correo electrónico de dominio temporal o desechable',
    });
  }

  // Regla 4: País IP distinto al BIN de tarjeta o proxy/TOR conocido (+30 pts)
  const countryMismatch =
    Boolean(input.ipCountry) &&
    Boolean(input.cardBinCountry) &&
    input.ipCountry?.toUpperCase() !== input.cardBinCountry?.toUpperCase();

  if (countryMismatch || input.isProxyOrTor) {
    hits.push({
      ruleId: 'IP_BIN_OR_PROXY_MISMATCH',
      points: 30,
      reason: input.isProxyOrTor
        ? 'Tráfico detectado desde proxy anónimo o salida TOR'
        : 'País de IP no coincide con el país emisor del BIN de la tarjeta',
    });
  }

  // Regla 5: Múltiples cuentas con misma dirección de entrega en 24h (+40 pts)
  if (input.distinctAccountsSameShipping24h >= 2) {
    hits.push({
      ruleId: 'MULTI_ACCOUNT_SAME_SHIPPING_24H',
      points: 40,
      reason: 'Múltiples cuentas usando la misma dirección de entrega en las últimas 24 horas',
    });
  }

  return hits;
}
