import type {
  CurrencyISO,
  OrderStatus,
  PaymentGateway,
  PaymentMethodKind,
  PaymentStatus,
} from '@repo/contracts';
import { insertAuditLog, type DbQueryExecutor } from '@repo/db';
import { toDeterministicAuditUuid } from '@repo/security';
import {
  CustomerTaxProfileInputSchema,
  TaxBillingDomainError,
  assertSafeCents,
  type CustomerTaxProfileDTO,
  type CustomerTaxProfileInput,
  type FiscalArchiveKind,
  type FiscalDocumentArchiveDTO,
  type FiscalDocumentType,
  type FiscalInvoiceStatus,
  type InvoiceArtifactDTO,
  type OrderFiscalContext,
  type OrderFiscalItemContext,
  type SatFormaPago,
  type SatMetodoPago,
  type SatRegimenFiscal,
  type SatUsoCfdi,
  type TaxCalculationDTO,
  type TaxableLineResult,
} from '../contracts/index.js';
import {
  assertValidSatCfdi40Receiver,
  normalizeTaxProfileDefaults,
} from '../cfdi/sat-catalogs.js';
import type {
  PersistIssuedInvoiceInput,
  TaxAuditPort,
  TaxBillingRepositoryPort,
} from '../ports/tax-billing-ports.js';

function toInt(value: string | number | bigint | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'number') return Math.trunc(value);
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function toIso(value: string | Date | null | undefined): string {
  if (!value) return new Date().toISOString();
  return value instanceof Date ? value.toISOString() : String(value);
}

function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'string') {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  }
  return [];
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

interface InvoiceDbRow {
  id: string;
  order_id: string;
  order_number: string | null;
  payment_id: string | null;
  tax_calculation_id: string | null;
  tax_profile_id: string | null;
  customer_id: string;
  invoice_series: string;
  invoice_folio: number;
  document_type: string;
  status: string;
  fiscal_uuid: string;
  pac_provider: string;
  emitter_rfc: string;
  emitter_name: string;
  emitter_tax_regime: string;
  emitter_postal_code: string;
  receiver_tax_id: string;
  receiver_name: string;
  receiver_tax_regime: string;
  receiver_postal_code: string;
  uso_cfdi: string;
  payment_form_sat: string;
  payment_method_sat: string;
  currency: string;
  exchange_rate_micros: string | number;
  subtotal_ex_tax_cents: string | number;
  tax_total_cents: string | number;
  grand_total_cents: string | number;
  hardware_tax_cents: string | number;
  labor_tax_cents: string | number;
  shipping_tax_cents: string | number;
  lines_snapshot: unknown;
  supplier_cfdi_refs: unknown;
  idempotency_key: string;
  issued_at: string | Date;
  retention_until: string | Date;
  cancelled_at: string | Date | null;
  cancellation_reason: string | null;
  replacement_fiscal_uuid: string | null;
  correlation_id: string;
}

interface ArchiveDbRow {
  id: string;
  fiscal_invoice_id: string;
  artifact_kind: string;
  content_text: string;
  sha256_hash: string;
  sat_cert_number: string | null;
  digital_seal: string | null;
  retention_until: string | Date;
  archived_at: string | Date;
}

interface TaxProfileDbRow {
  id: string;
  customer_id: string;
  country_code: string;
  tax_id: string;
  legal_name: string;
  tax_regime: string;
  default_uso_cfdi: string;
  fiscal_postal_code: string;
  fiscal_state: string;
  fiscal_email: string | null;
  is_default: boolean;
  is_active: boolean;
  created_at: string | Date;
  updated_at: string | Date;
}

function mapTaxProfileRow(r: TaxProfileDbRow): CustomerTaxProfileDTO {
  return {
    id: r.id,
    customerId: r.customer_id,
    countryCode: r.country_code as CustomerTaxProfileDTO['countryCode'],
    taxId: r.tax_id,
    legalName: r.legal_name,
    taxRegime: r.tax_regime as SatRegimenFiscal,
    defaultUsoCfdi: r.default_uso_cfdi as SatUsoCfdi,
    fiscalPostalCode: r.fiscal_postal_code,
    fiscalState: r.fiscal_state,
    fiscalEmail: r.fiscal_email,
    isDefault: Boolean(r.is_default),
    isActive: Boolean(r.is_active),
    createdAtIso: toIso(r.created_at),
    updatedAtIso: toIso(r.updated_at),
  };
}

function mapArchiveRow(r: ArchiveDbRow): FiscalDocumentArchiveDTO {
  return {
    id: r.id,
    fiscalInvoiceId: r.fiscal_invoice_id,
    artifactKind: r.artifact_kind as FiscalArchiveKind,
    contentText: r.content_text,
    sha256Hash: r.sha256_hash,
    satCertNumber: r.sat_cert_number,
    digitalSeal: r.digital_seal,
    retentionUntilIso: toIso(r.retention_until),
    archivedAtIso: toIso(r.archived_at),
  };
}

function mapInvoiceRow(
  r: InvoiceDbRow,
  archives: FiscalDocumentArchiveDTO[],
): InvoiceArtifactDTO {
  const xmlArchive = archives.find((a) => a.artifactKind === 'CFDI_XML');
  const cadenaArchive = archives.find((a) => a.artifactKind === 'CADENA_ORIGINAL');
  const timbreArchive = archives.find((a) => a.artifactKind === 'TIMBRE_JSON');

  let timbreSatStamp = toIso(r.issued_at);
  if (timbreArchive) {
    try {
      const parsedTimbre = JSON.parse(timbreArchive.contentText) as { satStampDateIso?: string };
      if (parsedTimbre.satStampDateIso) {
        timbreSatStamp = parsedTimbre.satStampDateIso;
      }
    } catch {
      // ignore malformed timbre fallback
    }
  }

  return {
    id: r.id,
    orderId: r.order_id,
    orderNumber: r.order_number ?? r.order_id,
    paymentId: r.payment_id,
    taxCalculationId: r.tax_calculation_id,
    taxProfileId: r.tax_profile_id,
    customerId: r.customer_id,
    invoiceSeries: r.invoice_series,
    invoiceFolio: Number(r.invoice_folio),
    documentType: r.document_type as FiscalDocumentType,
    status: r.status as FiscalInvoiceStatus,
    fiscalUuid: r.fiscal_uuid,
    pacProvider: r.pac_provider,
    emitter: {
      rfc: r.emitter_rfc,
      legalName: r.emitter_name,
      taxRegime: r.emitter_tax_regime,
      postalCode: r.emitter_postal_code,
    },
    receiver: {
      taxId: r.receiver_tax_id,
      legalName: r.receiver_name,
      taxRegime: r.receiver_tax_regime,
      postalCode: r.receiver_postal_code,
      usoCfdi: r.uso_cfdi as SatUsoCfdi,
    },
    paymentFormSat: r.payment_form_sat as SatFormaPago,
    paymentMethodSat: r.payment_method_sat as SatMetodoPago,
    currency: r.currency as CurrencyISO,
    exchangeRateMicros: toInt(r.exchange_rate_micros) || 1_000_000,
    subtotalExTaxCents: assertSafeCents(toInt(r.subtotal_ex_tax_cents), 'invoice.subtotal_ex_tax_cents'),
    taxTotalCents: assertSafeCents(toInt(r.tax_total_cents), 'invoice.tax_total_cents'),
    grandTotalCents: assertSafeCents(toInt(r.grand_total_cents), 'invoice.grand_total_cents'),
    hardwareTaxCents: assertSafeCents(toInt(r.hardware_tax_cents), 'invoice.hardware_tax_cents'),
    laborTaxCents: assertSafeCents(toInt(r.labor_tax_cents), 'invoice.labor_tax_cents'),
    shippingTaxCents: assertSafeCents(toInt(r.shipping_tax_cents), 'invoice.shipping_tax_cents'),
    lines: parseJsonArray<TaxableLineResult>(r.lines_snapshot),
    supplierCfdiRefs: parseJsonArray<string>(r.supplier_cfdi_refs),
    xmlContent: xmlArchive?.contentText ?? '<cfdi:Comprobante />',
    xmlSha256: xmlArchive?.sha256Hash ?? '0'.repeat(64),
    cadenaOriginal: cadenaArchive?.contentText ?? '||',
    satCertNumber: xmlArchive?.satCertNumber ?? '00001000000705123456',
    digitalSeal: xmlArchive?.digitalSeal ?? 'SEAL_STORED',
    satStampDateIso: timbreSatStamp,
    retentionUntilIso: toIso(r.retention_until),
    issuedAtIso: toIso(r.issued_at),
    cancelledAtIso: r.cancelled_at ? toIso(r.cancelled_at) : null,
    cancellationReason: r.cancellation_reason,
    replacementFiscalUuid: r.replacement_fiscal_uuid,
    idempotencyKey: r.idempotency_key,
    correlationId: r.correlation_id,
    alreadyIssued: false,
  };
}

export class PostgresTaxBillingRepository implements TaxBillingRepositoryPort {
  constructor(private readonly db: DbQueryExecutor) {}

  public async getOrderFiscalContext(orderId: string): Promise<OrderFiscalContext | null> {
    const orderRes = await this.db.query<{
      id: string;
      order_number: string;
      customer_id: string;
      status: string;
      currency: string;
      subtotal_cents: string | number;
      shipping_cents: string | number;
      tax_cents: string | number;
      total_cents: string | number;
      fraud_risk_score: number;
      fraud_risk_level: string;
      shipping_address: unknown;
    }>(
      `SELECT id, order_number, customer_id, status, currency,
              subtotal_cents, shipping_cents, tax_cents, total_cents,
              fraud_risk_score, fraud_risk_level, shipping_address
       FROM public.orders
       WHERE id = $1::uuid`,
      [orderId],
    );

    const o = orderRes.rows[0];
    if (!o) return null;

    const paymentRes = await this.db.query<{
      id: string;
      gateway: string;
      payment_method_kind: string;
      status: string;
      captured_cents: string | number;
      refunded_cents: string | number;
    }>(
      `SELECT id, gateway, payment_method_kind, status, captured_cents, refunded_cents
       FROM public.payments
       WHERE order_id = $1::uuid
       ORDER BY created_at DESC
       LIMIT 1`,
      [orderId],
    );

    const itemsRes = await this.db.query<{
      master_product_id: string;
      mpn: string | null;
      product_name: string | null;
      category: string | null;
      codigo_sat: string | null;
      qty: number;
      unit_retail_cents: string | number;
      fulfillment_type: string;
    }>(
      `SELECT
         fi.master_product_id,
         mp.mpn,
         mp.name AS product_name,
         mp.category,
         mp.codigo_sat,
         fi.qty,
         fi.unit_retail_cents,
         fo.fulfillment_type
       FROM public.fulfillment_items fi
       JOIN public.fulfillment_orders fo ON fo.id = fi.fulfillment_order_id
       LEFT JOIN public.master_products mp ON mp.id = fi.master_product_id
       WHERE fo.order_id = $1::uuid
       ORDER BY fi.created_at ASC`,
      [orderId],
    );

    const supplierCfdisRes = await this.db.query<{ cfdi_uuid: string }>(
      `SELECT DISTINCT si.cfdi_uuid
       FROM public.supplier_invoices si
       JOIN public.fulfillment_orders fo ON fo.id = si.fulfillment_order_id
       WHERE fo.order_id = $1::uuid
         AND si.cfdi_uuid IS NOT NULL`,
      [orderId],
    );

    const addrRaw = parseJsonObject(o.shipping_address);
    const countryCode = String(addrRaw['countryCode'] ?? 'MX').toUpperCase();
    const postalCode = String(
      addrRaw['postalCode'] ?? addrRaw['zip'] ?? (countryCode === 'US' ? '90210' : '03100'),
    );
    const state = String(addrRaw['state'] ?? (countryCode === 'US' ? 'CA' : 'CDMX'));

    const items: OrderFiscalItemContext[] = itemsRes.rows.map((it) => {
      const isService =
        it.category === 'SERVICE' || it.fulfillment_type === 'LOCAL_ASSEMBLY';
      return {
        productId: it.master_product_id,
        mpn: it.mpn,
        productName: it.product_name ?? 'Componente / Servicio PC Tienda',
        category: it.category ?? 'HARDWARE',
        satCode: it.codigo_sat,
        quantity: Number(it.qty),
        unitRetailCents: assertSafeCents(toInt(it.unit_retail_cents), 'item.unit_retail_cents'),
        isService,
        taxCategory: isService ? 'LABOR' : 'HARDWARE',
      };
    });

    const p = paymentRes.rows[0];
    const defaultTaxProfile = await this.getDefaultTaxProfileForCustomer(o.customer_id);

    return {
      orderId: o.id,
      orderNumber: o.order_number,
      customerId: o.customer_id,
      status: o.status as OrderStatus,
      currency: o.currency as CurrencyISO,
      subtotalCents: assertSafeCents(toInt(o.subtotal_cents), 'order.subtotal_cents'),
      shippingTotalCents: assertSafeCents(toInt(o.shipping_cents), 'order.shipping_cents'),
      taxTotalCents: assertSafeCents(toInt(o.tax_cents), 'order.tax_cents'),
      totalCents: assertSafeCents(toInt(o.total_cents), 'order.total_cents'),
      fraudRiskScore: Number(o.fraud_risk_score),
      fraudRiskLevel: o.fraud_risk_level as OrderFiscalContext['fraudRiskLevel'],
      shippingAddress: {
        countryCode,
        state,
        postalCode,
        ...(typeof addrRaw['city'] === 'string' ? { city: addrRaw['city'] } : {}),
        ...(typeof addrRaw['street'] === 'string' ? { street: addrRaw['street'] } : {}),
      },
      payment: p
        ? {
            paymentId: p.id,
            gateway: p.gateway as PaymentGateway,
            paymentMethodKind: p.payment_method_kind as PaymentMethodKind,
            status: p.status as PaymentStatus,
            capturedCents: assertSafeCents(toInt(p.captured_cents), 'payment.captured_cents'),
            refundedCents: assertSafeCents(toInt(p.refunded_cents), 'payment.refunded_cents'),
          }
        : null,
      items,
      supplierCfdiRefs: supplierCfdisRes.rows.map((r) => r.cfdi_uuid),
      defaultTaxProfile,
    };
  }

  public async saveTaxCalculation(
    calculation: TaxCalculationDTO,
    orderId: string | null,
    correlationId: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO public.tax_calculations (
         id, order_id, jurisdiction_country, jurisdiction_state, jurisdiction_postal_code,
         tax_regime_code, border_zone_applied, currency, price_includes_tax,
         subtotal_ex_tax_cents, hardware_subtotal_ex_tax_cents, hardware_tax_cents,
         labor_subtotal_ex_tax_cents, labor_tax_cents,
         shipping_subtotal_ex_tax_cents, shipping_tax_cents,
         tax_total_cents, grand_total_cents, line_breakdown, correlation_id, created_at
       ) VALUES (
         $1::uuid, $2::uuid, $3::text, $4::text, $5::text,
         $6::text, $7::boolean, $8::text, $9::boolean,
         $10::bigint, $11::bigint, $12::bigint,
         $13::bigint, $14::bigint,
         $15::bigint, $16::bigint,
         $17::bigint, $18::bigint, $19::jsonb, $20::uuid, $21::timestamptz
       )`,
      [
        toDeterministicAuditUuid(calculation.calculationId),
        orderId ? toDeterministicAuditUuid(orderId) : null,
        calculation.jurisdiction.countryCode,
        calculation.jurisdiction.stateCode,
        calculation.jurisdiction.postalCode,
        calculation.jurisdiction.taxRegimeCode,
        calculation.jurisdiction.borderZoneApplied,
        calculation.currency,
        calculation.priceIncludesTax,
        calculation.subtotalExTaxCents,
        calculation.breakdownByCategory.hardware.subtotalExTaxCents,
        calculation.breakdownByCategory.hardware.taxCents,
        calculation.breakdownByCategory.labor.subtotalExTaxCents,
        calculation.breakdownByCategory.labor.taxCents,
        calculation.breakdownByCategory.shipping.subtotalExTaxCents,
        calculation.breakdownByCategory.shipping.taxCents,
        calculation.taxTotalCents,
        calculation.grandTotalCents,
        JSON.stringify(calculation.lines),
        toDeterministicAuditUuid(correlationId),
        calculation.calculatedAtIso,
      ],
    );
  }

  public async getTaxProfileById(profileId: string): Promise<CustomerTaxProfileDTO | null> {
    const { rows } = await this.db.query<TaxProfileDbRow>(
      `SELECT * FROM public.customer_tax_profiles WHERE id = $1::uuid AND is_active = true`,
      [profileId],
    );
    return rows[0] ? mapTaxProfileRow(rows[0]) : null;
  }

  public async getDefaultTaxProfileForCustomer(
    customerId: string,
  ): Promise<CustomerTaxProfileDTO | null> {
    const { rows } = await this.db.query<TaxProfileDbRow>(
      `SELECT * FROM public.customer_tax_profiles
       WHERE customer_id = $1::uuid AND is_active = true
       ORDER BY is_default DESC, created_at DESC
       LIMIT 1`,
      [toDeterministicAuditUuid(customerId)],
    );
    return rows[0] ? mapTaxProfileRow(rows[0]) : null;
  }

  public async listTaxProfilesForCustomer(
    customerId: string,
  ): Promise<CustomerTaxProfileDTO[]> {
    const { rows } = await this.db.query<TaxProfileDbRow>(
      `SELECT * FROM public.customer_tax_profiles
       WHERE customer_id = $1::uuid AND is_active = true
       ORDER BY is_default DESC, created_at DESC`,
      [toDeterministicAuditUuid(customerId)],
    );
    return rows.map(mapTaxProfileRow);
  }

  public async upsertCustomerTaxProfile(
    rawInput: CustomerTaxProfileInput,
    _nowIso: string,
  ): Promise<CustomerTaxProfileDTO> {
    const parsed = CustomerTaxProfileInputSchema.parse(rawInput);
    const normalized = normalizeTaxProfileDefaults(parsed);

    assertValidSatCfdi40Receiver({
      countryCode: normalized.countryCode,
      taxId: normalized.taxId,
      legalName: normalized.legalName,
      taxRegime: normalized.taxRegime,
      usoCfdi: normalized.defaultUsoCfdi,
      postalCode: normalized.fiscalPostalCode,
    });

    const customerUuid = toDeterministicAuditUuid(parsed.customerId);

    if (parsed.isDefault) {
      await this.db.query(
        `UPDATE public.customer_tax_profiles
         SET is_default = false
         WHERE customer_id = $1::uuid AND is_active = true AND is_default = true`,
        [customerUuid],
      );
    }

    const { rows } = await this.db.query<TaxProfileDbRow>(
      `INSERT INTO public.customer_tax_profiles (
         id, customer_id, country_code, tax_id, legal_name, tax_regime,
         default_uso_cfdi, fiscal_postal_code, fiscal_state, fiscal_email, is_default, is_active
       ) VALUES (
         COALESCE($1::uuid, private.uuid_generate_v7()),
         $2::uuid, $3::text, $4::text, $5::text, $6::text,
         $7::text, $8::text, $9::text, $10::text, $11::boolean, true
       )
       ON CONFLICT (customer_id, tax_id) WHERE is_active = true DO UPDATE SET
         country_code = EXCLUDED.country_code,
         legal_name = EXCLUDED.legal_name,
         tax_regime = EXCLUDED.tax_regime,
         default_uso_cfdi = EXCLUDED.default_uso_cfdi,
         fiscal_postal_code = EXCLUDED.fiscal_postal_code,
         fiscal_state = EXCLUDED.fiscal_state,
         fiscal_email = COALESCE(EXCLUDED.fiscal_email, public.customer_tax_profiles.fiscal_email),
         is_default = EXCLUDED.is_default
       RETURNING *`,
      [
        parsed.id ? toDeterministicAuditUuid(parsed.id) : null,
        customerUuid,
        normalized.countryCode,
        normalized.taxId,
        normalized.legalName,
        normalized.taxRegime,
        normalized.defaultUsoCfdi,
        normalized.fiscalPostalCode,
        parsed.fiscalState,
        parsed.fiscalEmail ?? null,
        parsed.isDefault,
      ],
    );

    const row = rows[0];
    if (!row) {
      throw new TaxBillingDomainError('INVALID_TAX_PROFILE', 'No se pudo guardar perfil fiscal', 500);
    }
    return mapTaxProfileRow(row);
  }

  public async allocateNextInvoiceFolio(_series: string): Promise<number> {
    const { rows } = await this.db.query<{ folio: string | number }>(
      `SELECT pg_catalog.nextval('public.fiscal_invoice_folio_seq') AS folio`,
    );
    return toInt(rows[0]?.folio) || 1001;
  }

  private async hydrateInvoice(row: InvoiceDbRow): Promise<InvoiceArtifactDTO> {
    const archives = await this.listArchivesForInvoice(row.id);
    return mapInvoiceRow(row, archives);
  }

  public async findActivePrimaryInvoiceByOrderId(
    orderId: string,
  ): Promise<InvoiceArtifactDTO | null> {
    const { rows } = await this.db.query<InvoiceDbRow>(
      `SELECT fi.*, o.order_number
       FROM public.fiscal_invoices fi
       LEFT JOIN public.orders o ON o.id = fi.order_id
       WHERE fi.order_id = $1::uuid
         AND fi.status = 'STAMPED'
         AND fi.document_type IN ('CFDI_4_0_INGRESO', 'US_SALES_TAX_RECEIPT', 'COMMERCIAL_EXPORT_INVOICE')
       LIMIT 1`,
      [orderId],
    );
    return rows[0] ? this.hydrateInvoice(rows[0]) : null;
  }

  public async findInvoiceByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<InvoiceArtifactDTO | null> {
    const { rows } = await this.db.query<InvoiceDbRow>(
      `SELECT fi.*, o.order_number
       FROM public.fiscal_invoices fi
       LEFT JOIN public.orders o ON o.id = fi.order_id
       WHERE fi.idempotency_key = $1::text
       LIMIT 1`,
      [idempotencyKey],
    );
    return rows[0] ? this.hydrateInvoice(rows[0]) : null;
  }

  public async getInvoiceById(invoiceId: string): Promise<InvoiceArtifactDTO | null> {
    const { rows } = await this.db.query<InvoiceDbRow>(
      `SELECT fi.*, o.order_number
       FROM public.fiscal_invoices fi
       LEFT JOIN public.orders o ON o.id = fi.order_id
       WHERE fi.id = $1::uuid
       LIMIT 1`,
      [invoiceId],
    );
    return rows[0] ? this.hydrateInvoice(rows[0]) : null;
  }

  public async listInvoicesByOrderId(orderId: string): Promise<InvoiceArtifactDTO[]> {
    const { rows } = await this.db.query<InvoiceDbRow>(
      `SELECT fi.*, o.order_number
       FROM public.fiscal_invoices fi
       LEFT JOIN public.orders o ON o.id = fi.order_id
       WHERE fi.order_id = $1::uuid
       ORDER BY fi.issued_at DESC`,
      [orderId],
    );
    return Promise.all(rows.map((r) => this.hydrateInvoice(r)));
  }

  public async listRecentInvoices(limit = 50): Promise<InvoiceArtifactDTO[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const { rows } = await this.db.query<InvoiceDbRow>(
      `SELECT fi.*, o.order_number
       FROM public.fiscal_invoices fi
       LEFT JOIN public.orders o ON o.id = fi.order_id
       ORDER BY fi.issued_at DESC
       LIMIT $1`,
      [safeLimit],
    );
    return Promise.all(rows.map((r) => this.hydrateInvoice(r)));
  }

  public async listArchivesForInvoice(invoiceId: string): Promise<FiscalDocumentArchiveDTO[]> {
    const { rows } = await this.db.query<ArchiveDbRow>(
      `SELECT * FROM public.fiscal_document_archives
       WHERE fiscal_invoice_id = $1::uuid
       ORDER BY archived_at ASC`,
      [invoiceId],
    );
    return rows.map(mapArchiveRow);
  }

  public async persistStampedInvoice(
    input: PersistIssuedInvoiceInput,
  ): Promise<InvoiceArtifactDTO> {
    const inv = input.invoice;
    const invoiceUuid = toDeterministicAuditUuid(inv.id);

    const { rows } = await this.db.query<InvoiceDbRow>(
      `INSERT INTO public.fiscal_invoices (
         id, order_id, payment_id, tax_calculation_id, tax_profile_id, customer_id,
         invoice_series, invoice_folio, document_type, status, fiscal_uuid, pac_provider,
         emitter_rfc, emitter_name, emitter_tax_regime, emitter_postal_code,
         receiver_tax_id, receiver_name, receiver_tax_regime, receiver_postal_code, uso_cfdi,
         payment_form_sat, payment_method_sat, currency, exchange_rate_micros,
         subtotal_ex_tax_cents, tax_total_cents, grand_total_cents,
         hardware_tax_cents, labor_tax_cents, shipping_tax_cents,
         lines_snapshot, supplier_cfdi_refs, idempotency_key,
         issued_at, retention_until, correlation_id
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
         $7::text, $8::integer, $9::text, $10::text, $11::text, $12::text,
         $13::text, $14::text, $15::text, $16::text,
         $17::text, $18::text, $19::text, $20::text, $21::text,
         $22::text, $23::text, $24::text, $25::bigint,
         $26::bigint, $27::bigint, $28::bigint,
         $29::bigint, $30::bigint, $31::bigint,
         $32::jsonb, $33::jsonb, $34::text,
         $35::timestamptz, $36::timestamptz, $37::uuid
       )
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *, (SELECT o.order_number FROM public.orders o WHERE o.id = public.fiscal_invoices.order_id) AS order_number`,
      [
        invoiceUuid,
        toDeterministicAuditUuid(inv.orderId),
        inv.paymentId ? toDeterministicAuditUuid(inv.paymentId) : null,
        inv.taxCalculationId ? toDeterministicAuditUuid(inv.taxCalculationId) : null,
        inv.taxProfileId ? toDeterministicAuditUuid(inv.taxProfileId) : null,
        toDeterministicAuditUuid(inv.customerId),
        inv.invoiceSeries,
        inv.invoiceFolio,
        inv.documentType,
        inv.status,
        inv.fiscalUuid,
        inv.pacProvider,
        inv.emitter.rfc,
        inv.emitter.legalName,
        inv.emitter.taxRegime,
        inv.emitter.postalCode,
        inv.receiver.taxId,
        inv.receiver.legalName,
        inv.receiver.taxRegime,
        inv.receiver.postalCode,
        inv.receiver.usoCfdi,
        inv.paymentFormSat,
        inv.paymentMethodSat,
        inv.currency,
        inv.exchangeRateMicros,
        inv.subtotalExTaxCents,
        inv.taxTotalCents,
        inv.grandTotalCents,
        inv.hardwareTaxCents,
        inv.laborTaxCents,
        inv.shippingTaxCents,
        JSON.stringify(inv.lines),
        JSON.stringify(inv.supplierCfdiRefs),
        inv.idempotencyKey,
        inv.issuedAtIso,
        inv.retentionUntilIso,
        toDeterministicAuditUuid(inv.correlationId),
      ],
    );

    if (!rows[0]) {
      const existing =
        (await this.findInvoiceByIdempotencyKey(inv.idempotencyKey)) ??
        (await this.findActivePrimaryInvoiceByOrderId(inv.orderId));
      if (existing) {
        return { ...existing, alreadyIssued: true };
      }
      throw new TaxBillingDomainError('INVOICE_NOT_ELIGIBLE', 'Conflicto persistiendo factura fiscal', 409);
    }

    for (const arch of input.archives) {
      await this.db.query(
        `INSERT INTO public.fiscal_document_archives (
           id, fiscal_invoice_id, artifact_kind, content_text, sha256_hash,
           sat_cert_number, digital_seal, retention_until, archived_at
         ) VALUES (
           $1::uuid, $2::uuid, $3::text, $4::text, $5::text,
           $6::text, $7::text, $8::timestamptz, $9::timestamptz
         )
         ON CONFLICT (fiscal_invoice_id, artifact_kind) DO NOTHING`,
        [
          toDeterministicAuditUuid(arch.id),
          invoiceUuid,
          arch.artifactKind,
          arch.contentText,
          arch.sha256Hash,
          arch.satCertNumber,
          arch.digitalSeal,
          arch.retentionUntilIso,
          arch.archivedAtIso,
        ],
      );
    }

    return mapInvoiceRow(rows[0], input.archives);
  }

  public async markInvoiceCancelled(input: {
    invoiceId: string;
    cancelledAtIso: string;
    cancellationReason: string;
    replacementFiscalUuid: string | null;
    cancellationArchive: FiscalDocumentArchiveDTO;
  }): Promise<InvoiceArtifactDTO> {
    const { rows } = await this.db.query<InvoiceDbRow>(
      `UPDATE public.fiscal_invoices
       SET status = 'CANCELLED',
           cancelled_at = $2::timestamptz,
           cancellation_reason = $3::text,
           replacement_fiscal_uuid = $4::text
       WHERE id = $1::uuid
         AND status = 'STAMPED'
       RETURNING *, (SELECT o.order_number FROM public.orders o WHERE o.id = public.fiscal_invoices.order_id) AS order_number`,
      [
        input.invoiceId,
        input.cancelledAtIso,
        input.cancellationReason,
        input.replacementFiscalUuid,
      ],
    );

    const row = rows[0];
    if (!row) {
      const existing = await this.getInvoiceById(input.invoiceId);
      if (!existing) {
        throw new TaxBillingDomainError('INVOICE_NOT_FOUND', 'Factura fiscal no encontrada', 404);
      }
      throw new TaxBillingDomainError('INVOICE_ALREADY_CANCELLED', 'La factura ya estaba cancelada o no está timbrada', 409);
    }

    await this.db.query(
      `INSERT INTO public.fiscal_document_archives (
         id, fiscal_invoice_id, artifact_kind, content_text, sha256_hash,
         sat_cert_number, digital_seal, retention_until, archived_at
       ) VALUES (
         $1::uuid, $2::uuid, $3::text, $4::text, $5::text,
         $6::text, $7::text, $8::timestamptz, $9::timestamptz
       )
       ON CONFLICT (fiscal_invoice_id, artifact_kind) DO NOTHING`,
      [
        toDeterministicAuditUuid(input.cancellationArchive.id),
        input.invoiceId,
        input.cancellationArchive.artifactKind,
        input.cancellationArchive.contentText,
        input.cancellationArchive.sha256Hash,
        input.cancellationArchive.satCertNumber,
        input.cancellationArchive.digitalSeal,
        input.cancellationArchive.retentionUntilIso,
        input.cancellationArchive.archivedAtIso,
      ],
    );

    return this.hydrateInvoice(row);
  }
}

export class PostgresTaxAuditPort implements TaxAuditPort {
  constructor(private readonly db: DbQueryExecutor) {}

  public async writeAuditLog(
    entry: Parameters<TaxAuditPort['writeAuditLog']>[0],
  ): Promise<void> {
    await insertAuditLog(this.db, {
      actorId: entry.actorId ? toDeterministicAuditUuid(entry.actorId) : null,
      actorRole: entry.actorRole ?? 'system',
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      beforeState: entry.beforeState ?? null,
      afterState: entry.afterState ?? null,
      correlationId: toDeterministicAuditUuid(entry.correlationId),
    });
  }
}
