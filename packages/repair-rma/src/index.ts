export * from './contracts/index.js';
export * from './domain/repair-state-machine.js';
export * from './domain/pc-build-assembly.js';
export * from './ports/repair-ports.js';
export * from './services/intake.service.js';
export * from './services/quote.service.js';
export * from './services/serials.service.js';
export * from './services/rma.service.js';
export * from './services/assembly.service.js';
export * from './adapters/security-otp-and-audit.js';
export * from './adapters/postgres-repair-stores.js';
export * from './adapters/queue-and-dropship-bridges.js';
export * from './testing/in-memory-repair-ports.js';

import type { DbQueryExecutor } from '@repo/db';
import type { OutboxPublisher } from '@repo/queue';
import type {
  QuoteApprovalResult,
  RepairIntakeInput,
  RepairQuoteDTO,
  RepairQuoteLineInput,
  RepairTicketDTO,
  RmaCaseDTO,
  RmaClaimInput,
} from './contracts/index.js';
import {
  PostgresRepairTicketRepository,
  PostgresRmaRepository,
  PostgresSerialRegistryRepository,
  PostgresWorkshopAssemblyRepository,
} from './adapters/postgres-repair-stores.js';
import {
  QueueOutboxRepairAdapter,
  RealtimeContractRepairAdapter,
} from './adapters/queue-and-dropship-bridges.js';
import {
  SecurityOtpAdapter,
  SecurityRepairAuditAdapter,
} from './adapters/security-otp-and-audit.js';
import type {
  DropshipProcurementPort,
  OtpSecurityPort,
  RepairAuditPort,
  RepairOutboxPort,
  RepairRealtimePort,
  RepairTicketRepository,
  RmaRepository,
  SerialRegistryRepository,
  SupplierRmaPort,
  WorkshopAssemblyRepository,
} from './ports/repair-ports.js';
import { WorkshopAssemblyService } from './services/assembly.service.js';
import { RepairIntakeService } from './services/intake.service.js';
import { RepairQuoteService } from './services/quote.service.js';
import { RmaService } from './services/rma.service.js';
import { SerialTrackingService, type SerialMetadataInput } from './services/serials.service.js';
import {
  InMemoryDropshipProcurementPort,
  InMemoryRepairTicketRepository,
  InMemoryRmaRepository,
  InMemorySerialRegistryRepository,
  InMemorySupplierRmaPort,
  InMemoryWorkshopAssemblyRepository,
} from './testing/in-memory-repair-ports.js';

export interface RepairRmaModuleDependencies {
  ticketRepo: RepairTicketRepository;
  serialRepo: SerialRegistryRepository;
  rmaRepo: RmaRepository;
  assemblyRepo?: WorkshopAssemblyRepository | undefined;
  otpSecurity: OtpSecurityPort;
  dropshipProcurement: DropshipProcurementPort;
  supplierRma: SupplierRmaPort;
  realtime: RepairRealtimePort;
  audit: RepairAuditPort;
  outbox?: RepairOutboxPort | undefined;
  otpTtlMinutes?: number | undefined;
  now?: (() => Date) | undefined;
}

export interface RepairRmaModule {
  intakeService: RepairIntakeService;
  quoteService: RepairQuoteService;
  serialService: SerialTrackingService;
  rmaService: RmaService;
  assemblyService: WorkshopAssemblyService;
  // Firmas exactas obligatorias de Módulo 7 (Sección 5 del Paper Maestro)
  checkInRepairDevice: (input: RepairIntakeInput) => Promise<RepairTicketDTO>;
  createRepairQuote: (
    ticketId: string,
    lines: RepairQuoteLineInput[],
    technicianId: string,
    correlationId?: string,
  ) => Promise<{
    quoteId: string;
    quoteVersion: number;
    approvalOtpToken: string;
    quote: RepairQuoteDTO;
  }>;
  approveRepairQuoteByCustomer: (
    ticketId: string,
    quoteId: string,
    otpCode: string,
    decision?: 'APPROVE' | 'REJECT',
    correlationId?: string,
  ) => Promise<QuoteApprovalResult>;
  assertQuoteApproved: (ticketId: string, quoteVersion?: number) => Promise<RepairQuoteDTO>;
  registerDispatchedSerials: (
    fulfillmentItemId: string,
    serialNumbers: string[],
    staffId: string,
    metadata?: SerialMetadataInput,
  ) => Promise<void>;
  openRmaClaim: (input: RmaClaimInput) => Promise<RmaCaseDTO>;
}

export function createRepairRmaModule(deps: RepairRmaModuleDependencies): RepairRmaModule {
  const quoteService = new RepairQuoteService({
    ticketRepo: deps.ticketRepo,
    otpSecurity: deps.otpSecurity,
    dropshipProcurement: deps.dropshipProcurement,
    realtime: deps.realtime,
    audit: deps.audit,
    outbox: deps.outbox,
    otpTtlMinutes: deps.otpTtlMinutes,
    now: deps.now,
  });

  const intakeService = new RepairIntakeService({
    ticketRepo: deps.ticketRepo,
    quoteService,
    realtime: deps.realtime,
    audit: deps.audit,
    now: deps.now,
  });

  const serialService = new SerialTrackingService({
    serialRepo: deps.serialRepo,
    audit: deps.audit,
    now: deps.now,
  });

  const rmaService = new RmaService({
    serialRepo: deps.serialRepo,
    ticketRepo: deps.ticketRepo,
    rmaRepo: deps.rmaRepo,
    supplierRma: deps.supplierRma,
    audit: deps.audit,
    now: deps.now,
  });

  const assemblyService = new WorkshopAssemblyService({
    assemblyRepo: deps.assemblyRepo ?? new InMemoryWorkshopAssemblyRepository(),
    serialService,
    audit: deps.audit,
    now: deps.now,
  });

  return {
    intakeService,
    quoteService,
    serialService,
    rmaService,
    assemblyService,
    checkInRepairDevice: (input) => intakeService.checkInRepairDevice(input),
    createRepairQuote: (ticketId, lines, technicianId, correlationId) =>
      quoteService.createRepairQuote(ticketId, lines, technicianId, correlationId),
    approveRepairQuoteByCustomer: (ticketId, quoteId, otpCode, decision, correlationId) =>
      quoteService.approveRepairQuoteByCustomer(ticketId, quoteId, otpCode, decision, correlationId),
    assertQuoteApproved: (ticketId, quoteVersion) =>
      quoteService.assertQuoteApproved(ticketId, quoteVersion),
    registerDispatchedSerials: async (fulfillmentItemId, serialNumbers, staffId, metadata) => {
      await serialService.registerDispatchedSerials(
        fulfillmentItemId,
        serialNumbers,
        staffId,
        metadata,
      );
    },
    openRmaClaim: (input) => rmaService.openRmaClaim(input),
  };
}

export interface IntegratedRepairRmaOptions {
  db?: DbQueryExecutor | undefined;
  outboxPublisher?: OutboxPublisher | undefined;
  dropshipProcurement?: DropshipProcurementPort | undefined;
  supplierRma?: SupplierRmaPort | undefined;
  realtime?: RepairRealtimePort | undefined;
  otpSecret?: string | undefined;
  sandboxMode?: boolean | undefined;
  otpTtlMinutes?: number | undefined;
  now?: (() => Date) | undefined;
}

/**
 * Factory integrada de Módulo 7: conecta Postgres (@repo/db), Seguridad/OTP/Audit (@repo/security),
 * Outbox (@repo/queue) y compatibilidad PC (@repo/domain), con fallback limpio a memoria en sandbox.
 */
export function createIntegratedRepairRmaModule(
  options: IntegratedRepairRmaOptions = {},
): RepairRmaModule {
  const ticketRepo: RepairTicketRepository = options.db
    ? new PostgresRepairTicketRepository(options.db)
    : new InMemoryRepairTicketRepository();
  const serialRepo: SerialRegistryRepository = options.db
    ? new PostgresSerialRegistryRepository(options.db)
    : new InMemorySerialRegistryRepository();
  const rmaRepo: RmaRepository = options.db
    ? new PostgresRmaRepository(options.db)
    : new InMemoryRmaRepository();
  const assemblyRepo: WorkshopAssemblyRepository = options.db
    ? new PostgresWorkshopAssemblyRepository(options.db)
    : new InMemoryWorkshopAssemblyRepository();

  return createRepairRmaModule({
    ticketRepo,
    serialRepo,
    rmaRepo,
    assemblyRepo,
    otpSecurity: new SecurityOtpAdapter({
      secret: options.otpSecret,
      sandboxMode: options.sandboxMode,
    }),
    dropshipProcurement: options.dropshipProcurement ?? new InMemoryDropshipProcurementPort(),
    supplierRma: options.supplierRma ?? new InMemorySupplierRmaPort(),
    realtime:
      options.realtime ??
      new RealtimeContractRepairAdapter({
        db: options.db,
        now: options.now,
      }),
    audit: new SecurityRepairAuditAdapter({
      dbExecutor: options.db,
      sandboxMode: options.sandboxMode,
    }),
    outbox: options.outboxPublisher
      ? new QueueOutboxRepairAdapter(options.outboxPublisher)
      : undefined,
    otpTtlMinutes: options.otpTtlMinutes,
    now: options.now,
  });
}
