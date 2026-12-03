import {
  TaxBillingDomainError,
  type NormalizedTaxDestinationAddress,
  type TaxableLineCategory,
} from '../contracts/index.js';

export interface JurisdictionTaxPolicy {
  enableMxBorderStimulus?: boolean | undefined;
  customUsStateRules?: Record<string, UsStateTaxRateRule> | undefined;
}

export interface UsStateTaxRateRule {
  stateCode: string;
  stateName: string;
  hardwareBps: number;
  laborBps: number;
  shippingBps: number;
  ruleCode: string;
}

export interface ResolvedCategoryTaxRate {
  taxRateBps: number;
  taxRuleApplied: string;
  satTaxObject: '01' | '02' | '03';
  isTaxExempt: boolean;
}

export interface ResolvedJurisdictionContext {
  countryCode: string;
  stateCode: string;
  stateName: string;
  postalCode: string;
  taxRegimeCode: string;
  borderZoneApplied: boolean;
  resolveCategoryRate(category: TaxableLineCategory): ResolvedCategoryTaxRate;
}

/**
 * Estímulo Fiscal Región Fronteriza Norte / Sur (Decreto DOF México — IVA 8% vs 16%).
 * Códigos postales fronterizos representativos (Baja California, Sonora frontera, Juárez,
 * Coahuila norte, Tamaulipas frontera, Chiapas frontera, Quintana Roo).
 */
function isMxBorderStimulusPostalCode(postalCode: string): boolean {
  const num = Number.parseInt(postalCode, 10);
  if (Number.isNaN(num)) return false;

  // Baja California completo (21000-22999)
  if (num >= 21000 && num <= 22999) return true;
  // Coahuila frontera (Acuña 26200-26299, Piedras Negras 26000-26099)
  if ((num >= 26000 && num <= 26099) || (num >= 26200 && num <= 26299)) return true;
  // Chiapas frontera sur (Tapachula/Suchiate 30700-30899)
  if (num >= 30700 && num <= 30899) return true;
  // Chihuahua frontera (Ciudad Juárez 32000-32999)
  if (num >= 32000 && num <= 32999) return true;
  // Quintana Roo estímulo frontera sur (Chetumal 77000-77999)
  if (num >= 77000 && num <= 77999) return true;
  // Sonora frontera (San Luis RC 83400-83539, Agua Prieta 84200-84299, Nogales 84000-84099)
  if (
    (num >= 83400 && num <= 83539) ||
    (num >= 84000 && num <= 84099) ||
    (num >= 84200 && num <= 84299)
  ) {
    return true;
  }
  // Tamaulipas frontera (Matamoros 87300-87599, Nuevo Laredo 88000-88299, Reynosa 88500-88799)
  if (
    (num >= 87300 && num <= 87599) ||
    (num >= 88000 && num <= 88299) ||
    (num >= 88500 && num <= 88799)
  ) {
    return true;
  }

  return false;
}

const US_STATE_RULES: Record<string, UsStateTaxRateRule> = {
  AK: { stateCode: 'AK', stateName: 'Alaska', hardwareBps: 0, laborBps: 0, shippingBps: 0, ruleCode: 'US_AK_NO_STATE_TAX' },
  AL: { stateCode: 'AL', stateName: 'Alabama', hardwareBps: 400, laborBps: 0, shippingBps: 400, ruleCode: 'US_AL_SALES_TAX_400' },
  AR: { stateCode: 'AR', stateName: 'Arkansas', hardwareBps: 650, laborBps: 650, shippingBps: 650, ruleCode: 'US_AR_SALES_TAX_650' },
  AZ: { stateCode: 'AZ', stateName: 'Arizona', hardwareBps: 560, laborBps: 0, shippingBps: 0, ruleCode: 'US_AZ_TPT_560' },
  CA: { stateCode: 'CA', stateName: 'California', hardwareBps: 725, laborBps: 0, shippingBps: 0, ruleCode: 'US_CA_SALES_TAX_725' },
  CO: { stateCode: 'CO', stateName: 'Colorado', hardwareBps: 290, laborBps: 0, shippingBps: 0, ruleCode: 'US_CO_SALES_TAX_290' },
  CT: { stateCode: 'CT', stateName: 'Connecticut', hardwareBps: 635, laborBps: 635, shippingBps: 635, ruleCode: 'US_CT_SALES_TAX_635' },
  DC: { stateCode: 'DC', stateName: 'District of Columbia', hardwareBps: 600, laborBps: 600, shippingBps: 600, ruleCode: 'US_DC_SALES_TAX_600' },
  DE: { stateCode: 'DE', stateName: 'Delaware', hardwareBps: 0, laborBps: 0, shippingBps: 0, ruleCode: 'US_DE_NO_SALES_TAX' },
  FL: { stateCode: 'FL', stateName: 'Florida', hardwareBps: 600, laborBps: 0, shippingBps: 0, ruleCode: 'US_FL_SALES_TAX_600' },
  GA: { stateCode: 'GA', stateName: 'Georgia', hardwareBps: 400, laborBps: 0, shippingBps: 400, ruleCode: 'US_GA_SALES_TAX_400' },
  HI: { stateCode: 'HI', stateName: 'Hawaii', hardwareBps: 400, laborBps: 400, shippingBps: 400, ruleCode: 'US_HI_GET_400' },
  IA: { stateCode: 'IA', stateName: 'Iowa', hardwareBps: 600, laborBps: 600, shippingBps: 0, ruleCode: 'US_IA_SALES_TAX_600' },
  ID: { stateCode: 'ID', stateName: 'Idaho', hardwareBps: 600, laborBps: 0, shippingBps: 0, ruleCode: 'US_ID_SALES_TAX_600' },
  IL: { stateCode: 'IL', stateName: 'Illinois', hardwareBps: 625, laborBps: 0, shippingBps: 0, ruleCode: 'US_IL_ROT_625' },
  IN: { stateCode: 'IN', stateName: 'Indiana', hardwareBps: 700, laborBps: 0, shippingBps: 700, ruleCode: 'US_IN_SALES_TAX_700' },
  KS: { stateCode: 'KS', stateName: 'Kansas', hardwareBps: 650, laborBps: 650, shippingBps: 650, ruleCode: 'US_KS_SALES_TAX_650' },
  KY: { stateCode: 'KY', stateName: 'Kentucky', hardwareBps: 600, laborBps: 0, shippingBps: 600, ruleCode: 'US_KY_SALES_TAX_600' },
  LA: { stateCode: 'LA', stateName: 'Louisiana', hardwareBps: 445, laborBps: 445, shippingBps: 0, ruleCode: 'US_LA_SALES_TAX_445' },
  MA: { stateCode: 'MA', stateName: 'Massachusetts', hardwareBps: 625, laborBps: 0, shippingBps: 0, ruleCode: 'US_MA_SALES_TAX_625' },
  MD: { stateCode: 'MD', stateName: 'Maryland', hardwareBps: 600, laborBps: 0, shippingBps: 0, ruleCode: 'US_MD_SALES_TAX_600' },
  ME: { stateCode: 'ME', stateName: 'Maine', hardwareBps: 550, laborBps: 0, shippingBps: 0, ruleCode: 'US_ME_SALES_TAX_550' },
  MI: { stateCode: 'MI', stateName: 'Michigan', hardwareBps: 600, laborBps: 0, shippingBps: 600, ruleCode: 'US_MI_SALES_TAX_600' },
  MN: { stateCode: 'MN', stateName: 'Minnesota', hardwareBps: 688, laborBps: 0, shippingBps: 688, ruleCode: 'US_MN_SALES_TAX_688' },
  MO: { stateCode: 'MO', stateName: 'Missouri', hardwareBps: 423, laborBps: 0, shippingBps: 0, ruleCode: 'US_MO_SALES_TAX_423' },
  MS: { stateCode: 'MS', stateName: 'Mississippi', hardwareBps: 700, laborBps: 700, shippingBps: 700, ruleCode: 'US_MS_SALES_TAX_700' },
  MT: { stateCode: 'MT', stateName: 'Montana', hardwareBps: 0, laborBps: 0, shippingBps: 0, ruleCode: 'US_MT_NO_SALES_TAX' },
  NC: { stateCode: 'NC', stateName: 'North Carolina', hardwareBps: 475, laborBps: 475, shippingBps: 475, ruleCode: 'US_NC_SALES_TAX_475' },
  ND: { stateCode: 'ND', stateName: 'North Dakota', hardwareBps: 500, laborBps: 0, shippingBps: 500, ruleCode: 'US_ND_SALES_TAX_500' },
  NE: { stateCode: 'NE', stateName: 'Nebraska', hardwareBps: 550, laborBps: 550, shippingBps: 550, ruleCode: 'US_NE_SALES_TAX_550' },
  NH: { stateCode: 'NH', stateName: 'New Hampshire', hardwareBps: 0, laborBps: 0, shippingBps: 0, ruleCode: 'US_NH_NO_SALES_TAX' },
  NJ: { stateCode: 'NJ', stateName: 'New Jersey', hardwareBps: 663, laborBps: 663, shippingBps: 663, ruleCode: 'US_NJ_SALES_TAX_663' },
  NM: { stateCode: 'NM', stateName: 'New Mexico', hardwareBps: 488, laborBps: 488, shippingBps: 488, ruleCode: 'US_NM_GRT_488' },
  NV: { stateCode: 'NV', stateName: 'Nevada', hardwareBps: 685, laborBps: 0, shippingBps: 0, ruleCode: 'US_NV_SALES_TAX_685' },
  NY: { stateCode: 'NY', stateName: 'New York', hardwareBps: 400, laborBps: 400, shippingBps: 400, ruleCode: 'US_NY_SALES_TAX_400' },
  OH: { stateCode: 'OH', stateName: 'Ohio', hardwareBps: 575, laborBps: 575, shippingBps: 575, ruleCode: 'US_OH_SALES_TAX_575' },
  OK: { stateCode: 'OK', stateName: 'Oklahoma', hardwareBps: 450, laborBps: 0, shippingBps: 0, ruleCode: 'US_OK_SALES_TAX_450' },
  OR: { stateCode: 'OR', stateName: 'Oregon', hardwareBps: 0, laborBps: 0, shippingBps: 0, ruleCode: 'US_OR_NO_SALES_TAX' },
  PA: { stateCode: 'PA', stateName: 'Pennsylvania', hardwareBps: 600, laborBps: 600, shippingBps: 600, ruleCode: 'US_PA_SALES_TAX_600' },
  RI: { stateCode: 'RI', stateName: 'Rhode Island', hardwareBps: 700, laborBps: 0, shippingBps: 700, ruleCode: 'US_RI_SALES_TAX_700' },
  SC: { stateCode: 'SC', stateName: 'South Carolina', hardwareBps: 600, laborBps: 0, shippingBps: 600, ruleCode: 'US_SC_SALES_TAX_600' },
  SD: { stateCode: 'SD', stateName: 'South Dakota', hardwareBps: 420, laborBps: 420, shippingBps: 420, ruleCode: 'US_SD_SALES_TAX_420' },
  TN: { stateCode: 'TN', stateName: 'Tennessee', hardwareBps: 700, laborBps: 700, shippingBps: 700, ruleCode: 'US_TN_SALES_TAX_700' },
  TX: { stateCode: 'TX', stateName: 'Texas', hardwareBps: 625, laborBps: 625, shippingBps: 625, ruleCode: 'US_TX_SALES_TAX_625' },
  UT: { stateCode: 'UT', stateName: 'Utah', hardwareBps: 610, laborBps: 610, shippingBps: 0, ruleCode: 'US_UT_SALES_TAX_610' },
  VA: { stateCode: 'VA', stateName: 'Virginia', hardwareBps: 530, laborBps: 0, shippingBps: 0, ruleCode: 'US_VA_SALES_TAX_530' },
  VT: { stateCode: 'VT', stateName: 'Vermont', hardwareBps: 600, laborBps: 0, shippingBps: 600, ruleCode: 'US_VT_SALES_TAX_600' },
  WA: { stateCode: 'WA', stateName: 'Washington', hardwareBps: 650, laborBps: 650, shippingBps: 650, ruleCode: 'US_WA_SALES_TAX_650' },
  WI: { stateCode: 'WI', stateName: 'Wisconsin', hardwareBps: 500, laborBps: 500, shippingBps: 500, ruleCode: 'US_WI_SALES_TAX_500' },
  WV: { stateCode: 'WV', stateName: 'West Virginia', hardwareBps: 600, laborBps: 600, shippingBps: 600, ruleCode: 'US_WV_SALES_TAX_600' },
  WY: { stateCode: 'WY', stateName: 'Wyoming', hardwareBps: 400, laborBps: 400, shippingBps: 0, ruleCode: 'US_WY_SALES_TAX_400' },
};

const US_STATE_NAME_INDEX = new Map<string, string>(
  Object.values(US_STATE_RULES).flatMap((rule) => [
    [rule.stateCode.toUpperCase(), rule.stateCode],
    [rule.stateName.toUpperCase(), rule.stateCode],
  ]),
);

function normalizeStateKey(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '');
}

export function resolveTaxJurisdiction(
  address: NormalizedTaxDestinationAddress,
  policy: JurisdictionTaxPolicy = {},
): ResolvedJurisdictionContext {
  const country = address.countryCode.toUpperCase();

  if (country === 'MX') {
    const borderEnabled = policy.enableMxBorderStimulus !== false;
    const isBorder = borderEnabled && isMxBorderStimulusPostalCode(address.postalCode);
    const rateBps = isBorder ? 800 : 1600;
    const taxRegimeCode = isBorder ? 'MX_IVA_BORDER_8' : 'MX_IVA_STANDARD_16';

    return {
      countryCode: 'MX',
      stateCode: normalizeStateKey(address.state).slice(0, 16),
      stateName: address.state.trim(),
      postalCode: address.postalCode,
      taxRegimeCode,
      borderZoneApplied: isBorder,
      resolveCategoryRate(category) {
        const suffix = category === 'LABOR' ? 'LABOR' : category === 'SHIPPING' ? 'SHIPPING' : 'GOODS';
        return {
          taxRateBps: rateBps,
          taxRuleApplied: `${taxRegimeCode}_${suffix}`,
          satTaxObject: '02',
          isTaxExempt: false,
        };
      },
    };
  }

  if (country === 'US') {
    const normalizedInput = normalizeStateKey(address.state);
    const custom =
      policy.customUsStateRules?.[normalizedInput] ??
      policy.customUsStateRules?.[address.state.toUpperCase()];
    const stateCode = custom?.stateCode ?? US_STATE_NAME_INDEX.get(normalizedInput);
    const rule = custom ?? (stateCode ? US_STATE_RULES[stateCode] : undefined);

    if (!rule) {
      throw new TaxBillingDomainError(
        'UNSUPPORTED_JURISDICTION',
        `Estado de EE. UU. no reconocido para cálculo fiscal: "${address.state}"`,
        400,
        { countryCode: country, state: address.state },
      );
    }

    return {
      countryCode: 'US',
      stateCode: rule.stateCode,
      stateName: rule.stateName,
      postalCode: address.postalCode,
      taxRegimeCode: rule.ruleCode,
      borderZoneApplied: false,
      resolveCategoryRate(category) {
        if (category === 'LABOR') {
          return {
            taxRateBps: rule.laborBps,
            taxRuleApplied:
              rule.laborBps === 0 ? `${rule.ruleCode}_LABOR_EXEMPT` : `${rule.ruleCode}_LABOR_TAXABLE`,
            satTaxObject: rule.laborBps === 0 ? '01' : '02',
            isTaxExempt: rule.laborBps === 0,
          };
        }
        if (category === 'SHIPPING') {
          return {
            taxRateBps: rule.shippingBps,
            taxRuleApplied:
              rule.shippingBps === 0
                ? `${rule.ruleCode}_SHIPPING_EXEMPT`
                : `${rule.ruleCode}_SHIPPING_TAXABLE`,
            satTaxObject: rule.shippingBps === 0 ? '01' : '02',
            isTaxExempt: rule.shippingBps === 0,
          };
        }
        return {
          taxRateBps: rule.hardwareBps,
          taxRuleApplied:
            rule.hardwareBps === 0
              ? `${rule.ruleCode}_HARDWARE_EXEMPT`
              : `${rule.ruleCode}_HARDWARE_TAXABLE`,
          satTaxObject: rule.hardwareBps === 0 ? '01' : '02',
          isTaxExempt: rule.hardwareBps === 0,
        };
      },
    };
  }

  // Exportación internacional (tasa 0% IVA exportación / comercio exterior)
  return {
    countryCode: country,
    stateCode: normalizeStateKey(address.state).slice(0, 16),
    stateName: address.state.trim(),
    postalCode: address.postalCode,
    taxRegimeCode: 'EXPORT_ZERO_RATE_0',
    borderZoneApplied: false,
    resolveCategoryRate(category) {
      return {
        taxRateBps: 0,
        taxRuleApplied: `EXPORT_ZERO_RATE_${category}`,
        satTaxObject: '02',
        isTaxExempt: true,
      };
    },
  };
}

export function listSupportedUsStateRules(): UsStateTaxRateRule[] {
  return Object.values(US_STATE_RULES);
}
