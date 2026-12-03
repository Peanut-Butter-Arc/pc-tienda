import type {
  CustomerTaxProfileDTO,
  CustomerTaxProfileInput,
  FiscalDocumentArchiveDTO,
  FiscalDocumentType,
  InvoiceArtifactDTO,
  OrderFiscalContext,
  SatCancellationMotive,
  TaxCalculationDTO,
} from '../contracts/index.js';

export interface PacStampRequest {
  invoiceId: string;
  orderId: string;
  orderNumber: string;
  documentType: FiscalDocumentType;
  invoiceSeries: string;
  invoiceFolio: number;
  emitterRfc: string;
  receiverTaxId: string;
  xmlPayload: string;
  cadenaOriginal: string;
  totalCents: number;
  currency: string;
  idempotencyKey: string;
  correlationId: string;
  issuedAtIso: string;
}

export interface PacStampResponse {
  pacProvider: string;
  fiscalUuid: string;
  satCertNumber: string;
  digitalSeal: string;
  satStampDateIso: string;
  stampedXml: string;
}

export interface PacCancelRequest {
  fiscalUuid: string;
  emitterRfc: string;
  receiverTaxId: string;
  totalCents: number;
  motive: SatCancellationMotive;
  replacementFiscalUuid?: string | null | undefined;
  correlationId: string;
}

export interface PacCancelResponse {
  pacProvider: string;
  fiscalUuid: string;
  cancelledAtIso: string;
  cancellationAckXml: string;
}

export interface PacProviderAdapterPort {
  readonly providerName: string;
  stampDocument(request: PacStampRequest): Promise<PacStampResponse>;
  cancelDocument(request: PacCancelRequest): Promise<PacCancelResponse>;
}

export interface PersistIssuedInvoiceInput {
  invoice: InvoiceArtifactDTO;
  archives: FiscalDocumentArchiveDTO[];
}

export interface TaxBillingRepositoryPort {
  getOrderFiscalContext(orderId: string): Promise<OrderFiscalContext | null>;
  saveTaxCalculation(calculation: TaxCalculationDTO, orderId: string | null, correlationId: string): Promise<void>;
  getTaxProfileById(profileId: string): Promise<CustomerTaxProfileDTO | null>;
  getDefaultTaxProfileForCustomer(customerId: string): Promise<CustomerTaxProfileDTO | null>;
  listTaxProfilesForCustomer(customerId: string): Promise<CustomerTaxProfileDTO[]>;
  upsertCustomerTaxProfile(input: CustomerTaxProfileInput, nowIso: string): Promise<CustomerTaxProfileDTO>;
  allocateNextInvoiceFolio(series: string): Promise<number>;
  findActivePrimaryInvoiceByOrderId(orderId: string): Promise<InvoiceArtifactDTO | null>;
  findInvoiceByIdempotencyKey(idempotencyKey: string): Promise<InvoiceArtifactDTO | null>;
  getInvoiceById(invoiceId: string): Promise<InvoiceArtifactDTO | null>;
  listInvoicesByOrderId(orderId: string): Promise<InvoiceArtifactDTO[]>;
  listRecentInvoices(limit?: number): Promise<InvoiceArtifactDTO[]>;
  listArchivesForInvoice(invoiceId: string): Promise<FiscalDocumentArchiveDTO[]>;
  persistStampedInvoice(input: PersistIssuedInvoiceInput): Promise<InvoiceArtifactDTO>;
  markInvoiceCancelled(input: {
    invoiceId: string;
    cancelledAtIso: string;
    cancellationReason: string;
    replacementFiscalUuid: string | null;
    cancellationArchive: FiscalDocumentArchiveDTO;
  }): Promise<InvoiceArtifactDTO>;
}

export interface TaxAuditPort {
  writeAuditLog(entry: {
    actorId: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    entityId: string;
    beforeState?: Record<string, unknown> | null | undefined;
    afterState?: Record<string, unknown> | null | undefined;
    correlationId: string;
  }): Promise<void>;
}

export interface TaxBillingNotificationPort {
  onInvoiceIssued?(invoice: InvoiceArtifactDTO): Promise<void>;
  onInvoiceCancelled?(invoice: InvoiceArtifactDTO): Promise<void>;
}
