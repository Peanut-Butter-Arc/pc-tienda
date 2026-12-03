import {
  InMemoryTaxAuditPort,
  InMemoryTaxBillingRepository,
  MockSandboxPacAdapter,
  TaxBillingDomainError,
  assertValidSatCfdi40Receiver,
  calculateOrderTaxesSync,
  configureDefaultTaxBillingModule,
  createTaxBillingModule,
  listSupportedUsStateRules,
  normalizeTaxProfileDefaults,
  type CancelElectronicInvoiceInput,
  type CustomerTaxProfileDTO,
  type CustomerTaxProfileInput,
  type EmitElectronicInvoiceOptions,
  type FiscalDocumentArchiveDTO,
  type InvoiceArtifactDTO,
  type OrderFiscalContext,
  type OrderFiscalItemContext,
  type TaxBillingModule,
  type TaxCalculationDTO,
  type TaxDestinationAddress,
  type TaxableLineInput,
  type UsStateTaxRateRule,
} from '@repo/tax-billing';
import { toMoneyCents } from './domain';
import type { SandboxState } from './sandbox/seed';

export interface WebTaxBillingState {
  repository: InMemoryTaxBillingRepository;
  auditPort: InMemoryTaxAuditPort;
  pacAdapter: MockSandboxPacAdapter;
  module: TaxBillingModule;
  calculations: Array<{
    orderId: string | null;
    correlationId: string;
    calculation: TaxCalculationDTO;
  }>;
}

const globalForTax = globalThis as unknown as {
  __pcTiendaWebTaxState?: WebTaxBillingState;
};

function createFreshWebTaxState(): WebTaxBillingState {
  const repository = new InMemoryTaxBillingRepository();
  const auditPort = new InMemoryTaxAuditPort();
  const pacAdapter = new MockSandboxPacAdapter();
  const module = createTaxBillingModule({
    repository,
    pacAdapter,
    auditPort,
  });
  configureDefaultTaxBillingModule(module);
  return {
    repository,
    auditPort,
    pacAdapter,
    module,
    calculations: [],
  };
}

function getWebTaxState(): WebTaxBillingState {
  if (!globalForTax.__pcTiendaWebTaxState) {
    globalForTax.__pcTiendaWebTaxState = createFreshWebTaxState();
  }
  return globalForTax.__pcTiendaWebTaxState;
}

export function resetWebTaxBillingForTests(): void {
  globalForTax.__pcTiendaWebTaxState = createFreshWebTaxState();
}

export function getWebTaxBillingBaseModule(): TaxBillingModule {
  return getWebTaxState().module;
}

function parseShippingCityStatePostal(raw: string): {
  countryCode: string;
  state: string;
  postalCode: string;
  city: string;
} {
  // Formato sandbox: "Benito Juárez, CDMX (CP 03100)"
  const cpMatch = /\(CP\s*(\d{5})\)/i.exec(raw);
  const postalCode = cpMatch?.[1] ?? '03100';
  const beforeCp = raw.replace(/\s*\(CP\s*[^)]+\)\s*/i, '').trim();
  const parts = beforeCp.split(',').map((s) => s.trim());
  const city = parts[0] || 'Benito Juárez';
  const state = parts[1] || 'CDMX';
  return {
    countryCode: 'MX',
    state,
    postalCode,
    city,
  };
}

function syncSandboxOrdersAndProfilesIntoRepo(
  state: SandboxState,
  taxState: WebTaxBillingState,
): void {
  for (const profile of state.taxProfiles ?? []) {
    if (!taxState.repository.taxProfiles.has(profile.id)) {
      taxState.repository.taxProfiles.set(profile.id, {
        ...profile,
        taxRegime: profile.taxRegime as CustomerTaxProfileDTO['taxRegime'],
        defaultUsoCfdi: profile.defaultUsoCfdi as CustomerTaxProfileDTO['defaultUsoCfdi'],
      });
    }
  }

  for (const order of state.orders) {
    const subs = state.fulfillmentOrders.filter((fo) => fo.orderId === order.id);
    const items: OrderFiscalItemContext[] = subs.flatMap((fo) =>
      fo.items.map((item) => {
        const prod = state.products.find((p) => p.id === item.productId);
        const isService =
          prod?.category === 'SERVICE' || fo.sourceType === 'LOCAL_ASSEMBLY';
        return {
          productId: item.productId,
          mpn: item.mpn,
          productName: item.productName,
          category: prod?.category ?? 'HARDWARE',
          satCode: prod?.satCode ?? (isService ? '81111800' : '43211500'),
          quantity: item.quantity,
          unitRetailCents: item.unitRetailCents as unknown as OrderFiscalItemContext['unitRetailCents'],
          isService,
          taxCategory: isService ? 'LABOR' : 'HARDWARE',
        };
      }),
    );

    const supplierCfdiRefs = subs
      .filter((fo) => fo.supplierOrderFolio)
      .map((fo) => `CT-CFDI-${fo.supplierOrderFolio}`);

    const addr = parseShippingCityStatePostal(order.shippingCityState);
    const isCaptured =
      order.paymentStatus === 'captured' || order.paymentStatus === 'partially_refunded';

    const ctx: OrderFiscalContext = {
      orderId: order.id,
      orderNumber: order.orderNumber,
      customerId: order.customerId,
      status: order.status,
      currency: order.currency,
      subtotalCents: order.subtotalCents as unknown as OrderFiscalContext['subtotalCents'],
      shippingTotalCents: order.shippingTotalCents as unknown as OrderFiscalContext['shippingTotalCents'],
      taxTotalCents: order.taxTotalCents as unknown as OrderFiscalContext['taxTotalCents'],
      totalCents: order.totalCents as unknown as OrderFiscalContext['totalCents'],
      fraudRiskScore: order.fraudRiskScore,
      fraudRiskLevel: order.fraudRiskLevel,
      shippingAddress: addr,
      payment: {
        paymentId: `pay_${order.id}`,
        gateway: order.gateway,
        paymentMethodKind: order.paymentMethodKind,
        status: order.paymentStatus,
        capturedCents: (isCaptured ? order.totalCents : toMoneyCents(0)) as unknown as OrderFiscalContext['totalCents'],
        refundedCents: toMoneyCents(0) as unknown as OrderFiscalContext['totalCents'],
      },
      items,
      supplierCfdiRefs,
      defaultTaxProfile: null,
    };
    taxState.repository.seedOrderContext(ctx);
  }
}

export function calculateWebOrderTaxes(
  lines: TaxableLineInput[],
  destinationAddress: TaxDestinationAddress,
  options?: {
    priceIncludesTax?: boolean;
    enableMxBorderStimulus?: boolean;
  },
): TaxCalculationDTO {
  return calculateOrderTaxesSync(lines, destinationAddress, {
    priceIncludesTax: options?.priceIncludesTax,
    jurisdictionPolicy: {
      enableMxBorderStimulus: options?.enableMxBorderStimulus ?? true,
    },
  });
}

export async function emitWebElectronicInvoice(
  state: SandboxState,
  orderId: string,
  options: EmitElectronicInvoiceOptions = {},
): Promise<InvoiceArtifactDTO> {
  const taxState = getWebTaxState();
  syncSandboxOrdersAndProfilesIntoRepo(state, taxState);

  const invoice = await taxState.module.emitElectronicInvoice(orderId, options);
  return invoice;
}

export async function cancelWebElectronicInvoice(
  state: SandboxState,
  input: CancelElectronicInvoiceInput,
): Promise<InvoiceArtifactDTO> {
  const taxState = getWebTaxState();
  syncSandboxOrdersAndProfilesIntoRepo(state, taxState);
  return taxState.module.cancelElectronicInvoice(input);
}

export async function upsertWebCustomerTaxProfile(
  state: SandboxState,
  input: CustomerTaxProfileInput,
  correlationId: string,
): Promise<CustomerTaxProfileDTO> {
  const taxState = getWebTaxState();
  syncSandboxOrdersAndProfilesIntoRepo(state, taxState);

  const nowIso = new Date().toISOString();
  const normalized = normalizeTaxProfileDefaults(input);
  assertValidSatCfdi40Receiver({
    countryCode: normalized.countryCode,
    taxId: normalized.taxId,
    legalName: normalized.legalName,
    taxRegime: normalized.taxRegime,
    usoCfdi: normalized.defaultUsoCfdi,
    postalCode: normalized.fiscalPostalCode,
  });

  const saved = await taxState.module.upsertCustomerTaxProfile(input, correlationId);

  if (!state.taxProfiles) {
    state.taxProfiles = [];
  }
  if (saved.isDefault) {
    for (const p of state.taxProfiles) {
      if (p.customerId === saved.customerId) {
        p.isDefault = false;
      }
    }
  }
  const idx = state.taxProfiles.findIndex(
    (p) => p.id === saved.id || (p.customerId === saved.customerId && p.taxId === saved.taxId),
  );
  const plainRecord = {
    id: saved.id,
    customerId: saved.customerId,
    countryCode: saved.countryCode,
    taxId: saved.taxId,
    legalName: saved.legalName,
    taxRegime: saved.taxRegime,
    defaultUsoCfdi: saved.defaultUsoCfdi,
    fiscalPostalCode: saved.fiscalPostalCode,
    fiscalState: saved.fiscalState,
    fiscalEmail: saved.fiscalEmail,
    isDefault: saved.isDefault,
    isActive: saved.isActive,
    createdAtIso: saved.createdAtIso || nowIso,
    updatedAtIso: saved.updatedAtIso || nowIso,
  };
  if (idx >= 0) {
    state.taxProfiles[idx] = plainRecord;
  } else {
    state.taxProfiles.unshift(plainRecord);
  }

  return saved;
}

export async function listWebCustomerTaxProfiles(
  state: SandboxState,
  customerId: string,
): Promise<CustomerTaxProfileDTO[]> {
  const taxState = getWebTaxState();
  syncSandboxOrdersAndProfilesIntoRepo(state, taxState);
  return taxState.repository.listTaxProfilesForCustomer(customerId);
}

export async function listWebInvoicesForOrder(
  state: SandboxState,
  orderId: string,
): Promise<{
  invoices: InvoiceArtifactDTO[];
  archivesByInvoiceId: Record<string, FiscalDocumentArchiveDTO[]>;
}> {
  const taxState = getWebTaxState();
  syncSandboxOrdersAndProfilesIntoRepo(state, taxState);
  const invoices = await taxState.repository.listInvoicesByOrderId(orderId);
  const archivesByInvoiceId: Record<string, FiscalDocumentArchiveDTO[]> = {};
  for (const inv of invoices) {
    archivesByInvoiceId[inv.id] = await taxState.repository.listArchivesForInvoice(inv.id);
  }
  return { invoices, archivesByInvoiceId };
}

export interface WebTaxBillingSnapshot {
  invoices: InvoiceArtifactDTO[];
  archivesByInvoiceId: Record<string, FiscalDocumentArchiveDTO[]>;
  calculationsCount: number;
  eligibleOrders: Array<{
    orderId: string;
    orderNumber: string;
    status: string;
    paymentStatus: string;
    fraudRiskLevel: string;
    totalCents: number;
    hasActiveInvoice: boolean;
  }>;
  supportedUsStates: UsStateTaxRateRule[];
}

export async function readWebTaxBillingSnapshot(
  state: SandboxState,
): Promise<WebTaxBillingSnapshot> {
  const taxState = getWebTaxState();
  syncSandboxOrdersAndProfilesIntoRepo(state, taxState);

  const invoices = await taxState.repository.listRecentInvoices(50);
  const archivesByInvoiceId: Record<string, FiscalDocumentArchiveDTO[]> = {};
  for (const inv of invoices) {
    archivesByInvoiceId[inv.id] = await taxState.repository.listArchivesForInvoice(inv.id);
  }

  const activeOrderIds = new Set(
    invoices.filter((i) => i.status === 'STAMPED').map((i) => i.orderId),
  );

  return {
    invoices,
    archivesByInvoiceId,
    calculationsCount: taxState.repository.taxCalculations.length,
    eligibleOrders: state.orders.map((o) => ({
      orderId: o.id,
      orderNumber: o.orderNumber,
      status: o.status,
      paymentStatus: o.paymentStatus,
      fraudRiskLevel: o.fraudRiskLevel,
      totalCents: o.totalCents,
      hasActiveInvoice: activeOrderIds.has(o.id),
    })),
    supportedUsStates: listSupportedUsStateRules().slice(0, 12),
  };
}

export { TaxBillingDomainError };
