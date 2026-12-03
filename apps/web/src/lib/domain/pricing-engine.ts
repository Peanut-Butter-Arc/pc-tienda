import { MoneyCents } from '../contracts';
import { addMoney, applyBasisPoints, toMoneyCents } from './money-math';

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
  isSellable: boolean;
}

function estimateGatewayAndTaxes(
  retailPrice: MoneyCents,
  input: PricingInput
): {
  gatewayFeeCents: MoneyCents;
  taxIncludedCents: MoneyCents;
  rmaReserveCents: MoneyCents;
} {
  const gatewayFeeCents = addMoney(
    applyBasisPoints(retailPrice, input.paymentFeeBps, 'ceil'),
    input.paymentFixedFeeCents
  );
  // Precio al público en MXN incluye IVA (taxBps = 1600): IVA = price * taxBps / (10000 + taxBps)
  const taxNum = BigInt(retailPrice) * BigInt(input.taxBps);
  const taxDen = BigInt(10000 + input.taxBps);
  const taxIncludedCents = toMoneyCents(Number((taxNum + taxDen - 1n) / taxDen));
  const rmaReserveCents = applyBasisPoints(input.supplierCostCents, input.rmaReserveBps, 'ceil');
  return { gatewayFeeCents, taxIncludedCents, rmaReserveCents };
}

/**
 * R-DROP-02: Calcula floor price y precio al público garantizando margen neto >= minMarginBps.
 * Si el precio recomendado cae debajo del piso de seguridad, marca isSellable = false.
 */
export function calculateSafeRetailPrice(input: PricingInput): PricingResult {
  const baseLanded = addMoney(input.supplierCostCents, input.estimatedShippingCents);
  const rmaReserve = applyBasisPoints(input.supplierCostCents, input.rmaReserveBps, 'ceil');
  const hardBase = addMoney(addMoney(baseLanded, rmaReserve), input.paymentFixedFeeCents);

  // Multiplicador bruto para cubrir pasarela + margen sobre base + IVA
  const floorNetMultiplierBps = 10000 + input.minMarginBps + input.paymentFeeBps;
  const floorExTax = applyBasisPoints(hardBase, floorNetMultiplierBps, 'ceil');
  const floorPriceCents = applyBasisPoints(floorExTax, 10000 + input.taxBps, 'ceil');

  const targetNetMultiplierBps = 10000 + input.targetMarginBps + input.paymentFeeBps;
  const targetExTax = applyBasisPoints(hardBase, targetNetMultiplierBps, 'ceil');
  const targetRetailCents = applyBasisPoints(targetExTax, 10000 + input.taxBps, 'ceil');

  const recommendedRetailCents =
    input.competitorPriceCents !== undefined && input.competitorPriceCents < targetRetailCents
      ? input.competitorPriceCents
      : targetRetailCents;

  const costs = estimateGatewayAndTaxes(recommendedRetailCents, input);
  const totalOutflow =
    baseLanded + costs.gatewayFeeCents + costs.taxIncludedCents + costs.rmaReserveCents;
  const projectedNetProfitCents = recommendedRetailCents - totalOutflow;
  const projectedMarginBps =
    recommendedRetailCents > 0
      ? Math.floor((projectedNetProfitCents * 10000) / recommendedRetailCents)
      : 0;

  const isSellable =
    recommendedRetailCents >= floorPriceCents &&
    projectedNetProfitCents > 0 &&
    projectedMarginBps >= input.minMarginBps;

  return {
    floorPriceCents,
    recommendedRetailCents,
    projectedNetProfitCents,
    projectedMarginBps,
    isSellable,
  };
}
