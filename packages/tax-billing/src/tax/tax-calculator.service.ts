import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  BPS_SCALE,
  type CurrencyISO,
  type MoneyCents,
  type RoundingMode,
} from '@repo/contracts';
import {
  addMoney,
  applyBasisPoints,
  divideBigIntRounded,
  multiplyMoneyInt,
  subtractMoney,
  toMoneyCents,
} from '@repo/domain';
import {
  TaxBillingDomainError,
  TaxCalculationDTOSchema,
  TaxDestinationAddressSchema,
  TaxableLineInputSchema,
  type CategoryTaxBreakdown,
  type ParsedTaxableLineInput,
  type TaxCalculationDTO,
  type TaxDestinationAddress,
  type TaxableLineCategory,
  type TaxableLineInput,
  type TaxableLineResult,
} from '../contracts/index.js';
import {
  resolveTaxJurisdiction,
  type JurisdictionTaxPolicy,
} from './jurisdiction-rules.js';

export interface CalculateOrderTaxesOptions {
  priceIncludesTax?: boolean | undefined;
  roundingMode?: RoundingMode | undefined;
  currency?: CurrencyISO | undefined;
  jurisdictionPolicy?: JurisdictionTaxPolicy | undefined;
  calculationId?: string | undefined;
  now?: (() => Date) | undefined;
}

const DEFAULT_SAT_PRODSERV_BY_CATEGORY: Record<TaxableLineCategory, string> = {
  HARDWARE: '43211500',
  PART_LOCAL: '43201800',
  PART_DROPSHIP: '43201800',
  LABOR: '81111800',
  SHIPPING: '78102200',
};

const DEFAULT_SAT_UNIT_BY_CATEGORY: Record<TaxableLineCategory, string> = {
  HARDWARE: 'H87',
  PART_LOCAL: 'H87',
  PART_DROPSHIP: 'H87',
  LABOR: 'E48',
  SHIPPING: 'E48',
};

function extractIncludedTaxCents(
  grossCents: MoneyCents,
  taxRateBps: number,
  rounding: RoundingMode,
  currency: CurrencyISO,
): MoneyCents {
  if (grossCents === 0 || taxRateBps === 0) {
    return toMoneyCents(0, currency);
  }
  const num = BigInt(grossCents) * BigInt(taxRateBps);
  const den = BigInt(BPS_SCALE + taxRateBps);
  const tax = divideBigIntRounded(num, den, rounding);
  return toMoneyCents(Number(tax), currency);
}

function emptyCategoryBreakdown(currency: CurrencyISO): CategoryTaxBreakdown {
  const zero = toMoneyCents(0, currency);
  return {
    lineCount: 0,
    subtotalExTaxCents: zero,
    taxCents: zero,
    totalWithTaxCents: zero,
  };
}

function accumulateCategoryBreakdown(
  acc: CategoryTaxBreakdown,
  line: TaxableLineResult,
): void {
  acc.lineCount += 1;
  acc.subtotalExTaxCents = addMoney(acc.subtotalExTaxCents, line.subtotalExTaxCents);
  acc.taxCents = addMoney(acc.taxCents, line.taxCents);
  acc.totalWithTaxCents = addMoney(acc.totalWithTaxCents, line.totalWithTaxCents);
}

/**
 * Calculadora fiscal determinista síncrona (cero floats R-ARCH-01).
 * Soporta desglose exacto por ítem y categoría (`HARDWARE`, `PART_LOCAL`, `PART_DROPSHIP`,
 * `LABOR`, `SHIPPING`) con IVA México 16%/8%, Sales Tax estatal en EE. UU. y Exportación 0%.
 */
export function calculateOrderTaxesSync(
  rawLines: readonly TaxableLineInput[],
  rawDestinationAddress: TaxDestinationAddress,
  options: CalculateOrderTaxesOptions = {},
): TaxCalculationDTO {
  const parsedLinesResult = z
    .array(TaxableLineInputSchema)
    .min(1, 'Se requiere al menos una línea gravable o exenta para calcular impuestos')
    .safeParse(rawLines);

  if (!parsedLinesResult.success) {
    throw new TaxBillingDomainError(
      'INVALID_TAX_INPUT',
      `Líneas fiscales inválidas: ${parsedLinesResult.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      400,
      { issues: parsedLinesResult.error.issues },
    );
  }

  const parsedAddressResult = TaxDestinationAddressSchema.safeParse(rawDestinationAddress);
  if (!parsedAddressResult.success) {
    throw new TaxBillingDomainError(
      'INVALID_TAX_INPUT',
      `Dirección destino inválida para cálculo fiscal: ${parsedAddressResult.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      400,
      { issues: parsedAddressResult.error.issues },
    );
  }

  const lines: ParsedTaxableLineInput[] = parsedLinesResult.data;
  const destination = parsedAddressResult.data;
  const jurisdiction = resolveTaxJurisdiction(destination, options.jurisdictionPolicy);

  const currency: CurrencyISO = options.currency ?? lines[0]?.currency ?? 'MXN';
  for (const line of lines) {
    if (line.currency !== currency) {
      throw new TaxBillingDomainError(
        'INVALID_TAX_INPUT',
        `Todas las líneas del comprobante deben compartir moneda (${currency} vs ${line.currency})`,
        400,
      );
    }
  }

  const defaultPriceIncludesTax =
    options.priceIncludesTax ?? jurisdiction.countryCode === 'MX';
  const roundingMode: RoundingMode = options.roundingMode ?? 'half-even';

  const hardware = emptyCategoryBreakdown(currency);
  const partsLocal = emptyCategoryBreakdown(currency);
  const partsDropship = emptyCategoryBreakdown(currency);
  const labor = emptyCategoryBreakdown(currency);
  const shipping = emptyCategoryBreakdown(currency);

  let subtotalExTaxCents = toMoneyCents(0, currency);
  let taxTotalCents = toMoneyCents(0, currency);
  let grandTotalCents = toMoneyCents(0, currency);

  const computedLines: TaxableLineResult[] = lines.map((line, index) => {
    const resolvedRule = jurisdiction.resolveCategoryRate(line.taxCategory);

    let effectiveRateBps = resolvedRule.taxRateBps;
    let taxRuleApplied = resolvedRule.taxRuleApplied;
    let satTaxObject = resolvedRule.satTaxObject;
    let isTaxExempt = resolvedRule.isTaxExempt;

    if (line.isTaxExempt) {
      effectiveRateBps = 0;
      taxRuleApplied = 'LINE_EXPLICIT_EXEMPT';
      satTaxObject = '01';
      isTaxExempt = true;
    } else if (line.overrideTaxBps !== undefined) {
      effectiveRateBps = line.overrideTaxBps;
      taxRuleApplied = `OVERRIDE_${line.overrideTaxBps}_BPS`;
      isTaxExempt = effectiveRateBps === 0;
      satTaxObject = effectiveRateBps === 0 ? '01' : '02';
    }

    const linePriceIncludesTax = line.priceIncludesTax ?? defaultPriceIncludesTax;
    const baseMultiply = multiplyMoneyInt(line.unitAmountCents, line.quantity);

    let lineSubtotalExTaxCents: MoneyCents;
    let lineTaxCents: MoneyCents;
    let lineTotalWithTaxCents: MoneyCents;

    if (linePriceIncludesTax) {
      lineTotalWithTaxCents = baseMultiply;
      lineTaxCents = extractIncludedTaxCents(
        lineTotalWithTaxCents,
        effectiveRateBps,
        roundingMode,
        currency,
      );
      lineSubtotalExTaxCents = subtractMoney(lineTotalWithTaxCents, lineTaxCents);
    } else {
      lineSubtotalExTaxCents = baseMultiply;
      lineTaxCents = applyBasisPoints(lineSubtotalExTaxCents, effectiveRateBps, roundingMode);
      lineTotalWithTaxCents = addMoney(lineSubtotalExTaxCents, lineTaxCents);
    }

    const unitExTaxBig = divideBigIntRounded(
      BigInt(lineSubtotalExTaxCents),
      BigInt(line.quantity),
      roundingMode,
    );
    const unitSubtotalExTaxCents = toMoneyCents(Number(unitExTaxBig), currency);

    const computed: TaxableLineResult = {
      lineId: line.lineId ?? `tax-line-${index + 1}`,
      productId: line.productId ?? null,
      mpn: line.mpn ?? null,
      description: line.description,
      taxCategory: line.taxCategory,
      satProdServCode:
        line.satProdServCode ?? DEFAULT_SAT_PRODSERV_BY_CATEGORY[line.taxCategory],
      satUnitCode: line.satUnitCode ?? DEFAULT_SAT_UNIT_BY_CATEGORY[line.taxCategory],
      satTaxObject,
      quantity: line.quantity,
      unitSubtotalExTaxCents,
      subtotalExTaxCents: lineSubtotalExTaxCents,
      taxRateBps: effectiveRateBps,
      taxCents: lineTaxCents,
      totalWithTaxCents: lineTotalWithTaxCents,
      taxRuleApplied,
      isTaxExempt,
    };

    subtotalExTaxCents = addMoney(subtotalExTaxCents, lineSubtotalExTaxCents);
    taxTotalCents = addMoney(taxTotalCents, lineTaxCents);
    grandTotalCents = addMoney(grandTotalCents, lineTotalWithTaxCents);

    switch (line.taxCategory) {
      case 'HARDWARE':
        accumulateCategoryBreakdown(hardware, computed);
        break;
      case 'PART_LOCAL':
        accumulateCategoryBreakdown(partsLocal, computed);
        accumulateCategoryBreakdown(hardware, computed);
        break;
      case 'PART_DROPSHIP':
        accumulateCategoryBreakdown(partsDropship, computed);
        accumulateCategoryBreakdown(hardware, computed);
        break;
      case 'LABOR':
        accumulateCategoryBreakdown(labor, computed);
        break;
      case 'SHIPPING':
        accumulateCategoryBreakdown(shipping, computed);
        break;
    }

    return computed;
  });

  const now = (options.now ?? (() => new Date()))();

  return TaxCalculationDTOSchema.parse({
    calculationId: options.calculationId ?? randomUUID(),
    jurisdiction: {
      countryCode: jurisdiction.countryCode,
      stateCode: jurisdiction.stateCode,
      stateName: jurisdiction.stateName,
      postalCode: jurisdiction.postalCode,
      taxRegimeCode: jurisdiction.taxRegimeCode,
      borderZoneApplied: jurisdiction.borderZoneApplied,
    },
    currency,
    priceIncludesTax: defaultPriceIncludesTax,
    roundingMode,
    lines: computedLines,
    breakdownByCategory: {
      hardware,
      partsLocal,
      partsDropship,
      labor,
      shipping,
    },
    subtotalExTaxCents,
    taxTotalCents,
    grandTotalCents,
    calculatedAtIso: now.toISOString(),
  });
}
