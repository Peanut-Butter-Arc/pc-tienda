import {
  BPS_SCALE,
  type CurrencyISO,
  InvalidMoneyError,
  type MoneyCents,
  type RoundingMode,
  type SignedMoneyCents,
} from '@repo/contracts';

const FX_RATE_PRECISION = 1_000_000n;
const FX_RATE_SCALE_DIGITS = 6;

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
 * Valida montos contables que pueden ser negativos (ej. utilidad neta proyectada o deltas).
 */
export function toSignedMoneyCents(
  integerCents: number,
  currency: CurrencyISO = 'MXN',
): SignedMoneyCents {
  if (!Number.isSafeInteger(integerCents)) {
    throw new InvalidMoneyError(
      `R-ARCH-01: El monto firmado debe ser un entero seguro en centavos; recibido ${String(integerCents)}`,
      { value: integerCents, currency },
    );
  }
  return integerCents as SignedMoneyCents;
}

/**
 * Convierte un monto decimal proveniente únicamente de frontera de adaptador externo (ej. 1521.47)
 * a centavos enteros exactos usando escalado por string sin error binario IEEE-754.
 */
export function decimalToMoneyCents(
  decimalAmount: number,
  currency: CurrencyISO,
  rounding: RoundingMode = 'ceil',
): MoneyCents {
  if (!Number.isFinite(decimalAmount) || decimalAmount < 0) {
    throw new InvalidMoneyError(
      `Monto decimal inválido en frontera de adaptador: ${String(decimalAmount)}`,
      { decimalAmount, currency },
    );
  }
  const scaled = BigInt(Math.round(decimalAmount * 1_000_000));
  const cents = divideBigIntRounded(scaled, 10_000n, rounding);
  return toMoneyCents(bigIntToSafeNumber(cents, 'decimalToMoneyCents'), currency);
}

/**
 * Suma segura de dos montos en centavos.
 */
export function addMoney(a: MoneyCents, b: MoneyCents): MoneyCents {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    throw new InvalidMoneyError('Desbordamiento aritmético en addMoney', { a, b });
  }
  return sum as MoneyCents;
}

/**
 * Resta segura de dos montos en centavos (exige resultado >= 0).
 */
export function subtractMoney(a: MoneyCents, b: MoneyCents): MoneyCents {
  const diff = a - b;
  if (!Number.isSafeInteger(diff) || diff < 0) {
    throw new InvalidMoneyError('Resultado inválido o negativo en subtractMoney', { a, b });
  }
  return diff as MoneyCents;
}

/**
 * Suma una colección de montos en centavos.
 */
export function sumMoney(amounts: readonly MoneyCents[]): MoneyCents {
  let total = 0 as MoneyCents;
  for (const amount of amounts) {
    total = addMoney(total, amount);
  }
  return total;
}

/**
 * Multiplica un monto en centavos por una cantidad entera no negativa.
 */
export function multiplyMoneyInt(amount: MoneyCents, quantity: number): MoneyCents {
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw new InvalidMoneyError(`Cantidad entera inválida en multiplyMoneyInt: ${String(quantity)}`, {
      amount,
      quantity,
    });
  }
  const product = amount * quantity;
  if (!Number.isSafeInteger(product)) {
    throw new InvalidMoneyError('Desbordamiento aritmético en multiplyMoneyInt', {
      amount,
      quantity,
    });
  }
  return product as MoneyCents;
}

/**
 * División entera determinista en BigInt con modo de redondeo explícito.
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

  // Redondeo bancario half-even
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
 * Aplica basis points (100 bps = 1%, 10000 bps = 100%) usando aritmética BigInt sin floats.
 * Por política MX de protección de margen, el redondeo por defecto es 'ceil'.
 */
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
  const rounded = divideBigIntRounded(numerator, BigInt(BPS_SCALE), rounding);
  return toMoneyCents(bigIntToSafeNumber(rounded, 'applyBasisPoints'));
}

/**
 * R-CT-03: Convierte centavos USD de proveedor a centavos MXN aplicando tipo de cambio
 * y colchón cambiario en basis points sin aritmética flotante intermedia insegura.
 */
export function convertUsdToMxnCents(
  usdCents: MoneyCents,
  exchangeRate: number,
  fxSpreadBps: number,
  rounding: RoundingMode = 'ceil',
): MoneyCents {
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
    throw new InvalidMoneyError(`Tipo de cambio inválido: ${String(exchangeRate)}`, {
      exchangeRate,
    });
  }
  if (!Number.isSafeInteger(fxSpreadBps) || fxSpreadBps < 0) {
    throw new InvalidMoneyError(`Colchón cambiario inválido: ${String(fxSpreadBps)}`, {
      fxSpreadBps,
    });
  }
  if (usdCents === 0) {
    return 0 as MoneyCents;
  }

  const scaledRate = BigInt(Math.round(exchangeRate * Number(FX_RATE_PRECISION)));
  const factorSpread = BigInt(BPS_SCALE + fxSpreadBps);
  const numerator = BigInt(usdCents) * scaledRate * factorSpread;
  const denominator = FX_RATE_PRECISION * BigInt(BPS_SCALE);
  const rounded = divideBigIntRounded(numerator, denominator, rounding);

  return toMoneyCents(bigIntToSafeNumber(rounded, `convertUsdToMxnCents(${FX_RATE_SCALE_DIGITS})`), 'MXN');
}
