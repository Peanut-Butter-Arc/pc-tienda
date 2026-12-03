import type {
  DispatchedSerialRecord,
  RepairQuoteDTO,
  RepairQuoteLineDTO,
  RepairStatus,
  RepairTicketDTO,
  RmaCaseDTO,
  WorkshopAssemblyJobDTO,
} from '../contracts/index.js';

export interface OtpChallengeRecord {
  id: string;
  ticketId: string;
  quoteId: string;
  otpHash: string;
  expiresAtIso: string;
  consumedAtIso: string | null;
}

export interface AtomicCreateQuoteInput {
  ticketId: string;
  quote: RepairQuoteDTO;
  otpChallenge: OtpChallengeRecord;
}

export interface AtomicVerifyOtpInput {
  ticketId: string;
  quoteId: string;
  providedOtpHash: string;
  decision: 'APPROVE' | 'REJECT';
  requiresDropship: boolean;
  linkedFulfillmentOrderId: string | null;
}

export interface RepairTicketRepository {
  createTicket(ticket: RepairTicketDTO): Promise<void>;
  getTicketById(ticketId: string): Promise<RepairTicketDTO | null>;
  getTicketByTrackingCode?(trackingCode: string): Promise<RepairTicketDTO | null>;
  listTickets?(filter?: { customerId?: string; status?: RepairStatus }): Promise<RepairTicketDTO[]>;
  updateTicket(ticket: RepairTicketDTO): Promise<void>;
  saveOtpChallenge(challenge: OtpChallengeRecord): Promise<void>;
  getActiveOtpChallenge(ticketId: string, quoteId: string): Promise<OtpChallengeRecord | null>;
  markOtpConsumed(challengeId: string, consumedAtIso: string): Promise<void>;
  /**
   * Hooks atómicos opcionales respaldados por PL/pgSQL RPCs en Postgres (0010_repair_rma_module7.sql).
   */
  createQuoteVersionedAtomic?(input: AtomicCreateQuoteInput): Promise<RepairQuoteDTO>;
  verifyAndConsumeOtpAtomic?(input: AtomicVerifyOtpInput): Promise<{
    ticket: RepairTicketDTO;
    quoteVersion: number;
    newTicketStatus: RepairStatus;
    linkedFulfillmentOrderId: string | null;
    approvedAtIso: string | null;
  }>;
}

export interface SerialRegistryRepository {
  saveDispatchedSerials(records: DispatchedSerialRecord[]): Promise<void>;
  findByFulfillmentItemId(fulfillmentItemId: string): Promise<DispatchedSerialRecord[]>;
  findByRepairTicketId(repairTicketId: string): Promise<DispatchedSerialRecord[]>;
  findBySerialNumber(serialNumber: string): Promise<DispatchedSerialRecord | null>;
}

export interface RmaRepository {
  createRmaCase(rma: RmaCaseDTO): Promise<void>;
  getRmaById(rmaId: string): Promise<RmaCaseDTO | null>;
  listRmaCases?(filter?: {
    customerId?: string;
    repairTicketId?: string;
    fulfillmentItemId?: string;
  }): Promise<RmaCaseDTO[]>;
  updateRmaCase(rma: RmaCaseDTO): Promise<void>;
}

export interface WorkshopAssemblyRepository {
  createJob(job: WorkshopAssemblyJobDTO): Promise<void>;
  getJobById(jobId: string): Promise<WorkshopAssemblyJobDTO | null>;
  getJobByFulfillmentOrderId(fulfillmentOrderId: string): Promise<WorkshopAssemblyJobDTO | null>;
  updateJob(job: WorkshopAssemblyJobDTO): Promise<void>;
  markFulfillmentReadyForPickup?(fulfillmentOrderId: string): Promise<void>;
}

/**
 * R-REP-05: Puerto hacia Equipo 2 (`packages/dropshipping`) para solicitar refacciones
 * con destino fijo `"TIENDA_LOCAL"` vinculadas al `repair_ticket_id`.
 */
export interface DropshipProcurementPort {
  createLinkedDropshipOrder(input: {
    repairTicketId: string;
    quoteId: string;
    destination: 'TIENDA_LOCAL';
    lines: RepairQuoteLineDTO[];
    correlationId: string;
  }): Promise<{ fulfillmentOrderId: string }>;
}

/**
 * Puerto hacia Equipo 2 (`packages/dropshipping`) para abrir RMA ante el mayorista original.
 */
export interface SupplierRmaPort {
  requestSupplierRma(input: {
    rmaId: string;
    supplierId: string;
    fulfillmentOrderId: string;
    supplierOrderId: string;
    supplierSku: string;
    serialNumber: string;
    reason: 'DOA' | 'DEFECTIVE' | 'WARRANTY' | 'WRONG_ITEM';
    notes: string;
    correlationId: string;
  }): Promise<{
    accepted: boolean;
    supplierRmaId: string;
    returnCarrier?: string | undefined;
    returnTrackingNumber?: string | undefined;
    instructions: string;
  }>;
}

export interface OtpSecurityPort {
  generateNumericOtpAndHash(subjectId?: string): { rawOtp: string; otpHash: string };
  verifyOtpConstantTime(rawOtp: string, storedHash: string, subjectId?: string): boolean;
  computeOtpHash?(rawOtp: string, subjectId?: string): string;
}

export interface RepairRealtimePort {
  emitTicketStatusChanged(input: {
    ticketId: string;
    trackingCode: string;
    status: RepairStatus;
    linkedFulfillmentOrderId: string | null;
    hasPendingQuote?: boolean | undefined;
  }): Promise<void>;
}

export interface RepairOutboxPort {
  publishRepairPartRequested(input: {
    ticketId: string;
    quoteId: string;
    fulfillmentOrderId: string;
    correlationId: string;
  }): Promise<void>;
}

export interface RepairAuditPort {
  writeAuditLog(entry: {
    actorId: string;
    actorRole?: string | undefined;
    action: string;
    entityType:
      | 'REPAIR_TICKET'
      | 'REPAIR_QUOTE'
      | 'ITEM_SERIAL'
      | 'RMA_CASE'
      | 'WORKSHOP_ASSEMBLY';
    entityId: string;
    before?: Record<string, unknown> | null | undefined;
    after?: Record<string, unknown> | null | undefined;
    correlationId: string;
  }): Promise<void>;
}
