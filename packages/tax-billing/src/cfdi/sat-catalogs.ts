import type { PaymentMethodKind } from '@repo/contracts';
import {
  TaxBillingDomainError,
  type CustomerTaxProfileInput,
  type SatFormaPago,
  type SatMetodoPago,
  type SatRegimenFiscal,
  type SatUsoCfdi,
} from '../contracts/index.js';

export const GENERIC_MX_PUBLIC_RFC = 'XAXX010101000' as const;
export const GENERIC_MX_FOREIGN_RFC = 'XEXX010101000' as const;

const MX_RFC_MORAL_REGEX = /^[A-ZÑ&]{3}\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[A-Z0-9]{3}$/;
const MX_RFC_FISICA_REGEX = /^[A-ZÑ&]{4}\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[A-Z0-9]{3}$/;

export function isValidMexicanRfc(rawRfc: string): boolean {
  const rfc = rawRfc.trim().toUpperCase();
  if (rfc === GENERIC_MX_PUBLIC_RFC || rfc === GENERIC_MX_FOREIGN_RFC) {
    return true;
  }
  return MX_RFC_MORAL_REGEX.test(rfc) || MX_RFC_FISICA_REGEX.test(rfc);
}

export function assertValidMexicanRfc(rawRfc: string): string {
  const normalized = rawRfc.trim().toUpperCase();
  if (!isValidMexicanRfc(normalized)) {
    throw new TaxBillingDomainError(
      'INVALID_RFC',
      `RFC mexicano inválido para CFDI 4.0: "${rawRfc}"`,
      400,
      { rfc: rawRfc },
    );
  }
  return normalized;
}

const PERSONA_MORAL_REGIMES = new Set<SatRegimenFiscal>(['601', '603', '626']);
const PERSONA_FISICA_REGIMES = new Set<SatRegimenFiscal>([
  '605',
  '606',
  '608',
  '611',
  '612',
  '614',
  '616',
  '621',
  '625',
  '626',
]);

export function assertValidSatCfdi40Receiver(input: {
  taxId: string;
  legalName: string;
  taxRegime: SatRegimenFiscal;
  usoCfdi: SatUsoCfdi;
  postalCode: string;
  countryCode: 'MX' | 'US' | 'OTHER';
}): void {
  if (input.countryCode === 'MX') {
    const rfc = assertValidMexicanRfc(input.taxId);
    if (!/^\d{5}$/.test(input.postalCode)) {
      throw new TaxBillingDomainError(
        'INVALID_TAX_PROFILE',
        `DomicilioFiscalReceptor en México debe ser código postal de 5 dígitos (recibido "${input.postalCode}")`,
        400,
      );
    }

    if (rfc === GENERIC_MX_PUBLIC_RFC || rfc === GENERIC_MX_FOREIGN_RFC) {
      if (input.taxRegime !== '616' && input.taxRegime !== '610') {
        throw new TaxBillingDomainError(
          'INVALID_SAT_CATALOG_COMBINATION',
          `CFDI 4.0: RFC genérico ${rfc} requiere Régimen Fiscal 616 (Sin obligaciones) o 610 (Extranjero); recibido ${input.taxRegime}`,
          400,
        );
      }
      if (input.usoCfdi !== 'S01') {
        throw new TaxBillingDomainError(
          'INVALID_SAT_CATALOG_COMBINATION',
          `CFDI 4.0: RFC genérico ${rfc} requiere UsoCFDI S01 (Sin efectos fiscales); recibido ${input.usoCfdi}`,
          400,
        );
      }
      return;
    }

    const isMoral = rfc.length === 12;
    if (isMoral && !PERSONA_MORAL_REGIMES.has(input.taxRegime)) {
      throw new TaxBillingDomainError(
        'INVALID_SAT_CATALOG_COMBINATION',
        `CFDI 4.0: RFC Persona Moral (${rfc}) incompatible con Régimen ${input.taxRegime}`,
        400,
      );
    }
    if (!isMoral && !PERSONA_FISICA_REGIMES.has(input.taxRegime)) {
      throw new TaxBillingDomainError(
        'INVALID_SAT_CATALOG_COMBINATION',
        `CFDI 4.0: RFC Persona Física (${rfc}) incompatible con Régimen ${input.taxRegime}`,
        400,
      );
    }
  } else {
    if (input.taxId.trim().length < 4) {
      throw new TaxBillingDomainError(
        'INVALID_TAX_PROFILE',
        'El identificador fiscal del receptor debe tener al menos 4 caracteres',
        400,
      );
    }
  }

  if (input.legalName.trim().length < 2) {
    throw new TaxBillingDomainError(
      'INVALID_TAX_PROFILE',
      'La razón social o nombre legal del receptor es obligatorio',
      400,
    );
  }
}

export function mapPaymentMethodToSatFormaPago(
  paymentMethodKind: PaymentMethodKind,
): { formaPago: SatFormaPago; metodoPago: SatMetodoPago } {
  switch (paymentMethodKind) {
    case 'card':
    case 'msi':
    case 'apple_pay':
    case 'google_pay':
      return { formaPago: '04', metodoPago: 'PUE' };
    case 'spei':
      return { formaPago: '03', metodoPago: 'PUE' };
    case 'oxxo':
      return { formaPago: '01', metodoPago: 'PUE' };
  }
}

export function buildDefaultPublicGeneralMxProfile(emitterPostalCode: string): {
  taxId: string;
  legalName: string;
  taxRegime: SatRegimenFiscal;
  usoCfdi: SatUsoCfdi;
  postalCode: string;
} {
  return {
    taxId: GENERIC_MX_PUBLIC_RFC,
    legalName: 'PUBLICO EN GENERAL',
    taxRegime: '616',
    usoCfdi: 'S01',
    postalCode: emitterPostalCode,
  };
}

export function normalizeTaxProfileDefaults(input: CustomerTaxProfileInput): {
  countryCode: 'MX' | 'US' | 'OTHER';
  taxId: string;
  legalName: string;
  taxRegime: SatRegimenFiscal;
  defaultUsoCfdi: SatUsoCfdi;
  fiscalPostalCode: string;
} {
  const taxId = input.taxId.trim().toUpperCase();
  const legalName = input.legalName.trim().toUpperCase();
  const countryCode = input.countryCode ?? 'MX';

  if (countryCode === 'MX' && taxId === GENERIC_MX_PUBLIC_RFC) {
    return {
      countryCode,
      taxId,
      legalName: legalName || 'PUBLICO EN GENERAL',
      taxRegime: input.taxRegime ?? '616',
      defaultUsoCfdi: input.defaultUsoCfdi ?? 'S01',
      fiscalPostalCode: input.fiscalPostalCode.trim(),
    };
  }

  const defaultRegime: SatRegimenFiscal =
    countryCode === 'US' ? 'US_RETAIL' : taxId.length === 12 ? '601' : '612';

  return {
    countryCode,
    taxId,
    legalName,
    taxRegime: input.taxRegime ?? defaultRegime,
    defaultUsoCfdi: input.defaultUsoCfdi ?? 'G01',
    fiscalPostalCode: input.fiscalPostalCode.trim(),
  };
}
