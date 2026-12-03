import { MarginViolationError } from '@repo/contracts';
import { describe, expect, it } from 'vitest';
import {
  MEXICO_PRICING_DEFAULTS,
  calculateAvailableDropshipStock,
  calculateSafeRetailPrice,
  extractIncludedIvaCents,
  toMoneyCents,
} from './index.js';

describe('pricing-engine', () => {
  it('extracts included 16% IVA from gross MXN retail prices', () => {
    expect(extractIncludedIvaCents(toMoneyCents(0))).toBe(0);
    expect(extractIncludedIvaCents(toMoneyCents(11600), 0)).toBe(0);
    expect(extractIncludedIvaCents(toMoneyCents(11600), MEXICO_PRICING_DEFAULTS.IVA_BPS)).toBe(
      1600,
    );
    expect(() => extractIncludedIvaCents(toMoneyCents(11600), -100)).toThrow(
      MarginViolationError,
    );
  });

  it('enforces R-DROP-03 safety stock buffer', () => {
    expect(calculateAvailableDropshipStock(0, 2)).toBe(0);
    expect(calculateAvailableDropshipStock(2, 2)).toBe(0);
    expect(calculateAvailableDropshipStock(3, 3)).toBe(0);
    expect(calculateAvailableDropshipStock(5, 2)).toBe(3);
    expect(() => calculateAvailableDropshipStock(-1, 2)).toThrow(MarginViolationError);
    expect(() => calculateAvailableDropshipStock(5, -1)).toThrow(MarginViolationError);
  });

  it('calculates safe retail price guaranteeing min and target margins with IVA included', () => {
    const result = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(400_000), // $4,000.00 MXN
      estimatedShippingCents: toMoneyCents(15_000), // $150.00 MXN
      paymentFeeBps: MEXICO_PRICING_DEFAULTS.STRIPE_MX_FEE_BPS,
      paymentFixedFeeCents: toMoneyCents(MEXICO_PRICING_DEFAULTS.STRIPE_MX_FIXED_FEE_CENTS),
      taxBps: MEXICO_PRICING_DEFAULTS.IVA_BPS,
      rmaReserveBps: MEXICO_PRICING_DEFAULTS.DEFAULT_RMA_RESERVE_BPS,
      targetMarginBps: 1200, // 12%
      minMarginBps: 600, // 6%
    });

    expect(result.isSellable).toBe(true);
    expect(result.recommendedRetailCents).toBeGreaterThan(result.floorPriceCents);
    expect(result.projectedMarginBps).toBeGreaterThanOrEqual(1200);
    expect(result.projectedNetProfitCents).toBeGreaterThan(0);

    // Competitor above target keeps target price
    const higherComp = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(400_000),
      estimatedShippingCents: toMoneyCents(15_000),
      paymentFeeBps: 360,
      paymentFixedFeeCents: toMoneyCents(300),
      taxBps: 1600,
      rmaReserveBps: 200,
      targetMarginBps: 1200,
      minMarginBps: 600,
      competitorPriceCents: toMoneyCents(result.recommendedRetailCents + 50_000),
    });
    expect(higherComp.recommendedRetailCents).toBe(result.recommendedRetailCents);
    expect(higherComp.isSellable).toBe(true);

    // Competitor between floor and target lowers retail but remains sellable
    const midCompPrice = toMoneyCents(result.floorPriceCents + 5_000);
    const midComp = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(400_000),
      estimatedShippingCents: toMoneyCents(15_000),
      paymentFeeBps: 360,
      paymentFixedFeeCents: toMoneyCents(300),
      taxBps: 1600,
      rmaReserveBps: 200,
      targetMarginBps: 1200,
      minMarginBps: 600,
      competitorPriceCents: midCompPrice,
    });
    expect(midComp.recommendedRetailCents).toBe(midCompPrice);
    expect(midComp.isSellable).toBe(true);

    // R-DROP-02: Competitor below floor marks product unsellable
    const belowFloor = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(400_000),
      estimatedShippingCents: toMoneyCents(15_000),
      paymentFeeBps: 360,
      paymentFixedFeeCents: toMoneyCents(300),
      taxBps: 1600,
      rmaReserveBps: 200,
      targetMarginBps: 1200,
      minMarginBps: 600,
      competitorPriceCents: toMoneyCents(result.floorPriceCents - 100),
    });
    expect(belowFloor.isSellable).toBe(false);
  });

  it('handles zero-cost boundaries and rejects impossible pricing parameters', () => {
    const zeroCost = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(0),
      estimatedShippingCents: toMoneyCents(0),
      paymentFeeBps: 0,
      paymentFixedFeeCents: toMoneyCents(0),
      taxBps: 1600,
      rmaReserveBps: 0,
      targetMarginBps: 500,
      minMarginBps: 100,
    });
    expect(zeroCost.floorPriceCents).toBe(2);
    expect(zeroCost.isSellable).toBe(true);

    const zeroPriceComp = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(1000),
      estimatedShippingCents: toMoneyCents(0),
      paymentFeeBps: 0,
      paymentFixedFeeCents: toMoneyCents(0),
      taxBps: 1600,
      rmaReserveBps: 0,
      targetMarginBps: 500,
      minMarginBps: 100,
      competitorPriceCents: toMoneyCents(0),
    });
    expect(zeroPriceComp.isSellable).toBe(false);
    expect(zeroPriceComp.projectedMarginBps).toBe(0);

    // Impossible denominator (tax 16% + payment 10% + target margin 80% >= 100%)
    expect(() =>
      calculateSafeRetailPrice({
        supplierCostCents: toMoneyCents(10_000),
        estimatedShippingCents: toMoneyCents(0),
        paymentFeeBps: 1000,
        paymentFixedFeeCents: toMoneyCents(0),
        taxBps: 1600,
        rmaReserveBps: 200,
        targetMarginBps: 8000,
        minMarginBps: 500,
      }),
    ).toThrow(MarginViolationError);

    expect(() =>
      calculateSafeRetailPrice({
        supplierCostCents: toMoneyCents(10_000),
        estimatedShippingCents: toMoneyCents(0),
        paymentFeeBps: -1,
        paymentFixedFeeCents: toMoneyCents(0),
        taxBps: 1600,
        rmaReserveBps: 200,
        targetMarginBps: 1000,
        minMarginBps: 500,
      }),
    ).toThrow(MarginViolationError);

    expect(() =>
      calculateSafeRetailPrice({
        supplierCostCents: toMoneyCents(10_000),
        estimatedShippingCents: toMoneyCents(0),
        paymentFeeBps: 360,
        paymentFixedFeeCents: toMoneyCents(0),
        taxBps: 1600,
        rmaReserveBps: 200,
        targetMarginBps: 400,
        minMarginBps: 500,
      }),
    ).toThrow(MarginViolationError);
  });
});
