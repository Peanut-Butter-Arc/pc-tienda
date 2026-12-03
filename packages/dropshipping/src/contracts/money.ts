import { InvalidMoneyError } from './errors.js';
import type { CurrencyISO, MoneyCents, RoundingMode } from './types.js';

export type { CurrencyISO, MoneyCents, RoundingMode };

const BPS_SCALE = 10_000n;
const FX_RATE_SCALE = 1_000_000n;

/**
 * R-ARCH-01: Valida que el monto sea un entero seguro no negativo en centavos.
 */
export function toMoneyCents(integerCents: number, currency: CurrencyISO = 'MXN'): MoneyCents {
  if (!Number.isSafeInteger(integerCents) || integerCents < 0) {
    throw new InvalidMoneyError(
      `R-ARCH-01: El monto debe ser un entero seguro no negativo en centavos; recibido ${String(integerCents)}`,
      { value: integerCents, currency },
    );
  }
  return integerCents as MoneyCents;
}

/**
 * División determinista en BigInt con modo de redondeo explícito.
 */
export function divideBigIntRounded(
  numerator: bigint,
  denominator: bigint,
  rounding: RoundingMode,
): bigint {
  if (denominator <= 0n) {
    throw new InvalidMoneyError('El divisor en divideBigIntRounded debe ser positivo');
  }
  const sign = numerator < 0n ? -1n : 1n;
  const absNum = numerator < 0n ? -numerator : numerator;
  const quotient = absNum / denominator;
  const remainder = absNum % denominator;

  if (remainder === 0n) {
    return sign * quotient;
  }

  if (rounding === 'floor') {
    return numerator < 0n ? -(quotient + 1n) : quotient;
  }
  if (rounding === 'ceil') {
    return numerator < 0n ? -quotient : quotient + 1n;
  }

  const twiceRemainder = remainder * 2n;
  if (twiceRemainder > denominator) {
    return sign * (quotient + 1n);
  }
  if (twiceRemainder === denominator && quotient % 2n === 1n) {
    return sign * (quotient + 1n);
  }
  return sign * quotient;
}

function bigIntToSafeNumber(value: bigint, context: string): number {
  const num = Number(value);
  if (!Number.isSafeInteger(num)) {
    throw new InvalidMoneyError(`Desbordamiento fuera de rango SafeInteger en ${context}`, {
      value: value.toString(),
    });
  }
  return num;
}

/**
 * Frontera de adaptador externo: convierte precio decimal (ej. 1521.47) a centavos enteros sin error float.
 */
export function fromDecimalToCents(
  decimalAmount: number,
  currency: CurrencyISO = 'MXN',
  rounding: RoundingMode = 'ceil',
): MoneyCents {
  if (!Number.isFinite(decimalAmount) || decimalAmount < 0) {
    throw new InvalidMoneyError(
      `Monto decimal inválido en frontera del adaptador: ${String(decimalAmount)}`,
      { decimalAmount, currency },
    );
  }
  const scaled = BigInt(Math.round(decimalAmount * 1_000_000));
  const cents = divideBigIntRounded(scaled, 10_000n, rounding);
  return toMoneyCents(bigIntToSafeNumber(cents, 'fromDecimalToCents'), currency);
}

export function moneyCentsToDecimal(cents: MoneyCents): number {
  return Number((cents / 100).toFixed(2));
}

export function addMoney(a: MoneyCents, b: MoneyCents): MoneyCents {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    throw new InvalidMoneyError('Desbordamiento en addMoney', { a, b });
  }
  return sum as MoneyCents;
}

export function subtractMoney(a: MoneyCents, b: MoneyCents): MoneyCents {
  const diff = a - b;
  if (!Number.isSafeInteger(diff) || diff < 0) {
    throw new InvalidMoneyError('Resultado inválido o negativo en subtractMoney', { a, b });
  }
  return diff as MoneyCents;
}

export function multiplyMoney(amount: MoneyCents, qty: number): MoneyCents {
  if (!Number.isSafeInteger(qty) || qty < 0) {
    throw new InvalidMoneyError(`Cantidad entera inválida en multiplyMoney: ${String(qty)}`);
  }
  const product = amount * qty;
  if (!Number.isSafeInteger(product)) {
    throw new InvalidMoneyError('Desbordamiento en multiplyMoney', { amount, qty });
  }
  return product as MoneyCents;
}

export function applyBasisPoints(
  amount: MoneyCents,
  bps: number,
  rounding: RoundingMode = 'ceil',
): MoneyCents {
  if (!Number.isSafeInteger(bps) || bps < 0) {
    throw new InvalidMoneyError(`Basis points inválidos: ${String(bps)}`, { amount, bps });
  }
  if (amount === 0 || bps === 0) {
    return 0 as MoneyCents;
  }
  const numerator = BigInt(amount) * BigInt(bps);
  const rounded = divideBigIntRounded(numerator, BPS_SCALE, rounding);
  return toMoneyCents(bigIntToSafeNumber(rounded, 'applyBasisPoints'));
}

/**
 * R-CT-03: Convierte centavos USD a centavos MXN aplicando tipoCambio + colchón cambiario en bps.
 */
export function convertUsdCentsToMxn(
  usdCents: MoneyCents,
  exchangeRate: number,
  fxSpreadBps: number,
  rounding: RoundingMode = 'ceil',
): MoneyCents {
  if (!Number.isSafeInteger(usdCents) || usdCents < 0) {
    throw new InvalidMoneyError(`USD cents inválido: ${String(usdCents)}`);
  }
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
    throw new InvalidMoneyError(`Tipo de cambio inválido: ${String(exchangeRate)}`);
  }
  if (!Number.isSafeInteger(fxSpreadBps) || fxSpreadBps < 0) {
    throw new InvalidMoneyError(`Colchón cambiario inválido: ${String(fxSpreadBps)}`);
  }
  if (usdCents === 0) {
    return 0 as MoneyCents;
  }

  const scaledRate = BigInt(Math.round(exchangeRate * Number(FX_RATE_SCALE)));
  const factorSpread = BPS_SCALE + BigInt(fxSpreadBps);
  const numerator = BigInt(usdCents) * scaledRate * factorSpread;
  const denominator = FX_RATE_SCALE * BPS_SCALE;
  const rounded = divideBigIntRounded(numerator, denominator, rounding);

  return toMoneyCents(bigIntToSafeNumber(rounded, 'convertUsdCentsToMxn'), 'MXN');
}
