import type { AddressDTO } from '@repo/contracts';
import type { DbQueryExecutor } from '@repo/db';
import type { EncryptedBlob } from '@repo/security';
import {
  HttpPacProviderAdapter,
  type HttpPacAdapterOptions,
} from './adapters/http-pac.adapter.js';
import {
  InMemoryTaxAuditPort,
  InMemoryTaxBillingRepository,
} from './adapters/in-memory-tax-billing-stores.js';
import { MockSandboxPacAdapter } from './adapters/mock-sandbox-pac.adapter.js';
import {
  PostgresTaxAuditPort,
  PostgresTaxBillingRepository,
} from './adapters/postgres-tax-billing-stores.js';
import {
  TaxBillingDomainError,
  type CustomerTaxProfileDTO,
  type CustomerTaxProfileInput,
  type FiscalDocumentArchiveDTO,
  type FiscalEmitterConfig,
  type InvoiceArtifactDTO,
  type TaxCalculationDTO,
  type TaxDestinationAddress,
  type TaxableLineInput,
} from './contracts/index.js';
import {
  InvoiceEmitterService,
  type CancelElectronicInvoiceInput,
  type EmitElectronicInvoiceOptions,
} from './invoicing/invoice-emitter.service.js';
import type {
  PacProviderAdapterPort,
  TaxAuditPort,
  TaxBillingNotificationPort,
  TaxBillingRepositoryPort,
} from './ports/tax-billing-ports.js';
import type { JurisdictionTaxPolicy } from './tax/jurisdiction-rules.js';
import {
  calculateOrderTaxesSync,
  type CalculateOrderTaxesOptions,
} from './tax/tax-calculator.service.js';

export * from './contracts/index.js';
export * from './ports/tax-billing-ports.js';
export * from './tax/jurisdiction-rules.js';
export * from './tax/tax-calculator.service.js';
export * from './cfdi/sat-catalogs.js';
export * from './cfdi/cfdi-xml-builder.js';
export * from './adapters/mock-sandbox-pac.adapter.js';
export * from './adapters/http-pac.adapter.js';
export * from './adapters/in-memory-tax-billing-stores.js';
export * from './adapters/postgres-tax-billing-stores.js';
export * from './invoicing/invoice-emitter.service.js';

export interface TaxBillingModuleOptions {
  db?: DbQueryExecutor | undefined;
  repository?: TaxBillingRepositoryPort | undefined;
  pacAdapter?: PacProviderAdapterPort | undefined;
  httpPacConfig?: (HttpPacAdapterOptions & { encryptedApiKey?: EncryptedBlob }) | undefined;
  auditPort?: TaxAuditPort | undefined;
  notificationPort?: TaxBillingNotificationPort | undefined;
  emitterConfig?: Partial<FiscalEmitterConfig> | undefined;
  jurisdictionPolicy?: JurisdictionTaxPolicy | undefined;
  now?: (() => Date) | undefined;
}

export interface TaxBillingModule {
  readonly mode: 'postgres' | 'in-memory';
  readonly repository: TaxBillingRepositoryPort;
  readonly pacAdapter: PacProviderAdapterPort;
  readonly auditPort: TaxAuditPort;
  readonly emitterService: InvoiceEmitterService;
  calculateOrderTaxes(
    lines: TaxableLineInput[],
    destinationAddress: AddressDTO | TaxDestinationAddress,
    options?: CalculateOrderTaxesOptions,
  ): Promise<TaxCalculationDTO>;
  emitElectronicInvoice(
    orderId: string,
    options?: EmitElectronicInvoiceOptions,
  ): Promise<InvoiceArtifactDTO>;
  cancelElectronicInvoice(input: CancelElectronicInvoiceInput): Promise<InvoiceArtifactDTO>;
  upsertCustomerTaxProfile(
    input: CustomerTaxProfileInput,
    correlationId?: string,
  ): Promise<CustomerTaxProfileDTO>;
  getInvoiceWithArchives(invoiceId: string): Promise<{
    invoice: InvoiceArtifactDTO;
    archives: FiscalDocumentArchiveDTO[];
  } | null>;
}

/**
 * Ensambla el Módulo 9 (`@repo/tax-billing`) con soporte automático para PostgreSQL
 * en producción o adaptadores InMemory en sandbox/tests, calculadora fiscal multi-jurisdicción
 * y timbrado CFDI 4.0 con retención documental inmutable.
 */
export function createTaxBillingModule(
  options: TaxBillingModuleOptions = {},
): TaxBillingModule {
  const repository: TaxBillingRepositoryPort =
    options.repository ??
    (options.db
      ? new PostgresTaxBillingRepository(options.db)
      : new InMemoryTaxBillingRepository());

  const pacAdapter: PacProviderAdapterPort =
    options.pacAdapter ??
    (options.httpPacConfig
      ? new HttpPacProviderAdapter(options.httpPacConfig)
      : new MockSandboxPacAdapter(options.emitterConfig?.satCertNumber));

  const auditPort: TaxAuditPort =
    options.auditPort ??
    (options.db
      ? new PostgresTaxAuditPort(options.db)
      : new InMemoryTaxAuditPort());

  const emitterService = new InvoiceEmitterService({
    repository,
    pacAdapter,
    auditPort,
    notificationPort: options.notificationPort,
    emitterConfig: options.emitterConfig,
    jurisdictionPolicy: options.jurisdictionPolicy,
    now: options.now,
  });

  return {
    mode: options.db ? 'postgres' : 'in-memory',
    repository,
    pacAdapter,
    auditPort,
    emitterService,
    async calculateOrderTaxes(lines, destinationAddress, calcOptions) {
      return calculateOrderTaxesSync(lines, destinationAddress, {
        jurisdictionPolicy: options.jurisdictionPolicy,
        now: options.now,
        ...calcOptions,
      });
    },
    emitElectronicInvoice(orderId, emitOptions) {
      return emitterService.emitElectronicInvoice(orderId, emitOptions);
    },
    cancelElectronicInvoice(cancelInput) {
      return emitterService.cancelElectronicInvoice(cancelInput);
    },
    upsertCustomerTaxProfile(profileInput, correlationId) {
      return emitterService.upsertCustomerTaxProfile(profileInput, correlationId);
    },
    async getInvoiceWithArchives(invoiceId) {
      const invoice = await repository.getInvoiceById(invoiceId);
      if (!invoice) return null;
      const archives = await repository.listArchivesForInvoice(invoiceId);
      return { invoice, archives };
    },
  };
}

let defaultTaxBillingModule: TaxBillingModule | null = null;

export function configureDefaultTaxBillingModule(module: TaxBillingModule): void {
  defaultTaxBillingModule = module;
}

export function getDefaultTaxBillingModule(): TaxBillingModule {
  if (!defaultTaxBillingModule) {
    throw new TaxBillingDomainError(
      'FISCAL_CONFIG_ERROR',
      'Módulo @repo/tax-billing no inicializado. Llama configureDefaultTaxBillingModule() o pasa un TaxBillingModule explícito.',
      500,
    );
  }
  return defaultTaxBillingModule;
}

/**
 * Firma contractual #1 del Paper Maestro (Módulo 9):
 * `calculateOrderTaxes(lines: TaxableLineInput[], destinationAddress: AddressDTO): Promise<TaxCalculationDTO>`
 * Retorna desglose exacto de impuesto en centavos por ítem y por servicio (`LABOR` vs `HARDWARE`).
 * Funciona de forma determinista incluso sin base de datos configurada.
 */
export async function calculateOrderTaxes(
  lines: TaxableLineInput[],
  destinationAddress: AddressDTO | TaxDestinationAddress,
  options?: CalculateOrderTaxesOptions,
): Promise<TaxCalculationDTO> {
  return calculateOrderTaxesSync(lines, destinationAddress, options);
}

/**
 * Firma contractual #2 del Paper Maestro (Módulo 9):
 * `emitElectronicInvoice(orderId: string): Promise<InvoiceArtifactDTO>`
 * Solo ejecutable si la orden está `PAID` / `CAPTURED` y fuera de retención antifraude.
 */
export function emitElectronicInvoice(
  orderId: string,
  options?: EmitElectronicInvoiceOptions & { module?: TaxBillingModule | undefined },
): Promise<InvoiceArtifactDTO> {
  const target = options?.module ?? getDefaultTaxBillingModule();
  return target.emitElectronicInvoice(orderId, options);
}
