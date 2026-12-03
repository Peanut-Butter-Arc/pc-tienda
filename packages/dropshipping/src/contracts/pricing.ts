import { IncompatibleBuildError, MarginViolationError } from './errors.js';
import { addMoney, applyBasisPoints, divideBigIntRounded, toMoneyCents } from './money.js';
import type { MoneyCents, PcBuildComponentInput } from './types.js';

const BPS_SCALE = 10_000;

export interface PricingInput {
  supplierCostCents: MoneyCents;
  estimatedShippingCents: MoneyCents;
  paymentFeeBps: number;
  paymentFixedFeeCents: MoneyCents;
  taxBps: number;
  rmaReserveBps: number;
  targetMarginBps: number;
  minMarginBps: number;
  competitorPriceCents?: MoneyCents | undefined;
  overrideRetailCents?: MoneyCents | undefined;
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

function extractIncludedIvaCents(grossPriceCents: MoneyCents, taxBps: number): MoneyCents {
  if (grossPriceCents === 0 || taxBps === 0) {
    return 0 as MoneyCents;
  }
  const num = BigInt(grossPriceCents) * BigInt(taxBps);
  const den = BigInt(BPS_SCALE + taxBps);
  return toMoneyCents(Number(divideBigIntRounded(num, den, 'ceil')), 'MXN');
}

function evaluateRetailPrice(
  retailPriceCents: MoneyCents,
  baseLandedCents: MoneyCents,
  rmaReserveCents: MoneyCents,
  input: PricingInput,
) {
  const gatewayFeeCents = addMoney(
    applyBasisPoints(retailPriceCents, input.paymentFeeBps, 'ceil'),
    input.paymentFixedFeeCents,
  );
  const taxIncludedCents = extractIncludedIvaCents(retailPriceCents, input.taxBps);
  const totalOutflow = baseLandedCents + rmaReserveCents + gatewayFeeCents + taxIncludedCents;
  const projectedNetProfitCents = retailPriceCents - totalOutflow;
  const projectedMarginBps =
    retailPriceCents > 0 ? Math.floor((projectedNetProfitCents * BPS_SCALE) / retailPriceCents) : 0;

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
  const rateDenom = scale * scale - BigInt(input.paymentFeeBps + requiredMarginBps) * taxDenom;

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
    if (priceNum <= 0) return false;
    const evalRes = evaluateRetailPrice(
      toMoneyCents(priceNum, 'MXN'),
      baseLandedCents,
      rmaReserveCents,
      input,
    );
    return evalRes.projectedNetProfitCents > 0 && evalRes.projectedMarginBps >= requiredMarginBps;
  };

  while (!satisfies(candidate)) {
    candidate += 1;
  }
  while (candidate > 1 && satisfies(candidate - 1)) {
    candidate -= 1;
  }

  return toMoneyCents(candidate, 'MXN');
}

/**
 * R-DROP-02: Calcula piso de seguridad y precio de venta al público en MXN (IVA incluido).
 * Si `recommendedRetailCents < floorPriceCents` o `overrideRetailCents` rompe el margen mínimo,
 * fuerza `isSellable: false`.
 */
export function calculateSafeRetailPrice(input: PricingInput): PricingResult {
  if (input.targetMarginBps < input.minMarginBps || input.minMarginBps < 0) {
    throw new MarginViolationError('targetMarginBps debe ser >= minMarginBps y >= 0', {
      targetMarginBps: input.targetMarginBps,
      minMarginBps: input.minMarginBps,
    });
  }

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

  let recommendedRetailCents = targetRetailCents;
  if (input.overrideRetailCents !== undefined) {
    recommendedRetailCents = input.overrideRetailCents;
  } else if (
    input.competitorPriceCents !== undefined &&
    input.competitorPriceCents < targetRetailCents
  ) {
    recommendedRetailCents = input.competitorPriceCents;
  }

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

/**
 * R-DROP-05: Valida compatibilidad física y eléctrica de un armado de PC en el Smart Router.
 */
export function assertPcBuildCompatible(components: readonly PcBuildComponentInput[]): void {
  if (components.length === 0) {
    throw new IncompatibleBuildError('Un armado de PC requiere al menos un componente');
  }

  const byCategory = (cat: string) =>
    components.filter((c) => c.specs.category?.toUpperCase() === cat.toUpperCase());

  const cpu = byCategory('CPU')[0] ?? components.find((c) => Boolean(c.specs.socket) && !c.specs.ramType);
  const motherboard =
    byCategory('MOTHERBOARD')[0] ??
    components.find((c) => Boolean(c.specs.socket) && Boolean(c.specs.ramType));
  const rams = byCategory('RAM').length > 0
    ? byCategory('RAM')
    : components.filter((c) => Boolean(c.specs.ramType) && !c.specs.socket && !c.specs.formFactor);
  const gpu = byCategory('GPU')[0] ?? components.find((c) => c.specs.gpuLengthMm !== undefined);
  const pcCase =
    byCategory('CASE')[0] ??
    components.find(
      (c) =>
        c.specs.maxGpuLengthMm !== undefined ||
        c.specs.supportedFormFactors !== undefined ||
        c.specs.maxCoolerHeightMm !== undefined,
    );
  const psu = byCategory('PSU')[0] ?? components.find((c) => c.specs.psuWattage !== undefined);
  const cooler =
    byCategory('COOLER')[0] ??
    components.find((c) => c.specs.coolerHeightMm !== undefined || c.specs.supportedSockets !== undefined);

  const blockers: string[] = [];

  if (cpu?.specs.socket && motherboard?.specs.socket && cpu.specs.socket !== motherboard.specs.socket) {
    blockers.push(
      `Socket incompatible: CPU (${cpu.specs.socket}) vs Motherboard (${motherboard.specs.socket})`,
    );
  }

  if (motherboard?.specs.ramType) {
    let totalModules = 0;
    for (const ram of rams) {
      if (ram.specs.ramType && ram.specs.ramType !== motherboard.specs.ramType) {
        blockers.push(
          `RAM incompatible (${ram.skuName}): ${ram.specs.ramType} vs Motherboard ${motherboard.specs.ramType}`,
        );
      }
      totalModules += (ram.specs.ramModules ?? 1) * ram.qty;
    }
    if (motherboard.specs.ramSlots !== undefined && totalModules > motherboard.specs.ramSlots) {
      blockers.push(
        `Ranuras RAM insuficientes: ${totalModules} módulos para ${motherboard.specs.ramSlots} slots`,
      );
    }
  }

  if (
    motherboard?.specs.formFactor &&
    pcCase?.specs.supportedFormFactors &&
    !pcCase.specs.supportedFormFactors.includes(motherboard.specs.formFactor)
  ) {
    blockers.push(
      `Factor de forma incompatible: Motherboard ${motherboard.specs.formFactor} no cabe en gabinete`,
    );
  }

  if (
    gpu?.specs.gpuLengthMm !== undefined &&
    pcCase?.specs.maxGpuLengthMm !== undefined &&
    gpu.specs.gpuLengthMm > pcCase.specs.maxGpuLengthMm
  ) {
    blockers.push(
      `GPU excede largo máximo del gabinete (${gpu.specs.gpuLengthMm}mm > ${pcCase.specs.maxGpuLengthMm}mm)`,
    );
  }

  if (
    cooler?.specs.coolerHeightMm !== undefined &&
    pcCase?.specs.maxCoolerHeightMm !== undefined &&
    cooler.specs.coolerHeightMm > pcCase.specs.maxCoolerHeightMm
  ) {
    blockers.push(
      `Disipador excede altura del gabinete (${cooler.specs.coolerHeightMm}mm > ${pcCase.specs.maxCoolerHeightMm}mm)`,
    );
  }

  if (
    cpu?.specs.socket &&
    cooler?.specs.supportedSockets &&
    !cooler.specs.supportedSockets.includes(cpu.specs.socket)
  ) {
    blockers.push(`Cooler no compatible con socket ${cpu.specs.socket}`);
  }

  if (psu?.specs.psuWattage !== undefined) {
    const peakWatts = (cpu?.specs.tdpWatts ?? 0) + (gpu?.specs.tdpWatts ?? 0) + 75;
    if (psu.specs.psuWattage < peakWatts) {
      blockers.push(
        `Fuente de poder insuficiente (${psu.specs.psuWattage}W < pico estimado ${peakWatts}W)`,
      );
    }
  }

  if (blockers.length > 0) {
    throw new IncompatibleBuildError(`Armado PC incompatible: ${blockers.join('; ')}`, {
      blockers,
    });
  }
}
