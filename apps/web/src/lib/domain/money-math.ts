import { CurrencyISO, DomainError, MoneyCents } from '../contracts';

export function toMoneyCents(integerCents: number, _currency: CurrencyISO = 'MXN'): MoneyCents {
  if (!Number.isSafeInteger(integerCents) || integerCents < 0) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `Monto inválido en centavos: ${String(integerCents)}. R-ARCH-01 exige enteros no negativos.`
    );
  }
  return integerCents as MoneyCents;
}

export function addMoney(a: MoneyCents, b: MoneyCents): MoneyCents {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    throw new DomainError('VALIDATION_ERROR', 'Desbordamiento aritmético en addMoney');
  }
  return sum as MoneyCents;
}

export function subtractMoney(a: MoneyCents, b: MoneyCents): MoneyCents {
  const diff = a - b;
  if (!Number.isSafeInteger(diff) || diff < 0) {
    throw new DomainError('VALIDATION_ERROR', 'Resultado monetario negativo en subtractMoney');
  }
  return diff as MoneyCents;
}

export function multiplyMoney(amount: MoneyCents, multiplier: number): MoneyCents {
  if (!Number.isSafeInteger(multiplier) || multiplier < 0) {
    throw new DomainError('VALIDATION_ERROR', `Multiplicador entero inválido: ${multiplier}`);
  }
  const prod = amount * multiplier;
  if (!Number.isSafeInteger(prod)) {
    throw new DomainError('VALIDATION_ERROR', 'Desbordamiento aritmético en multiplyMoney');
  }
  return prod as MoneyCents;
}

/**
 * Aplica basis points (100 bps = 1%, 10000 bps = 100%) usando aritmética entera BigInt.
 * Jamás usa punto flotante (R-ARCH-01).
 */
export function applyBasisPoints(
  amount: MoneyCents,
  bps: number,
  rounding: 'half-even' | 'ceil' = 'half-even'
): MoneyCents {
  if (!Number.isSafeInteger(bps) || bps < 0) {
    throw new DomainError('VALIDATION_ERROR', `Basis points inválidos: ${bps}`);
  }
  if (amount === 0 || bps === 0) {
    return 0 as MoneyCents;
  }

  const numerator = BigInt(amount) * BigInt(bps);
  const divisor = 10000n;
  const quotient = numerator / divisor;
  const remainder = numerator % divisor;

  if (remainder === 0n) {
    return Number(quotient) as MoneyCents;
  }

  if (rounding === 'ceil') {
    return Number(quotient + 1n) as MoneyCents;
  }

  // Half-even (redondeo bancario determinista)
  const twiceRemainder = remainder * 2n;
  if (twiceRemainder > divisor) {
    return Number(quotient + 1n) as MoneyCents;
  }
  if (twiceRemainder === divisor && quotient % 2n === 1n) {
    return Number(quotient + 1n) as MoneyCents;
  }
  return Number(quotient) as MoneyCents;
}
