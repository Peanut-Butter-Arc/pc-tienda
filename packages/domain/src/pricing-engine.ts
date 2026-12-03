import {
  BPS_SCALE,
  MarginViolationError,
  type MoneyCents,
  type RoundingMode,
} from '@repo/contracts';
import {
  addMoney,
  applyBasisPoints,
  divideBigIntRounded,
  toMoneyCents,
} from './money-math.js';

/**
 * Constantes operativas por defecto para México (IVA 16% incluido y redondeo ceil).
 */
export const MEXICO_PRICING_DEFAULTS = {
  IVA_BPS: 1600,
  DEFAULT_RMA_RESERVE_BPS: 200,
  DEFAULT_FX_SPREAD_BPS: 200,
  DEFAULT_SAFETY_BUFFER: 2,
  GPU_SAFETY_BUFFER: 3,
  STRIPE_MX_FEE_BPS: 360,
  STRIPE_MX_FIXED_FEE_CENTS: 300,
} as const;

export interface PricingInput {
  supplierCostCents: MoneyCents;
  estimatedShippingCents: MoneyCents;
  paymentFeeBps: number;
  paymentFixedFeeCents: MoneyCents;
  taxBps: number;
  rmaReserveBps: number;
  targetMarginBps: number;
  minMarginBps: number;
  competitorPriceCents?: MoneyCents;
}

export interface PricingResult {
  floorPriceCents: MoneyCents;
  recommendedRetailCents: MoneyCents;
  projectedNetProfitCents: number;
  projectedMarginBps: number;
  taxIncludedCents: MoneyCents;
  gatewayFeeCents: MoneyCents;
  rmaReserveCents: MoneyCents;
  isSellable: boolean;
}

interface PriceEvaluation {
  taxIncludedCents: MoneyCents;
  gatewayFeeCents: MoneyCents;
  projectedNetProfitCents: number;
  projectedMarginBps: number;
}

/**
 * Extrae el IVA incluido de un precio bruto al público (P * taxBps / (10000 + taxBps)).
 */
export function extractIncludedIvaCents(
  grossPriceCents: MoneyCents,
  taxBps: number = MEXICO_PRICING_DEFAULTS.IVA_BPS,
  rounding: RoundingMode = 'ceil',
): MoneyCents {
  if (!Number.isSafeInteger(taxBps) || taxBps < 0) {
    throw new MarginViolationError(`taxBps inválido: ${String(taxBps)}`, { taxBps });
  }
  if (grossPriceCents === 0 || taxBps === 0) {
    return 0 as MoneyCents;
  }
  const num = BigInt(grossPriceCents) * BigInt(taxBps);
  const den = BigInt(BPS_SCALE + taxBps);
  const extracted = divideBigIntRounded(num, den, rounding);
  return toMoneyCents(Number(extracted), 'MXN');
}

/**
 * R-DROP-03: Calcula stock vendible por dropshipping aplicando colchón de seguridad.
 * Si stockRaw <= safetyBuffer, publica exactamente 0 para evitar overselling.
 */
export function calculateAvailableDropshipStock(stockRaw: number, safetyBuffer: number): number {
  if (!Number.isSafeInteger(stockRaw) || stockRaw < 0) {
    throw new MarginViolationError(`stockRaw inválido: ${String(stockRaw)}`, { stockRaw });
  }
  if (!Number.isSafeInteger(safetyBuffer) || safetyBuffer < 0) {
    throw new MarginViolationError(`safetyBuffer inválido: ${String(safetyBuffer)}`, {
      safetyBuffer,
    });
  }
  if (stockRaw <= safetyBuffer) {
    return 0;
  }
  return stockRaw - safetyBuffer;
}

function evaluateRetailPrice(
  retailPriceCents: MoneyCents,
  baseLandedCents: MoneyCents,
  rmaReserveCents: MoneyCents,
  input: PricingInput,
): PriceEvaluation {
  const gatewayFeeCents = addMoney(
    applyBasisPoints(retailPriceCents, input.paymentFeeBps, 'ceil'),
    input.paymentFixedFeeCents,
  );
  const taxIncludedCents = extractIncludedIvaCents(retailPriceCents, input.taxBps, 'ceil');
  const totalOutflow =
    baseLandedCents + rmaReserveCents + gatewayFeeCents + taxIncludedCents;
  const projectedNetProfitCents = retailPriceCents - totalOutflow;
  const projectedMarginBps =
    retailPriceCents > 0
      ? Math.floor((projectedNetProfitCents * BPS_SCALE) / retailPriceCents)
      : 0;

  return {
    taxIncludedCents,
    gatewayFeeCents,
    projectedNetProfitCents,
    projectedMarginBps,
  };
}

function solveMinimumRetailPriceForMargin(
  fixedCostsCents: MoneyCents,
  baseLandedCents: MoneyCents,
  rmaReserveCents: MoneyCents,
  requiredMarginBps: number,
  input: PricingInput,
): MoneyCents {
  const scale = BigInt(BPS_SCALE);
  const taxDenom = BigInt(BPS_SCALE + input.taxBps);
  const rateDenom =
    scale * scale - BigInt(input.paymentFeeBps + requiredMarginBps) * taxDenom;

  if (rateDenom <= 0n) {
    throw new MarginViolationError(
      'La suma de IVA, comisión de pasarela y margen exigido hace matemáticamente inviable el precio',
      {
        taxBps: input.taxBps,
        paymentFeeBps: input.paymentFeeBps,
        requiredMarginBps,
      },
    );
  }

  const numerator = BigInt(fixedCostsCents) * scale * taxDenom;
  let candidate = Number(divideBigIntRounded(numerator, rateDenom, 'ceil'));

  const satisfies = (priceNum: number): boolean => {
    if (priceNum <= 0) {
      return false;
    }
    const evalRes = evaluateRetailPrice(
      toMoneyCents(priceNum, 'MXN'),
      baseLandedCents,
      rmaReserveCents,
      input,
    );
    return (
      evalRes.projectedNetProfitCents > 0 &&
      evalRes.projectedMarginBps >= requiredMarginBps
    );
  };

  while (!satisfies(candidate)) {
    candidate += 1;
  }

  return toMoneyCents(candidate, 'MXN');
}

function validatePricingInput(input: PricingInput): void {
  const bpsFields = [
    ['paymentFeeBps', input.paymentFeeBps],
    ['taxBps', input.taxBps],
    ['rmaReserveBps', input.rmaReserveBps],
    ['targetMarginBps', input.targetMarginBps],
    ['minMarginBps', input.minMarginBps],
  ] as const;

  for (const [name, value] of bpsFields) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new MarginViolationError(`Parámetro ${name} inválido: ${String(value)}`, {
        [name]: value,
      });
    }
  }

  if (input.targetMarginBps < input.minMarginBps) {
    throw new MarginViolationError(
      'targetMarginBps no puede ser menor a minMarginBps',
      { targetMarginBps: input.targetMarginBps, minMarginBps: input.minMarginBps },
    );
  }
}

/**
 * R-DROP-02: Calcula floor price y precio al público en MXN (IVA incluido, redondeo ceil).
 * Garantiza que si el precio final queda debajo del piso de seguridad o del margen mínimo,
 * el producto se marque como isSellable = false.
 */
export function calculateSafeRetailPrice(input: PricingInput): PricingResult {
  validatePricingInput(input);

  const baseLandedCents = addMoney(input.supplierCostCents, input.estimatedShippingCents);
  const rmaReserveCents = applyBasisPoints(input.supplierCostCents, input.rmaReserveBps, 'ceil');
  const fixedCostsCents = addMoney(
    addMoney(baseLandedCents, rmaReserveCents),
    input.paymentFixedFeeCents,
  );

  const floorPriceCents = solveMinimumRetailPriceForMargin(
    fixedCostsCents,
    baseLandedCents,
    rmaReserveCents,
    input.minMarginBps,
    input,
  );

  const targetRetailCents = solveMinimumRetailPriceForMargin(
    fixedCostsCents,
    baseLandedCents,
    rmaReserveCents,
    input.targetMarginBps,
    input,
  );

  const recommendedRetailCents =
    input.competitorPriceCents !== undefined && input.competitorPriceCents < targetRetailCents
      ? input.competitorPriceCents
      : targetRetailCents;

  const evaluation = evaluateRetailPrice(
    recommendedRetailCents,
    baseLandedCents,
    rmaReserveCents,
    input,
  );

  const isSellable =
    recommendedRetailCents >= floorPriceCents &&
    evaluation.projectedNetProfitCents > 0 &&
    evaluation.projectedMarginBps >= input.minMarginBps;

  return {
    floorPriceCents,
    recommendedRetailCents,
    projectedNetProfitCents: evaluation.projectedNetProfitCents,
    projectedMarginBps: evaluation.projectedMarginBps,
    taxIncludedCents: evaluation.taxIncludedCents,
    gatewayFeeCents: evaluation.gatewayFeeCents,
    rmaReserveCents,
    isSellable,
  };
}
