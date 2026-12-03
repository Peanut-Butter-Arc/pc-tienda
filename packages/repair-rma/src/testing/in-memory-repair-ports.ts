import crypto from 'node:crypto';
import type {
  DispatchedSerialRecord,
  RepairQuoteLineDTO,
  RepairStatus,
  RepairTicketDTO,
  RmaCaseDTO,
  WorkshopAssemblyJobDTO,
} from '../contracts/index.js';
import type {
  DropshipProcurementPort,
  OtpChallengeRecord,
  OtpSecurityPort,
  RepairAuditPort,
  RepairOutboxPort,
  RepairRealtimePort,
  RepairTicketRepository,
  RmaRepository,
  SerialRegistryRepository,
  SupplierRmaPort,
  WorkshopAssemblyRepository,
} from '../ports/repair-ports.js';

export class InMemoryRepairTicketRepository implements RepairTicketRepository {
  public readonly tickets = new Map<string, RepairTicketDTO>();
  public readonly otpChallenges = new Map<string, OtpChallengeRecord>();

  public async createTicket(ticket: RepairTicketDTO): Promise<void> {
    this.tickets.set(ticket.id, structuredClone(ticket));
  }

  public async getTicketById(ticketId: string): Promise<RepairTicketDTO | null> {
    const found = this.tickets.get(ticketId);
    return found ? structuredClone(found) : null;
  }

  public async getTicketByTrackingCode(trackingCode: string): Promise<RepairTicketDTO | null> {
    const clean = trackingCode.trim().toUpperCase();
    for (const ticket of this.tickets.values()) {
      if (ticket.trackingCode.toUpperCase() === clean) {
        return structuredClone(ticket);
      }
    }
    return null;
  }

  public async listTickets(filter?: {
    customerId?: string;
    status?: RepairStatus;
  }): Promise<RepairTicketDTO[]> {
    const out: RepairTicketDTO[] = [];
    for (const ticket of this.tickets.values()) {
      if (filter?.customerId && ticket.customerId !== filter.customerId) continue;
      if (filter?.status && ticket.status !== filter.status) continue;
      out.push(structuredClone(ticket));
    }
    return out;
  }

  public async updateTicket(ticket: RepairTicketDTO): Promise<void> {
    this.tickets.set(ticket.id, structuredClone(ticket));
  }

  public async saveOtpChallenge(challenge: OtpChallengeRecord): Promise<void> {
    this.otpChallenges.set(`${challenge.ticketId}:${challenge.quoteId}`, structuredClone(challenge));
  }

  public async getActiveOtpChallenge(
    ticketId: string,
    quoteId: string,
  ): Promise<OtpChallengeRecord | null> {
    const found = this.otpChallenges.get(`${ticketId}:${quoteId}`);
    return found ? structuredClone(found) : null;
  }

  public async markOtpConsumed(challengeId: string, consumedAtIso: string): Promise<void> {
    for (const challenge of this.otpChallenges.values()) {
      if (challenge.id === challengeId) {
        challenge.consumedAtIso = consumedAtIso;
      }
    }
  }
}

export class InMemorySerialRegistryRepository implements SerialRegistryRepository {
  public readonly serials: DispatchedSerialRecord[] = [];

  public async saveDispatchedSerials(records: DispatchedSerialRecord[]): Promise<void> {
    this.serials.push(...records.map((r) => structuredClone(r)));
  }

  public async findByFulfillmentItemId(fulfillmentItemId: string): Promise<DispatchedSerialRecord[]> {
    return this.serials
      .filter((s) => s.fulfillmentItemId === fulfillmentItemId)
      .map((s) => structuredClone(s));
  }

  public async findByRepairTicketId(repairTicketId: string): Promise<DispatchedSerialRecord[]> {
    return this.serials
      .filter((s) => s.repairTicketId === repairTicketId)
      .map((s) => structuredClone(s));
  }

  public async findBySerialNumber(serialNumber: string): Promise<DispatchedSerialRecord | null> {
    const found = this.serials.find((s) => s.serialNumber === serialNumber);
    return found ? structuredClone(found) : null;
  }
}

export class InMemoryRmaRepository implements RmaRepository {
  public readonly cases = new Map<string, RmaCaseDTO>();

  public async createRmaCase(rma: RmaCaseDTO): Promise<void> {
    this.cases.set(rma.id, structuredClone(rma));
  }

  public async getRmaById(rmaId: string): Promise<RmaCaseDTO | null> {
    const found = this.cases.get(rmaId);
    return found ? structuredClone(found) : null;
  }

  public async listRmaCases(filter?: {
    customerId?: string;
    repairTicketId?: string;
    fulfillmentItemId?: string;
  }): Promise<RmaCaseDTO[]> {
    const out: RmaCaseDTO[] = [];
    for (const rma of this.cases.values()) {
      if (filter?.repairTicketId && rma.repairTicketId !== filter.repairTicketId) continue;
      if (filter?.fulfillmentItemId && rma.fulfillmentItemId !== filter.fulfillmentItemId) continue;
      out.push(structuredClone(rma));
    }
    return out;
  }

  public async updateRmaCase(rma: RmaCaseDTO): Promise<void> {
    this.cases.set(rma.id, structuredClone(rma));
  }
}

export class InMemoryWorkshopAssemblyRepository implements WorkshopAssemblyRepository {
  public readonly jobs = new Map<string, WorkshopAssemblyJobDTO>();
  public readonly readyFulfillmentIds = new Set<string>();

  public async createJob(job: WorkshopAssemblyJobDTO): Promise<void> {
    this.jobs.set(job.id, structuredClone(job));
  }

  public async getJobById(jobId: string): Promise<WorkshopAssemblyJobDTO | null> {
    const found = this.jobs.get(jobId);
    return found ? structuredClone(found) : null;
  }

  public async getJobByFulfillmentOrderId(
    fulfillmentOrderId: string,
  ): Promise<WorkshopAssemblyJobDTO | null> {
    for (const job of this.jobs.values()) {
      if (job.fulfillmentOrderId === fulfillmentOrderId) {
        return structuredClone(job);
      }
    }
    return null;
  }

  public async updateJob(job: WorkshopAssemblyJobDTO): Promise<void> {
    this.jobs.set(job.id, structuredClone(job));
  }

  public async markFulfillmentReadyForPickup(fulfillmentOrderId: string): Promise<void> {
    this.readyFulfillmentIds.add(fulfillmentOrderId);
  }
}

export class CryptoOtpSecurityAdapter implements OtpSecurityPort {
  constructor(private readonly secretSalt = 'pc-tienda-repair-otp-salt') {}

  public generateNumericOtpAndHash(subjectId = 'repair-quote'): {
    rawOtp: string;
    otpHash: string;
  } {
    const num = crypto.randomInt(0, 1_000_000);
    const rawOtp = String(num).padStart(6, '0');
    const otpHash = this.computeOtpHash(rawOtp, subjectId);
    return { rawOtp, otpHash };
  }

  public computeOtpHash(rawOtp: string, subjectId = 'repair-quote'): string {
    return crypto
      .createHmac('sha256', this.secretSalt)
      .update(`otp:${subjectId}:${rawOtp.trim()}`)
      .digest('hex');
  }

  public verifyOtpConstantTime(
    rawOtp: string,
    storedHash: string,
    subjectId = 'repair-quote',
  ): boolean {
    const candidateHex = this.computeOtpHash(rawOtp, subjectId);
    const a = Buffer.from(candidateHex, 'hex');
    const b = Buffer.from(storedHash, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
}

export class InMemoryDropshipProcurementPort implements DropshipProcurementPort {
  public readonly createdOrders: Array<{
    fulfillmentOrderId: string;
    repairTicketId: string;
    quoteId: string;
    destination: 'TIENDA_LOCAL';
    lines: RepairQuoteLineDTO[];
    correlationId: string;
  }> = [];

  public async createLinkedDropshipOrder(input: {
    repairTicketId: string;
    quoteId: string;
    destination: 'TIENDA_LOCAL';
    lines: RepairQuoteLineDTO[];
    correlationId: string;
  }): Promise<{ fulfillmentOrderId: string }> {
    const fulfillmentOrderId = `fo_rep_${this.createdOrders.length + 1}`;
    this.createdOrders.push({
      fulfillmentOrderId,
      ...input,
    });
    return { fulfillmentOrderId };
  }
}

export class InMemorySupplierRmaPort implements SupplierRmaPort {
  public readonly calls: Array<Parameters<SupplierRmaPort['requestSupplierRma']>[0]> = [];

  public async requestSupplierRma(
    input: Parameters<SupplierRmaPort['requestSupplierRma']>[0],
  ) {
    this.calls.push(input);
    return {
      accepted: true,
      supplierRmaId: `SUP-RMA-${input.supplierOrderId}-${input.serialNumber}`,
      returnCarrier: 'estafeta',
      returnTrackingNumber: `RET-${input.serialNumber}`,
      instructions: `RMA autorizado por proveedor ${input.supplierId}`,
    };
  }
}

export class InMemoryRepairRealtimePort implements RepairRealtimePort {
  public readonly events: Array<{
    ticketId: string;
    trackingCode: string;
    status: RepairStatus;
    linkedFulfillmentOrderId: string | null;
    hasPendingQuote?: boolean | undefined;
  }> = [];

  public async emitTicketStatusChanged(input: {
    ticketId: string;
    trackingCode: string;
    status: RepairStatus;
    linkedFulfillmentOrderId: string | null;
    hasPendingQuote?: boolean | undefined;
  }): Promise<void> {
    this.events.push(input);
  }
}

export class InMemoryRepairOutboxPort implements RepairOutboxPort {
  public readonly events: Array<{
    ticketId: string;
    quoteId: string;
    fulfillmentOrderId: string;
    correlationId: string;
  }> = [];

  public async publishRepairPartRequested(input: {
    ticketId: string;
    quoteId: string;
    fulfillmentOrderId: string;
    correlationId: string;
  }): Promise<void> {
    this.events.push(input);
  }
}

export class InMemoryRepairAuditPort implements RepairAuditPort {
  public readonly entries: Array<Parameters<RepairAuditPort['writeAuditLog']>[0]> = [];

  public async writeAuditLog(entry: Parameters<RepairAuditPort['writeAuditLog']>[0]): Promise<void> {
    this.entries.push(entry);
  }
}
