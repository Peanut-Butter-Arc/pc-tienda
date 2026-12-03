import { randomUUID } from 'node:crypto';
import {
  CustomerTaxProfileInputSchema,
  TaxBillingDomainError,
  type CustomerTaxProfileDTO,
  type CustomerTaxProfileInput,
  type FiscalDocumentArchiveDTO,
  type InvoiceArtifactDTO,
  type OrderFiscalContext,
  type TaxCalculationDTO,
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

export class InMemoryTaxBillingRepository implements TaxBillingRepositoryPort {
  public readonly orders = new Map<string, OrderFiscalContext>();
  public readonly taxCalculations: Array<{
    orderId: string | null;
    correlationId: string;
    calculation: TaxCalculationDTO;
  }> = [];
  public readonly taxProfiles = new Map<string, CustomerTaxProfileDTO>();
  public readonly invoices = new Map<string, InvoiceArtifactDTO>();
  public readonly archives = new Map<string, FiscalDocumentArchiveDTO[]>();
  private folioCounter = 1000;

  public seedOrderContext(ctx: OrderFiscalContext): void {
    this.orders.set(ctx.orderId, structuredClone(ctx));
  }

  public async getOrderFiscalContext(orderId: string): Promise<OrderFiscalContext | null> {
    const found = this.orders.get(orderId);
    if (!found) return null;
    const cloned = structuredClone(found);
    if (!cloned.defaultTaxProfile) {
      cloned.defaultTaxProfile = await this.getDefaultTaxProfileForCustomer(cloned.customerId);
    }
    return cloned;
  }

  public async saveTaxCalculation(
    calculation: TaxCalculationDTO,
    orderId: string | null,
    correlationId: string,
  ): Promise<void> {
    this.taxCalculations.unshift({
      orderId,
      correlationId,
      calculation: structuredClone(calculation),
    });
  }

  public async getTaxProfileById(profileId: string): Promise<CustomerTaxProfileDTO | null> {
    const found = this.taxProfiles.get(profileId);
    return found && found.isActive ? structuredClone(found) : null;
  }

  public async getDefaultTaxProfileForCustomer(
    customerId: string,
  ): Promise<CustomerTaxProfileDTO | null> {
    const profiles = [...this.taxProfiles.values()].filter(
      (p) => p.customerId === customerId && p.isActive,
    );
    const preferred = profiles.find((p) => p.isDefault) ?? profiles[0] ?? null;
    return preferred ? structuredClone(preferred) : null;
  }

  public async listTaxProfilesForCustomer(
    customerId: string,
  ): Promise<CustomerTaxProfileDTO[]> {
    return [...this.taxProfiles.values()]
      .filter((p) => p.customerId === customerId && p.isActive)
      .sort((a, b) => (a.isDefault === b.isDefault ? 0 : a.isDefault ? -1 : 1))
      .map((p) => structuredClone(p));
  }

  public async upsertCustomerTaxProfile(
    rawInput: CustomerTaxProfileInput,
    nowIso: string,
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

    if (parsed.isDefault) {
      for (const existing of this.taxProfiles.values()) {
        if (existing.customerId === parsed.customerId && existing.isActive) {
          existing.isDefault = false;
        }
      }
    }

    const existingById = parsed.id ? this.taxProfiles.get(parsed.id) : undefined;
    const existingByTaxId = [...this.taxProfiles.values()].find(
      (p) =>
        p.customerId === parsed.customerId &&
        p.taxId === normalized.taxId &&
        p.isActive,
    );
    const existing = existingById ?? existingByTaxId;

    if (existing) {
      const updated: CustomerTaxProfileDTO = {
        ...existing,
        countryCode: normalized.countryCode,
        taxId: normalized.taxId,
        legalName: normalized.legalName,
        taxRegime: normalized.taxRegime,
        defaultUsoCfdi: normalized.defaultUsoCfdi,
        fiscalPostalCode: normalized.fiscalPostalCode,
        fiscalState: parsed.fiscalState,
        fiscalEmail: parsed.fiscalEmail ?? existing.fiscalEmail,
        isDefault: parsed.isDefault,
        updatedAtIso: nowIso,
      };
      this.taxProfiles.set(updated.id, updated);
      return structuredClone(updated);
    }

    const created: CustomerTaxProfileDTO = {
      id: parsed.id ?? randomUUID(),
      customerId: parsed.customerId,
      countryCode: normalized.countryCode,
      taxId: normalized.taxId,
      legalName: normalized.legalName,
      taxRegime: normalized.taxRegime,
      defaultUsoCfdi: normalized.defaultUsoCfdi,
      fiscalPostalCode: normalized.fiscalPostalCode,
      fiscalState: parsed.fiscalState,
      fiscalEmail: parsed.fiscalEmail ?? null,
      isDefault: parsed.isDefault,
      isActive: true,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };
    this.taxProfiles.set(created.id, created);
    return structuredClone(created);
  }

  public async allocateNextInvoiceFolio(_series: string): Promise<number> {
    this.folioCounter += 1;
    return this.folioCounter;
  }

  public async findActivePrimaryInvoiceByOrderId(
    orderId: string,
  ): Promise<InvoiceArtifactDTO | null> {
    for (const inv of this.invoices.values()) {
      if (
        inv.orderId === orderId &&
        inv.status === 'STAMPED' &&
        inv.documentType !== 'CFDI_4_0_EGRESO'
      ) {
        return structuredClone(inv);
      }
    }
    return null;
  }

  public async findInvoiceByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<InvoiceArtifactDTO | null> {
    for (const inv of this.invoices.values()) {
      if (inv.idempotencyKey === idempotencyKey) {
        return structuredClone(inv);
      }
    }
    return null;
  }

  public async getInvoiceById(invoiceId: string): Promise<InvoiceArtifactDTO | null> {
    const found = this.invoices.get(invoiceId);
    return found ? structuredClone(found) : null;
  }

  public async listInvoicesByOrderId(orderId: string): Promise<InvoiceArtifactDTO[]> {
    return [...this.invoices.values()]
      .filter((i) => i.orderId === orderId)
      .sort((a, b) => b.issuedAtIso.localeCompare(a.issuedAtIso))
      .map((i) => structuredClone(i));
  }

  public async listRecentInvoices(limit = 50): Promise<InvoiceArtifactDTO[]> {
    return [...this.invoices.values()]
      .sort((a, b) => b.issuedAtIso.localeCompare(a.issuedAtIso))
      .slice(0, limit)
      .map((i) => structuredClone(i));
  }

  public async listArchivesForInvoice(invoiceId: string): Promise<FiscalDocumentArchiveDTO[]> {
    return structuredClone(this.archives.get(invoiceId) ?? []);
  }

  public async persistStampedInvoice(
    input: PersistIssuedInvoiceInput,
  ): Promise<InvoiceArtifactDTO> {
    const clone = structuredClone(input.invoice);
    this.invoices.set(clone.id, clone);
    this.archives.set(clone.id, structuredClone(input.archives));
    return structuredClone(clone);
  }

  public async markInvoiceCancelled(input: {
    invoiceId: string;
    cancelledAtIso: string;
    cancellationReason: string;
    replacementFiscalUuid: string | null;
    cancellationArchive: FiscalDocumentArchiveDTO;
  }): Promise<InvoiceArtifactDTO> {
    const existing = this.invoices.get(input.invoiceId);
    if (!existing) {
      throw new TaxBillingDomainError('INVOICE_NOT_FOUND', 'Factura no encontrada', 404);
    }
    if (existing.status === 'CANCELLED') {
      throw new TaxBillingDomainError('INVOICE_ALREADY_CANCELLED', 'La factura ya fue cancelada', 409);
    }
    existing.status = 'CANCELLED';
    existing.cancelledAtIso = input.cancelledAtIso;
    existing.cancellationReason = input.cancellationReason;
    existing.replacementFiscalUuid = input.replacementFiscalUuid;

    const list = this.archives.get(existing.id) ?? [];
    list.push(structuredClone(input.cancellationArchive));
    this.archives.set(existing.id, list);

    return structuredClone(existing);
  }
}

export class InMemoryTaxAuditPort implements TaxAuditPort {
  public readonly entries: Array<Parameters<TaxAuditPort['writeAuditLog']>[0]> = [];

  public async writeAuditLog(
    entry: Parameters<TaxAuditPort['writeAuditLog']>[0],
  ): Promise<void> {
    this.entries.push(structuredClone(entry));
  }
}
