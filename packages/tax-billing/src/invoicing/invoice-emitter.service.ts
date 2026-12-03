import { randomUUID } from 'node:crypto';
import type { OrderStatus, PaymentStatus } from '@repo/contracts';
import { addMoney, toMoneyCents } from '@repo/domain';
import {
  FiscalEmitterConfigSchema,
  SatCancellationMotiveSchema,
  TaxBillingDomainError,
  type CustomerTaxProfileDTO,
  type CustomerTaxProfileInput,
  type FiscalDocumentArchiveDTO,
  type FiscalDocumentType,
  type FiscalEmitterConfig,
  type InvoiceArtifactDTO,
  type OrderFiscalContext,
  type SatCancellationMotive,
  type SatUsoCfdi,
  type TaxDestinationAddress,
  type TaxableLineInput,
} from '../contracts/index.js';
import { buildFiscalDocumentXml, sha256Hex } from '../cfdi/cfdi-xml-builder.js';
import {
  assertValidSatCfdi40Receiver,
  buildDefaultPublicGeneralMxProfile,
  mapPaymentMethodToSatFormaPago,
} from '../cfdi/sat-catalogs.js';
import type {
  PacProviderAdapterPort,
  TaxAuditPort,
  TaxBillingNotificationPort,
  TaxBillingRepositoryPort,
} from '../ports/tax-billing-ports.js';
import type { JurisdictionTaxPolicy } from '../tax/jurisdiction-rules.js';
import { calculateOrderTaxesSync } from '../tax/tax-calculator.service.js';

const INVOICEABLE_ORDER_STATUSES = new Set<OrderStatus>([
  'PAID_VERIFYING_FRAUD',
  'FULFILLMENT_IN_PROGRESS',
  'PARTIALLY_FULFILLED',
  'PARTIALLY_REFUNDED',
  'COMPLETED',
]);

const CAPTURED_PAYMENT_STATUSES = new Set<PaymentStatus>(['captured', 'partially_refunded']);

export interface EmitElectronicInvoiceOptions {
  taxProfileId?: string | undefined;
  taxProfileOverride?: Partial<CustomerTaxProfileInput> | undefined;
  usoCfdi?: SatUsoCfdi | undefined;
  destinationAddressOverride?: TaxDestinationAddress | undefined;
  idempotencyKey?: string | undefined;
  correlationId?: string | undefined;
  actorId?: string | undefined;
  actorRole?: string | undefined;
  exchangeRateMicros?: number | undefined;
}

export interface CancelElectronicInvoiceInput {
  invoiceId: string;
  motive: SatCancellationMotive;
  replacementFiscalUuid?: string | null | undefined;
  actorId: string;
  actorRole?: string | undefined;
  correlationId?: string | undefined;
}

export interface InvoiceEmitterServiceDeps {
  repository: TaxBillingRepositoryPort;
  pacAdapter: PacProviderAdapterPort;
  auditPort?: TaxAuditPort | undefined;
  notificationPort?: TaxBillingNotificationPort | undefined;
  emitterConfig?: Partial<FiscalEmitterConfig> | undefined;
  jurisdictionPolicy?: JurisdictionTaxPolicy | undefined;
  now?: (() => Date) | undefined;
}

function addYearsIso(base: Date, years: number): string {
  const copy = new Date(base.getTime());
  copy.setUTCFullYear(copy.getUTCFullYear() + years);
  return copy.toISOString();
}

function assertOrderEligibleForInvoicing(
  order: OrderFiscalContext,
  correlationId: string,
): void {
  if (
    order.status === 'MANUAL_FRAUD_REVIEW' ||
    (order.status === 'PAID_VERIFYING_FRAUD' && order.fraudRiskLevel === 'HIGH')
  ) {
    throw new TaxBillingDomainError(
      'ORDER_HELD_BY_FRAUD',
      `Orden ${order.orderNumber} está retenida por revisión antifraude (${order.fraudRiskLevel}, score ${order.fraudRiskScore}); prohibido timbrar factura hasta aprobación del staff (R-SEC-05).`,
      403,
      { orderId: order.orderId, orderStatus: order.status, fraudRiskLevel: order.fraudRiskLevel },
      correlationId,
    );
  }

  if (!INVOICEABLE_ORDER_STATUSES.has(order.status)) {
    throw new TaxBillingDomainError(
      'INVOICE_NOT_ELIGIBLE',
      `Orden ${order.orderNumber} en estado ${order.status} no es elegible para facturación electrónica (requiere pago confirmado).`,
      409,
      { orderId: order.orderId, orderStatus: order.status },
      correlationId,
    );
  }

  if (
    !order.payment ||
    !CAPTURED_PAYMENT_STATUSES.has(order.payment.status) ||
    order.payment.capturedCents <= 0
  ) {
    throw new TaxBillingDomainError(
      'PAYMENT_NOT_CAPTURED',
      `Orden ${order.orderNumber} no cuenta con captura definitiva de pago (estado actual: ${order.payment?.status ?? 'SIN_PAGO'}). No se factura sobre pre-autorizaciones.`,
      409,
      {
        orderId: order.orderId,
        paymentStatus: order.payment?.status ?? null,
        capturedCents: order.payment?.capturedCents ?? 0,
      },
      correlationId,
    );
  }
}

export class InvoiceEmitterService {
  private readonly emitter: FiscalEmitterConfig;
  private readonly now: () => Date;

  constructor(private readonly deps: InvoiceEmitterServiceDeps) {
    this.emitter = FiscalEmitterConfigSchema.parse(deps.emitterConfig ?? {});
    this.now = deps.now ?? (() => new Date());
  }

  public async upsertCustomerTaxProfile(
    input: CustomerTaxProfileInput,
    correlationId: string = randomUUID(),
  ): Promise<CustomerTaxProfileDTO> {
    const nowIso = this.now().toISOString();
    const profile = await this.deps.repository.upsertCustomerTaxProfile(input, nowIso);
    if (this.deps.auditPort) {
      await this.deps.auditPort.writeAuditLog({
        actorId: input.customerId,
        actorRole: 'customer',
        action: 'CUSTOMER_TAX_PROFILE_UPSERTED',
        entityType: 'customer_tax_profile',
        entityId: profile.id,
        afterState: {
          countryCode: profile.countryCode,
          taxId: profile.taxId,
          taxRegime: profile.taxRegime,
          defaultUsoCfdi: profile.defaultUsoCfdi,
          fiscalPostalCode: profile.fiscalPostalCode,
        },
        correlationId,
      });
    }
    return profile;
  }

  public async emitElectronicInvoice(
    orderId: string,
    options: EmitElectronicInvoiceOptions = {},
  ): Promise<InvoiceArtifactDTO> {
    const correlationId = options.correlationId ?? randomUUID();
    const idempotencyKey = options.idempotencyKey ?? `invoice:ingreso:${orderId}`;

    // 1. Verificar idempotencia previa por llave y por orden activa
    const existingByIdem = await this.deps.repository.findInvoiceByIdempotencyKey(idempotencyKey);
    if (existingByIdem && existingByIdem.status === 'STAMPED') {
      return { ...existingByIdem, alreadyIssued: true };
    }

    const order = await this.deps.repository.getOrderFiscalContext(orderId);
    if (!order) {
      throw new TaxBillingDomainError(
        'ORDER_NOT_FOUND',
        `Orden ${orderId} no encontrada para facturación`,
        404,
        { orderId },
        correlationId,
      );
    }

    // 2. Reglas estrictas: solo tras captura definitiva y fuera de retención antifraude
    assertOrderEligibleForInvoicing(order, correlationId);

    const existingActive = await this.deps.repository.findActivePrimaryInvoiceByOrderId(orderId);
    if (existingActive) {
      return { ...existingActive, alreadyIssued: true };
    }

    // 3. Resolver receptor fiscal (perfil indicado, perfil default del cliente o Público en General SAT)
    const explicitProfile = options.taxProfileId
      ? await this.deps.repository.getTaxProfileById(options.taxProfileId)
      : null;
    if (options.taxProfileId && !explicitProfile) {
      throw new TaxBillingDomainError(
        'TAX_PROFILE_NOT_FOUND',
        `Perfil fiscal ${options.taxProfileId} no encontrado`,
        404,
        { taxProfileId: options.taxProfileId },
        correlationId,
      );
    }

    const resolvedProfile = explicitProfile ?? order.defaultTaxProfile;
    const destination = options.destinationAddressOverride ?? order.shippingAddress;
    const countryCode = (destination.countryCode ?? 'MX').toUpperCase();

    const receiver = (() => {
      if (options.taxProfileOverride?.taxId) {
        const taxId = options.taxProfileOverride.taxId.trim().toUpperCase();
        const isGenericMx =
          countryCode === 'MX' &&
          (taxId === 'XAXX010101000' || taxId === 'XEXX010101000');
        return {
          countryCode: (options.taxProfileOverride.countryCode ??
            (countryCode === 'US' ? 'US' : countryCode === 'MX' ? 'MX' : 'OTHER')) as
            | 'MX'
            | 'US'
            | 'OTHER',
          taxId,
          legalName: (
            options.taxProfileOverride.legalName ??
            (isGenericMx ? 'PUBLICO EN GENERAL' : 'CLIENTE PC TIENDA')
          )
            .trim()
            .toUpperCase(),
          taxRegime:
            options.taxProfileOverride.taxRegime ??
            (isGenericMx ? '616' : countryCode === 'US' ? 'US_RETAIL' : taxId.length === 12 ? '601' : '612'),
          usoCfdi:
            options.usoCfdi ??
            options.taxProfileOverride.defaultUsoCfdi ??
            (isGenericMx ? 'S01' : 'G01'),
          postalCode:
            options.taxProfileOverride.fiscalPostalCode ??
            (isGenericMx ? this.emitter.postalCode : destination.postalCode),
        };
      }

      if (resolvedProfile) {
        const usoCfdi =
          options.usoCfdi ??
          (resolvedProfile.taxId === 'XAXX010101000' ? 'S01' : resolvedProfile.defaultUsoCfdi);
        return {
          countryCode: resolvedProfile.countryCode,
          taxId: resolvedProfile.taxId,
          legalName: resolvedProfile.legalName,
          taxRegime: resolvedProfile.taxRegime,
          usoCfdi,
          postalCode: resolvedProfile.fiscalPostalCode,
        };
      }

      if (countryCode === 'MX') {
        const pub = buildDefaultPublicGeneralMxProfile(this.emitter.postalCode);
        return {
          countryCode: 'MX' as const,
          ...pub,
        };
      }

      return {
        countryCode: (countryCode === 'US' ? 'US' : 'OTHER') as 'US' | 'OTHER',
        taxId: countryCode === 'US' ? 'US-RETAIL-CUSTOMER' : 'XEXX010101000',
        legalName: 'RETAIL CUSTOMER',
        taxRegime: 'US_RETAIL' as const,
        usoCfdi: 'S01' as const,
        postalCode: destination.postalCode,
      };
    })();

    assertValidSatCfdi40Receiver(receiver);

    // 4. Construir líneas gravables separando HARDWARE vs LABOR vs SHIPPING (R-REP-04)
    const taxableLines: TaxableLineInput[] = order.items.map((item, idx) => ({
      lineId: `ord-item-${idx + 1}`,
      productId: item.productId,
      mpn: item.mpn,
      description: item.productName,
      taxCategory: item.taxCategory ?? (item.isService ? 'LABOR' : 'HARDWARE'),
      satProdServCode: item.satCode ?? (item.isService ? '81111800' : '43211500'),
      satUnitCode: item.isService ? 'E48' : 'H87',
      quantity: item.quantity,
      unitAmountCents: item.unitRetailCents,
      priceIncludesTax: countryCode === 'MX',
      currency: order.currency,
    }));

    if (order.shippingTotalCents > 0) {
      taxableLines.push({
        lineId: 'ord-shipping-1',
        productId: null,
        mpn: 'SHIPPING-FEE',
        description: 'Servicio de envío y logística de sub-órdenes',
        taxCategory: 'SHIPPING',
        satProdServCode: '78102200',
        satUnitCode: 'E48',
        quantity: 1,
        unitAmountCents: order.shippingTotalCents,
        priceIncludesTax: countryCode === 'MX',
        currency: order.currency,
      });
    }

    if (taxableLines.length === 0) {
      taxableLines.push({
        lineId: 'ord-fallback-1',
        productId: null,
        mpn: order.orderNumber,
        description: `Compra Hardware PC Tienda (${order.orderNumber})`,
        taxCategory: 'HARDWARE',
        satProdServCode: '43211500',
        satUnitCode: 'H87',
        quantity: 1,
        unitAmountCents: order.totalCents,
        priceIncludesTax: countryCode === 'MX',
        currency: order.currency,
      });
    }

    const taxCalc = calculateOrderTaxesSync(taxableLines, destination, {
      priceIncludesTax: countryCode === 'MX',
      currency: order.currency,
      jurisdictionPolicy: this.deps.jurisdictionPolicy,
      now: this.now,
    });

    if (taxCalc.grandTotalCents !== order.totalCents) {
      throw new TaxBillingDomainError(
        'TAX_RECONCILIATION_MISMATCH',
        `Descuadre fiscal al emitir factura para ${order.orderNumber}: total calculado (${taxCalc.grandTotalCents}) != total cobrado (${order.totalCents})`,
        409,
        {
          orderId: order.orderId,
          calculatedTotalCents: taxCalc.grandTotalCents,
          orderTotalCents: order.totalCents,
        },
        correlationId,
      );
    }

    await this.deps.repository.saveTaxCalculation(taxCalc, order.orderId, correlationId);

    // 5. Preparar documento fiscal + CFDI 4.0 XML
    const nowDate = this.now();
    const issuedAtIso = nowDate.toISOString();
    const retentionUntilIso = addYearsIso(nowDate, this.emitter.retentionYears);
    const invoiceId = randomUUID();
    const invoiceFolio = await this.deps.repository.allocateNextInvoiceFolio(
      this.emitter.invoiceSeries,
    );

    const documentType: FiscalDocumentType =
      countryCode === 'MX'
        ? 'CFDI_4_0_INGRESO'
        : countryCode === 'US'
          ? 'US_SALES_TAX_RECEIPT'
          : 'COMMERCIAL_EXPORT_INVOICE';

    const { formaPago, metodoPago } = mapPaymentMethodToSatFormaPago(
      order.payment?.paymentMethodKind ?? 'card',
    );
    const exchangeRateMicros = options.exchangeRateMicros ?? 1_000_000;

    const xmlBuild = buildFiscalDocumentXml({
      documentType,
      invoiceSeries: this.emitter.invoiceSeries,
      invoiceFolio,
      issuedAtIso,
      paymentFormSat: formaPago,
      paymentMethodSat: metodoPago,
      currency: order.currency,
      exchangeRateMicros,
      exportacionCode: countryCode === 'MX' ? '01' : '02',
      emitter: {
        rfc: this.emitter.rfc,
        legalName: this.emitter.legalName,
        taxRegime: this.emitter.taxRegime,
        postalCode: this.emitter.postalCode,
        satCertNumber: this.emitter.satCertNumber,
      },
      receiver: {
        taxId: receiver.taxId,
        legalName: receiver.legalName,
        taxRegime: receiver.taxRegime,
        postalCode: receiver.postalCode,
        usoCfdi: receiver.usoCfdi,
      },
      lines: taxCalc.lines,
      subtotalExTaxCents: taxCalc.subtotalExTaxCents,
      taxTotalCents: taxCalc.taxTotalCents,
      grandTotalCents: taxCalc.grandTotalCents,
      jurisdictionCode: taxCalc.jurisdiction.taxRegimeCode,
    });

    // 6. Timbrar vía PAC autorizado (Sandbox Mock o HTTP PAC con credenciales cifradas)
    const pacStamp = await this.deps.pacAdapter.stampDocument({
      invoiceId,
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      documentType,
      invoiceSeries: this.emitter.invoiceSeries,
      invoiceFolio,
      emitterRfc: this.emitter.rfc,
      receiverTaxId: receiver.taxId,
      xmlPayload: xmlBuild.unsignedXml,
      cadenaOriginal: xmlBuild.cadenaOriginal,
      totalCents: taxCalc.grandTotalCents,
      currency: order.currency,
      idempotencyKey,
      correlationId,
      issuedAtIso,
    });

    const xmlSha256 = sha256Hex(pacStamp.stampedXml);
    const cadenaSha256 = sha256Hex(xmlBuild.cadenaOriginal);
    const timbreJson = JSON.stringify({
      fiscalUuid: pacStamp.fiscalUuid,
      pacProvider: pacStamp.pacProvider,
      satCertNumber: pacStamp.satCertNumber,
      digitalSeal: pacStamp.digitalSeal,
      satStampDateIso: pacStamp.satStampDateIso,
      xmlSha256,
    });
    const pdfSummaryJson = JSON.stringify({
      orderNumber: order.orderNumber,
      fiscalUuid: pacStamp.fiscalUuid,
      seriesFolio: `${this.emitter.invoiceSeries}-${invoiceFolio}`,
      emitter: this.emitter,
      receiver,
      subtotalExTaxCents: taxCalc.subtotalExTaxCents,
      taxTotalCents: taxCalc.taxTotalCents,
      grandTotalCents: taxCalc.grandTotalCents,
      breakdownByCategory: taxCalc.breakdownByCategory,
      supplierCfdiRefs: order.supplierCfdiRefs,
    });

    const archives: FiscalDocumentArchiveDTO[] = [
      {
        id: randomUUID(),
        fiscalInvoiceId: invoiceId,
        artifactKind: 'CFDI_XML',
        contentText: pacStamp.stampedXml,
        sha256Hash: xmlSha256,
        satCertNumber: pacStamp.satCertNumber,
        digitalSeal: pacStamp.digitalSeal,
        retentionUntilIso,
        archivedAtIso: issuedAtIso,
      },
      {
        id: randomUUID(),
        fiscalInvoiceId: invoiceId,
        artifactKind: 'CADENA_ORIGINAL',
        contentText: xmlBuild.cadenaOriginal,
        sha256Hash: cadenaSha256,
        satCertNumber: pacStamp.satCertNumber,
        digitalSeal: pacStamp.digitalSeal,
        retentionUntilIso,
        archivedAtIso: issuedAtIso,
      },
      {
        id: randomUUID(),
        fiscalInvoiceId: invoiceId,
        artifactKind: 'TIMBRE_JSON',
        contentText: timbreJson,
        sha256Hash: sha256Hex(timbreJson),
        satCertNumber: pacStamp.satCertNumber,
        digitalSeal: pacStamp.digitalSeal,
        retentionUntilIso,
        archivedAtIso: issuedAtIso,
      },
      {
        id: randomUUID(),
        fiscalInvoiceId: invoiceId,
        artifactKind: 'PDF_DATA_JSON',
        contentText: pdfSummaryJson,
        sha256Hash: sha256Hex(pdfSummaryJson),
        satCertNumber: pacStamp.satCertNumber,
        digitalSeal: pacStamp.digitalSeal,
        retentionUntilIso,
        archivedAtIso: issuedAtIso,
      },
    ];

    const hardwareTaxCents = addMoney(
      toMoneyCents(0, order.currency),
      taxCalc.breakdownByCategory.hardware.taxCents,
    );

    const artifact: InvoiceArtifactDTO = {
      id: invoiceId,
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      paymentId: order.payment?.paymentId ?? null,
      taxCalculationId: taxCalc.calculationId,
      taxProfileId: resolvedProfile?.id ?? null,
      customerId: order.customerId,
      invoiceSeries: this.emitter.invoiceSeries,
      invoiceFolio,
      documentType,
      status: 'STAMPED',
      fiscalUuid: pacStamp.fiscalUuid,
      pacProvider: pacStamp.pacProvider,
      emitter: {
        rfc: this.emitter.rfc,
        legalName: this.emitter.legalName,
        taxRegime: this.emitter.taxRegime,
        postalCode: this.emitter.postalCode,
      },
      receiver: {
        taxId: receiver.taxId,
        legalName: receiver.legalName,
        taxRegime: receiver.taxRegime,
        postalCode: receiver.postalCode,
        usoCfdi: receiver.usoCfdi,
      },
      paymentFormSat: formaPago,
      paymentMethodSat: metodoPago,
      currency: order.currency,
      exchangeRateMicros,
      subtotalExTaxCents: taxCalc.subtotalExTaxCents,
      taxTotalCents: taxCalc.taxTotalCents,
      grandTotalCents: taxCalc.grandTotalCents,
      hardwareTaxCents,
      laborTaxCents: taxCalc.breakdownByCategory.labor.taxCents,
      shippingTaxCents: taxCalc.breakdownByCategory.shipping.taxCents,
      lines: taxCalc.lines,
      supplierCfdiRefs: order.supplierCfdiRefs,
      xmlContent: pacStamp.stampedXml,
      xmlSha256,
      cadenaOriginal: xmlBuild.cadenaOriginal,
      satCertNumber: pacStamp.satCertNumber,
      digitalSeal: pacStamp.digitalSeal,
      satStampDateIso: pacStamp.satStampDateIso,
      retentionUntilIso,
      issuedAtIso,
      cancelledAtIso: null,
      cancellationReason: null,
      replacementFiscalUuid: null,
      idempotencyKey,
      correlationId,
      alreadyIssued: false,
    };

    const persisted = await this.deps.repository.persistStampedInvoice({
      invoice: artifact,
      archives,
    });

    if (!persisted.alreadyIssued) {
      if (this.deps.auditPort) {
        await this.deps.auditPort.writeAuditLog({
          actorId: options.actorId ?? order.customerId,
          actorRole: options.actorRole ?? 'system',
          action: 'ELECTRONIC_INVOICE_STAMPED',
          entityType: 'fiscal_invoice',
          entityId: persisted.id,
          afterState: {
            orderId: persisted.orderId,
            fiscalUuid: persisted.fiscalUuid,
            documentType: persisted.documentType,
            receiverTaxId: persisted.receiver.taxId,
            grandTotalCents: persisted.grandTotalCents,
            taxTotalCents: persisted.taxTotalCents,
            retentionUntilIso: persisted.retentionUntilIso,
            xmlSha256: persisted.xmlSha256,
          },
          correlationId,
        });
      }

      if (this.deps.notificationPort?.onInvoiceIssued) {
        await this.deps.notificationPort.onInvoiceIssued(persisted);
      }
    }

    return persisted;
  }

  public async cancelElectronicInvoice(
    input: CancelElectronicInvoiceInput,
  ): Promise<InvoiceArtifactDTO> {
    const correlationId = input.correlationId ?? randomUUID();
    const motive = SatCancellationMotiveSchema.parse(input.motive);

    if (motive === '01' && !input.replacementFiscalUuid) {
      throw new TaxBillingDomainError(
        'INVALID_SAT_CATALOG_COMBINATION',
        'Motivo de cancelación SAT "01" (Comprobante emitido con errores con relación) exige replacementFiscalUuid',
        400,
        { invoiceId: input.invoiceId, motive },
        correlationId,
      );
    }

    const existing = await this.deps.repository.getInvoiceById(input.invoiceId);
    if (!existing) {
      throw new TaxBillingDomainError(
        'INVOICE_NOT_FOUND',
        `Factura fiscal ${input.invoiceId} no encontrada`,
        404,
        { invoiceId: input.invoiceId },
        correlationId,
      );
    }
    if (existing.status === 'CANCELLED') {
      throw new TaxBillingDomainError(
        'INVOICE_ALREADY_CANCELLED',
        `La factura ${existing.fiscalUuid} ya fue cancelada previamente`,
        409,
        { invoiceId: existing.id },
        correlationId,
      );
    }

    const pacCancel = await this.deps.pacAdapter.cancelDocument({
      fiscalUuid: existing.fiscalUuid,
      emitterRfc: existing.emitter.rfc,
      receiverTaxId: existing.receiver.taxId,
      totalCents: existing.grandTotalCents,
      motive,
      replacementFiscalUuid: input.replacementFiscalUuid ?? null,
      correlationId,
    });

    const ackArchive: FiscalDocumentArchiveDTO = {
      id: randomUUID(),
      fiscalInvoiceId: existing.id,
      artifactKind: 'CANCELLATION_ACK_XML',
      contentText: pacCancel.cancellationAckXml,
      sha256Hash: sha256Hex(pacCancel.cancellationAckXml),
      satCertNumber: existing.satCertNumber,
      digitalSeal: existing.digitalSeal,
      retentionUntilIso: existing.retentionUntilIso,
      archivedAtIso: pacCancel.cancelledAtIso,
    };

    const updated = await this.deps.repository.markInvoiceCancelled({
      invoiceId: existing.id,
      cancelledAtIso: pacCancel.cancelledAtIso,
      cancellationReason: `SAT_MOTIVE_${motive}`,
      replacementFiscalUuid: input.replacementFiscalUuid ?? null,
      cancellationArchive: ackArchive,
    });

    if (this.deps.auditPort) {
      await this.deps.auditPort.writeAuditLog({
        actorId: input.actorId,
        actorRole: input.actorRole ?? 'admin',
        action: 'ELECTRONIC_INVOICE_CANCELLED',
        entityType: 'fiscal_invoice',
        entityId: updated.id,
        beforeState: { status: 'STAMPED', fiscalUuid: existing.fiscalUuid },
        afterState: {
          status: 'CANCELLED',
          motive,
          cancelledAtIso: updated.cancelledAtIso,
          replacementFiscalUuid: updated.replacementFiscalUuid,
        },
        correlationId,
      });
    }

    if (this.deps.notificationPort?.onInvoiceCancelled) {
      await this.deps.notificationPort.onInvoiceCancelled(updated);
    }

    return updated;
  }
}
