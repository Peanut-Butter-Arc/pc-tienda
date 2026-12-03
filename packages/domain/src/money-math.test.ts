import { InvalidMoneyError } from '@repo/contracts';
import { describe, expect, it } from 'vitest';
import {
  addMoney,
  applyBasisPoints,
  convertUsdToMxnCents,
  decimalToMoneyCents,
  divideBigIntRounded,
  multiplyMoneyInt,
  subtractMoney,
  sumMoney,
  toMoneyCents,
  toSignedMoneyCents,
} from './index.js';

describe('money-math', () => {
  it('validates MoneyCents and SignedMoneyCents strictly', () => {
    expect(toMoneyCents(0)).toBe(0);
    expect(toMoneyCents(152147, 'MXN')).toBe(152147);
    expect(() => toMoneyCents(19.99, 'MXN')).toThrow(InvalidMoneyError);
    expect(() => toMoneyCents(-1, 'MXN')).toThrow(InvalidMoneyError);
    expect(() => toMoneyCents(Number.NaN, 'MXN')).toThrow(InvalidMoneyError);
    expect(() => toMoneyCents(Number.POSITIVE_INFINITY, 'MXN')).toThrow(InvalidMoneyError);
    expect(() => toMoneyCents(Number.MAX_SAFE_INTEGER + 1, 'MXN')).toThrow(InvalidMoneyError);

    expect(toSignedMoneyCents(-2500, 'MXN')).toBe(-2500);
    expect(() => toSignedMoneyCents(1.5, 'MXN')).toThrow(InvalidMoneyError);
  });

  it('converts external adapter decimal amounts deterministically', () => {
    expect(decimalToMoneyCents(1521.47, 'MXN')).toBe(152147);
    expect(decimalToMoneyCents(10.001, 'USD', 'ceil')).toBe(1001);
    expect(decimalToMoneyCents(10.009, 'USD', 'floor')).toBe(1000);
    expect(decimalToMoneyCents(10.005, 'USD', 'half-even')).toBe(1000);
    expect(decimalToMoneyCents(10.015, 'USD', 'half-even')).toBe(1002);
    expect(() => decimalToMoneyCents(-5, 'MXN')).toThrow(InvalidMoneyError);
    expect(() => decimalToMoneyCents(Number.POSITIVE_INFINITY, 'MXN')).toThrow(InvalidMoneyError);
  });

  it('performs safe integer arithmetic and rejects overflows or negative subtraction', () => {
    const a = toMoneyCents(1000);
    const b = toMoneyCents(400);
    expect(addMoney(a, b)).toBe(1400);
    expect(subtractMoney(a, b)).toBe(600);
    expect(sumMoney([a, b, toMoneyCents(100)])).toBe(1500);
    expect(multiplyMoneyInt(a, 3)).toBe(3000);

    const huge = toMoneyCents(Number.MAX_SAFE_INTEGER);
    expect(() => addMoney(huge, toMoneyCents(1))).toThrow(InvalidMoneyError);
    expect(() => subtractMoney(b, a)).toThrow(InvalidMoneyError);
    expect(() => multiplyMoneyInt(a, -1)).toThrow(InvalidMoneyError);
    expect(() => multiplyMoneyInt(a, 1.5)).toThrow(InvalidMoneyError);
    expect(() => multiplyMoneyInt(huge, 2)).toThrow(InvalidMoneyError);
  });

  it('rounds BigInt divisions across floor, ceil, and half-even including negatives', () => {
    expect(() => divideBigIntRounded(10n, 0n, 'ceil')).toThrow(InvalidMoneyError);
    expect(divideBigIntRounded(10n, 2n, 'ceil')).toBe(5n);

    // floor positive & negative
    expect(divideBigIntRounded(7n, 2n, 'floor')).toBe(3n);
    expect(divideBigIntRounded(-7n, 2n, 'floor')).toBe(-4n);

    // ceil positive & negative
    expect(divideBigIntRounded(7n, 2n, 'ceil')).toBe(4n);
    expect(divideBigIntRounded(-7n, 2n, 'ceil')).toBe(-3n);

    // half-even: < 0.5, > 0.5, === 0.5 even vs odd
    expect(divideBigIntRounded(11n, 10n, 'half-even')).toBe(1n);
    expect(divideBigIntRounded(19n, 10n, 'half-even')).toBe(2n);
    expect(divideBigIntRounded(5n, 2n, 'half-even')).toBe(2n); // 2.5 -> 2 (even)
    expect(divideBigIntRounded(7n, 2n, 'half-even')).toBe(4n); // 3.5 -> 4 (even)
    expect(divideBigIntRounded(-7n, 2n, 'half-even')).toBe(-4n);
  });

  it('applies basis points accurately without floats', () => {
    expect(applyBasisPoints(toMoneyCents(0), 1600)).toBe(0);
    expect(applyBasisPoints(toMoneyCents(10000), 0)).toBe(0);
    expect(applyBasisPoints(toMoneyCents(10001), 1600, 'ceil')).toBe(1601);
    expect(applyBasisPoints(toMoneyCents(10001), 1600, 'floor')).toBe(1600);
    expect(applyBasisPoints(toMoneyCents(10000), 1600, 'half-even')).toBe(1600);

    expect(() => applyBasisPoints(toMoneyCents(1000), -5)).toThrow(InvalidMoneyError);
    expect(() => applyBasisPoints(toMoneyCents(1000), 12.5)).toThrow(InvalidMoneyError);
    expect(() =>
      applyBasisPoints(toMoneyCents(Number.MAX_SAFE_INTEGER), 20_000, 'ceil'),
    ).toThrow(InvalidMoneyError);
  });

  it('converts USD cents to MXN cents with FX spread buffer', () => {
    expect(convertUsdToMxnCents(toMoneyCents(0), 20.5, 200)).toBe(0);
    // $100.00 USD (10000 cents) * 20.00 * 1.02 = $2,040.00 MXN (204000 cents)
    expect(convertUsdToMxnCents(toMoneyCents(10000), 20, 200)).toBe(204000);
    expect(() => convertUsdToMxnCents(toMoneyCents(1000), 0, 200)).toThrow(InvalidMoneyError);
    expect(() => convertUsdToMxnCents(toMoneyCents(1000), Number.NaN, 200)).toThrow(
      InvalidMoneyError,
    );
    expect(() => convertUsdToMxnCents(toMoneyCents(1000), 20, -10)).toThrow(InvalidMoneyError);
  });
});
