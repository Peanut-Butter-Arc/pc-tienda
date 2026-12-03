import { z } from 'zod';
import {
  BasisPointsSchema,
  CurrencyISOSchema,
  DomainError,
  MoneyCentsSchema,
  type OrderStatusSchema,
  type PaymentGatewaySchema,
  type PaymentMethodKindSchema,
  type PaymentStatusSchema,
  RoundingModeSchema,
  type CurrencyISO,
  type DomainErrorCode,
  type MoneyCents,
} from '@repo/contracts';

export const TAX_BILLING_ERROR_TO_DOMAIN_CODE: Record<string, DomainErrorCode> = {
  TAX_CALCULATION_ERROR: 'VALIDATION_ERROR',
  INVALID_TAX_INPUT: 'VALIDATION_ERROR',
  UNSUPPORTED_JURISDICTION: 'VALIDATION_ERROR',
  INVALID_RFC: 'VALIDATION_ERROR',
  INVALID_TAX_PROFILE: 'VALIDATION_ERROR',
  INVALID_SAT_CATALOG_COMBINATION: 'VALIDATION_ERROR',
  TAX_RECONCILIATION_MISMATCH: 'CONFLICT',
  ORDER_NOT_FOUND: 'NOT_FOUND',
  INVOICE_NOT_FOUND: 'NOT_FOUND',
  TAX_PROFILE_NOT_FOUND: 'NOT_FOUND',
  ORDER_HELD_BY_FRAUD: 'FRAUD_BLOCKED',
  PAYMENT_NOT_CAPTURED: 'CONFLICT',
  INVOICE_NOT_ELIGIBLE: 'CONFLICT',
  INVOICE_ALREADY_CANCELLED: 'CONFLICT',
  FISCAL_PAC_UNAVAILABLE: 'SUPPLIER_UNAVAILABLE',
  FISCAL_CONFIG_ERROR: 'VALIDATION_ERROR',
};

function resolveTaxDomainCode(taxCode: string, statusCode: number): DomainErrorCode {
  const mapped = TAX_BILLING_ERROR_TO_DOMAIN_CODE[taxCode];
  if (mapped) return mapped;
  if (statusCode === 401) return 'UNAUTHORIZED';
  if (statusCode === 403) return 'FORBIDDEN';
  if (statusCode === 404) return 'NOT_FOUND';
  if (statusCode === 409) return 'CONFLICT';
  if (statusCode === 503) return 'SUPPLIER_UNAVAILABLE';
  return 'VALIDATION_ERROR';
}

export class TaxBillingDomainError extends DomainError {
  public readonly taxCode: string;

  constructor(
    taxCode: string,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>,
    correlationId?: string,
  ) {
    super(
      resolveTaxDomainCode(taxCode, statusCode),
      message,
      statusCode,
      { taxCode, ...details },
      correlationId,
    );
    this.taxCode = taxCode;
  }
}

export const TaxableLineCategorySchema = z.enum([
  'HARDWARE',
  'PART_LOCAL',
  'PART_DROPSHIP',
  'LABOR',
  'SHIPPING',
]);
export type TaxableLineCategory = z.infer<typeof TaxableLineCategorySchema>;

export const TaxableLineInputSchema = z.object({
  lineId: z.string().min(1).optional(),
  productId: z.string().min(1).nullable().optional(),
  mpn: z.string().min(1).nullable().optional(),
  description: z.string().min(1),
  taxCategory: TaxableLineCategorySchema,
  satProdServCode: z.string().min(4).max(16).nullable().optional(),
  satUnitCode: z.string().min(2).max(8).nullable().optional(),
  quantity: z.number().int().positive('La cantidad debe ser un entero positivo'),
  unitAmountCents: MoneyCentsSchema,
  priceIncludesTax: z.boolean().optional(),
  isTaxExempt: z.boolean().optional(),
  overrideTaxBps: BasisPointsSchema.optional(),
  currency: CurrencyISOSchema.default('MXN'),
});
export type TaxableLineInput = z.input<typeof TaxableLineInputSchema>;
export type ParsedTaxableLineInput = z.infer<typeof TaxableLineInputSchema>;

export const TaxDestinationAddressSchema = z
  .object({
    countryCode: z
      .string()
      .trim()
      .min(2)
      .max(3)
      .default('MX')
      .transform((c) => c.toUpperCase()),
    state: z.string().trim().min(2, 'Estado requerido para cálculo fiscal'),
    postalCode: z.string().trim().min(3).max(12),
    city: z.string().trim().optional(),
    street: z.string().trim().optional(),
    extNumber: z.string().trim().optional(),
    intNumber: z.string().trim().optional(),
    neighborhood: z.string().trim().optional(),
    fullName: z.string().trim().optional(),
    phone: z.string().trim().optional(),
    references: z.string().trim().optional(),
  })
  .superRefine((addr, ctx) => {
    if (addr.countryCode === 'MX' && !/^\d{5}$/.test(addr.postalCode)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['postalCode'],
        message: 'Código Postal de México debe tener exactamente 5 dígitos (R-CT)',
      });
    }
    if (addr.countryCode === 'US' && !/^\d{5}(?:-\d{4})?$/.test(addr.postalCode)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['postalCode'],
        message: 'Código Postal de EE. UU. (ZIP) debe tener formato 12345 o 12345-6789',
      });
    }
  });
export type TaxDestinationAddress = z.input<typeof TaxDestinationAddressSchema>;
export type NormalizedTaxDestinationAddress = z.infer<typeof TaxDestinationAddressSchema>;

export const TaxJurisdictionSummarySchema = z.object({
  countryCode: z.string().min(2),
  stateCode: z.string().min(1),
  stateName: z.string().min(1),
  postalCode: z.string().min(3),
  taxRegimeCode: z.string().min(1),
  borderZoneApplied: z.boolean(),
});
export type TaxJurisdictionSummary = z.infer<typeof TaxJurisdictionSummarySchema>;

export const TaxableLineResultSchema = z.object({
  lineId: z.string().min(1),
  productId: z.string().nullable(),
  mpn: z.string().nullable(),
  description: z.string().min(1),
  taxCategory: TaxableLineCategorySchema,
  satProdServCode: z.string().min(1),
  satUnitCode: z.string().min(1),
  satTaxObject: z.enum(['01', '02', '03']),
  quantity: z.number().int().positive(),
  unitSubtotalExTaxCents: MoneyCentsSchema,
  subtotalExTaxCents: MoneyCentsSchema,
  taxRateBps: BasisPointsSchema,
  taxCents: MoneyCentsSchema,
  totalWithTaxCents: MoneyCentsSchema,
  taxRuleApplied: z.string().min(1),
  isTaxExempt: z.boolean(),
});
export type TaxableLineResult = z.infer<typeof TaxableLineResultSchema>;

export const CategoryTaxBreakdownSchema = z.object({
  lineCount: z.number().int().nonnegative(),
  subtotalExTaxCents: MoneyCentsSchema,
  taxCents: MoneyCentsSchema,
  totalWithTaxCents: MoneyCentsSchema,
});
export type CategoryTaxBreakdown = z.infer<typeof CategoryTaxBreakdownSchema>;

export const TaxCalculationDTOSchema = z.object({
  calculationId: z.string().min(1),
  jurisdiction: TaxJurisdictionSummarySchema,
  currency: CurrencyISOSchema,
  priceIncludesTax: z.boolean(),
  roundingMode: RoundingModeSchema,
  lines: z.array(TaxableLineResultSchema).min(1),
  breakdownByCategory: z.object({
    hardware: CategoryTaxBreakdownSchema,
    partsLocal: CategoryTaxBreakdownSchema,
    partsDropship: CategoryTaxBreakdownSchema,
    labor: CategoryTaxBreakdownSchema,
    shipping: CategoryTaxBreakdownSchema,
  }),
  subtotalExTaxCents: MoneyCentsSchema,
  taxTotalCents: MoneyCentsSchema,
  grandTotalCents: MoneyCentsSchema,
  calculatedAtIso: z.string().datetime(),
});
export type TaxCalculationDTO = z.infer<typeof TaxCalculationDTOSchema>;

export const SatUsoCfdiSchema = z.enum([
  'G01',
  'G02',
  'G03',
  'I04',
  'I08',
  'S01',
  'CP01',
  'P01',
]);
export type SatUsoCfdi = z.infer<typeof SatUsoCfdiSchema>;

export const SatRegimenFiscalSchema = z.enum([
  '601', // General de Ley Personas Morales
  '603', // Personas Morales con Fines no Lucrativos
  '605', // Sueldos y Salarios
  '606', // Arrendamiento
  '608', // Demás ingresos
  '610', // Residentes en el Extranjero
  '611', // Ingresos por Dividendos
  '612', // Personas Físicas con Actividades Empresariales y Profesionales
  '614', // Ingresos por intereses
  '616', // Sin obligaciones fiscales
  '621', // Incorporación Fiscal
  '625', // Plataformas Tecnológicas
  '626', // Régimen Simplificado de Confianza (RESICO)
  'US_RETAIL',
  'FOREIGN_ENTITY',
]);
export type SatRegimenFiscal = z.infer<typeof SatRegimenFiscalSchema>;

export const SatFormaPagoSchema = z.enum(['01', '02', '03', '04', '28', '99']);
export type SatFormaPago = z.infer<typeof SatFormaPagoSchema>;

export const SatMetodoPagoSchema = z.enum(['PUE', 'PPD']);
export type SatMetodoPago = z.infer<typeof SatMetodoPagoSchema>;

export const FiscalDocumentTypeSchema = z.enum([
  'CFDI_4_0_INGRESO',
  'CFDI_4_0_EGRESO',
  'US_SALES_TAX_RECEIPT',
  'COMMERCIAL_EXPORT_INVOICE',
]);
export type FiscalDocumentType = z.infer<typeof FiscalDocumentTypeSchema>;

export const FiscalInvoiceStatusSchema = z.enum([
  'PENDING_STAMP',
  'STAMPED',
  'CANCELLED',
  'FAILED',
]);
export type FiscalInvoiceStatus = z.infer<typeof FiscalInvoiceStatusSchema>;

export const FiscalArchiveKindSchema = z.enum([
  'CFDI_XML',
  'CADENA_ORIGINAL',
  'TIMBRE_JSON',
  'PDF_DATA_JSON',
  'CANCELLATION_ACK_XML',
]);
export type FiscalArchiveKind = z.infer<typeof FiscalArchiveKindSchema>;

export const CustomerTaxProfileInputSchema = z.object({
  id: z.string().min(1).optional(),
  customerId: z.string().min(1),
  countryCode: z.enum(['MX', 'US', 'OTHER']).default('MX'),
  taxId: z.string().trim().min(4).max(20).transform((s) => s.toUpperCase()),
  legalName: z.string().trim().min(2).max(254).transform((s) => s.toUpperCase()),
  taxRegime: SatRegimenFiscalSchema.default('616'),
  defaultUsoCfdi: SatUsoCfdiSchema.default('G01'),
  fiscalPostalCode: z.string().trim().min(3).max(12),
  fiscalState: z.string().trim().default(''),
  fiscalEmail: z.string().email().nullable().optional(),
  isDefault: z.boolean().default(true),
});
export type CustomerTaxProfileInput = z.input<typeof CustomerTaxProfileInputSchema>;

export const CustomerTaxProfileDTOSchema = z.object({
  id: z.string().min(1),
  customerId: z.string().min(1),
  countryCode: z.enum(['MX', 'US', 'OTHER']),
  taxId: z.string().min(4),
  legalName: z.string().min(2),
  taxRegime: SatRegimenFiscalSchema,
  defaultUsoCfdi: SatUsoCfdiSchema,
  fiscalPostalCode: z.string().min(3),
  fiscalState: z.string(),
  fiscalEmail: z.string().nullable(),
  isDefault: z.boolean(),
  isActive: z.boolean(),
  createdAtIso: z.string().datetime(),
  updatedAtIso: z.string().datetime(),
});
export type CustomerTaxProfileDTO = z.infer<typeof CustomerTaxProfileDTOSchema>;

export const FiscalEmitterConfigSchema = z.object({
  rfc: z.string().trim().min(12).max(13).default('PCT260101AAA'),
  legalName: z.string().trim().min(2).default('PC TIENDA Y REPARACION SA DE CV'),
  taxRegime: SatRegimenFiscalSchema.default('601'),
  postalCode: z.string().regex(/^\d{5}$/).default('03100'),
  invoiceSeries: z.string().trim().min(1).max(10).default('A'),
  satCertNumber: z.string().trim().min(10).max(20).default('00001000000705123456'),
  retentionYears: z.number().int().min(5).max(15).default(5),
});
export type FiscalEmitterConfig = z.infer<typeof FiscalEmitterConfigSchema>;

export const FiscalDocumentArchiveDTOSchema = z.object({
  id: z.string().min(1),
  fiscalInvoiceId: z.string().min(1),
  artifactKind: FiscalArchiveKindSchema,
  contentText: z.string().min(1),
  sha256Hash: z.string().regex(/^[a-f0-9]{64}$/i),
  satCertNumber: z.string().nullable(),
  digitalSeal: z.string().nullable(),
  retentionUntilIso: z.string().datetime(),
  archivedAtIso: z.string().datetime(),
});
export type FiscalDocumentArchiveDTO = z.infer<typeof FiscalDocumentArchiveDTOSchema>;

export const InvoiceArtifactDTOSchema = z.object({
  id: z.string().min(1),
  orderId: z.string().min(1),
  orderNumber: z.string().min(1),
  paymentId: z.string().nullable(),
  taxCalculationId: z.string().nullable(),
  taxProfileId: z.string().nullable(),
  customerId: z.string().min(1),
  invoiceSeries: z.string().min(1),
  invoiceFolio: z.number().int().positive(),
  documentType: FiscalDocumentTypeSchema,
  status: FiscalInvoiceStatusSchema,
  fiscalUuid: z.string().min(1),
  pacProvider: z.string().min(1),
  emitter: z.object({
    rfc: z.string().min(1),
    legalName: z.string().min(1),
    taxRegime: z.string().min(1),
    postalCode: z.string().min(1),
  }),
  receiver: z.object({
    taxId: z.string().min(1),
    legalName: z.string().min(1),
    taxRegime: z.string().min(1),
    postalCode: z.string().min(1),
    usoCfdi: SatUsoCfdiSchema,
  }),
  paymentFormSat: SatFormaPagoSchema,
  paymentMethodSat: SatMetodoPagoSchema,
  currency: CurrencyISOSchema,
  exchangeRateMicros: z.number().int().positive(),
  subtotalExTaxCents: MoneyCentsSchema,
  taxTotalCents: MoneyCentsSchema,
  grandTotalCents: MoneyCentsSchema,
  hardwareTaxCents: MoneyCentsSchema,
  laborTaxCents: MoneyCentsSchema,
  shippingTaxCents: MoneyCentsSchema,
  lines: z.array(TaxableLineResultSchema).min(1),
  supplierCfdiRefs: z.array(z.string()),
  xmlContent: z.string().min(1),
  xmlSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  cadenaOriginal: z.string().min(1),
  satCertNumber: z.string().min(1),
  digitalSeal: z.string().min(1),
  satStampDateIso: z.string().datetime(),
  retentionUntilIso: z.string().datetime(),
  issuedAtIso: z.string().datetime(),
  cancelledAtIso: z.string().datetime().nullable(),
  cancellationReason: z.string().nullable(),
  replacementFiscalUuid: z.string().nullable(),
  idempotencyKey: z.string().min(1),
  correlationId: z.string().min(1),
  alreadyIssued: z.boolean().default(false),
});
export type InvoiceArtifactDTO = z.infer<typeof InvoiceArtifactDTOSchema>;

export interface OrderFiscalItemContext {
  productId: string | null;
  mpn: string | null;
  productName: string;
  category: string;
  satCode: string | null;
  quantity: number;
  unitRetailCents: MoneyCents;
  isService: boolean;
  taxCategory?: TaxableLineCategory | undefined;
}

export interface OrderFiscalContext {
  orderId: string;
  orderNumber: string;
  customerId: string;
  status: z.infer<typeof OrderStatusSchema>;
  currency: CurrencyISO;
  subtotalCents: MoneyCents;
  shippingTotalCents: MoneyCents;
  taxTotalCents: MoneyCents;
  totalCents: MoneyCents;
  fraudRiskScore: number;
  fraudRiskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  shippingAddress: NormalizedTaxDestinationAddress;
  payment: {
    paymentId: string | null;
    gateway: z.infer<typeof PaymentGatewaySchema>;
    paymentMethodKind: z.infer<typeof PaymentMethodKindSchema>;
    status: z.infer<typeof PaymentStatusSchema>;
    capturedCents: MoneyCents;
    refundedCents: MoneyCents;
  } | null;
  items: OrderFiscalItemContext[];
  supplierCfdiRefs: string[];
  defaultTaxProfile: CustomerTaxProfileDTO | null;
}

export const SatCancellationMotiveSchema = z.enum(['01', '02', '03', '04']);
export type SatCancellationMotive = z.infer<typeof SatCancellationMotiveSchema>;

export function assertSafeCents(value: number, label: string): MoneyCents {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TaxBillingDomainError(
      'INVALID_TAX_INPUT',
      `R-ARCH-01: ${label} debe ser entero no negativo seguro en centavos (recibido: ${String(value)})`,
      400,
    );
  }
  return value as MoneyCents;
}
