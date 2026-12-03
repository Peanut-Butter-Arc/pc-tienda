import type { DbQueryExecutor } from '@repo/db';
import { toDeterministicAuditUuid } from '@repo/security';
import {
  InvalidOtpError,
  InvalidRepairStateTransitionError,
  RepairDeviceTypeSchema,
  RepairDomainError,
  RepairQuoteLineTypeSchema,
  RepairQuoteStatusSchema,
  RepairStatusSchema,
  RmaClaimScopeSchema,
  RmaResolutionChannelSchema,
  RmaStatusSchema,
  WorkshopAssemblyStatusSchema,
  addMoney,
  applyBasisPoints,
  multiplyMoneyInt,
  toMoneyCents,
  type DispatchedSerialRecord,
  type QaStressTestResult,
  type RepairIntakeChecklistItem,
  type RepairIntakeMedia,
  type RepairQuoteDTO,
  type RepairQuoteLineDTO,
  type RepairStatus,
  type RepairTicketDTO,
  type RmaCaseDTO,
  type WorkshopAssemblyJobDTO,
} from '../contracts/index.js';
import type {
  AtomicCreateQuoteInput,
  AtomicVerifyOtpInput,
  OtpChallengeRecord,
  RepairTicketRepository,
  RmaRepository,
  SerialRegistryRepository,
  WorkshopAssemblyRepository,
} from '../ports/repair-ports.js';

interface RawRepairTicketRow {
  id: string;
  tracking_code: string;
  customer_id: string;
  assigned_technician_id: string | null;
  device_type: string;
  device_brand_model: string;
  reported_issue: string;
  intake_checklist: unknown;
  captured_serials: unknown;
  linked_fulfillment_order_id: string | null;
  approved_quote_id: string | null;
  approved_quote_version: number | null;
  payment_settled: boolean;
  delivery_signature_hash: string | null;
  qa_result: unknown;
  status: string;
  created_at: string | Date;
  updated_at: string | Date;
}

interface RawIntakeMediaRow {
  id: string;
  repair_ticket_id: string;
  label: string;
  storage_path: string;
  sha256_hash: string;
  created_at: string | Date;
}

interface RawRepairQuoteRow {
  id: string;
  repair_ticket_id: string;
  version: number;
  status: string;
  parts_subtotal_cents: string | number;
  parts_local_subtotal_cents: string | number;
  parts_dropship_subtotal_cents: string | number;
  labor_subtotal_cents: string | number;
  tax_total_cents: string | number;
  total_cents: string | number;
  currency: string;
  approved_at: string | Date | null;
  created_by: string;
  created_at: string | Date;
}

interface RawRepairQuoteLineRow {
  id: string;
  repair_quote_id: string;
  line_type: string;
  master_product_id: string | null;
  supplier_sku: string | null;
  description: string;
  qty: number;
  unit_cents: string | number;
  tax_bps: number;
  warranty_days: number;
}

interface RawOtpChallengeRow {
  repair_quote_id: string;
  approval_otp_hash: string;
  expires_at: string | Date;
  consumed_at: string | Date | null;
}

interface RawSerialRow {
  id: string;
  fulfillment_item_id: string | null;
  repair_ticket_id: string | null;
  master_product_id: string | null;
  serial_number: string;
  source_type: string;
  supplier_id: string | null;
  supplier_order_id: string | null;
  supplier_sku: string | null;
  warranty_expires_at: string | Date | null;
  recorded_by: string | null;
  created_at: string | Date;
}

interface RawRmaRow {
  id: string;
  fulfillment_item_id: string | null;
  repair_ticket_id: string | null;
  customer_id: string;
  serial_number: string;
  claim_scope: string;
  resolution_channel: string;
  reason: string;
  status: string;
  supplier_rma_id: string | null;
  return_carrier: string | null;
  return_tracking_number: string | null;
  instructions: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface RawWorkshopAssemblyRow {
  id: string;
  fulfillment_order_id: string;
  order_id: string;
  assigned_technician_id: string | null;
  status: string;
  component_product_ids: unknown;
  estimated_peak_wattage: number;
  recommended_psu_wattage: number;
  qa_result: unknown;
  assembled_serials: unknown;
  created_at: string | Date;
  updated_at: string | Date;
}

function toIso(val: string | Date | null | undefined): string | null {
  if (val === null || val === undefined) return null;
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function parseJsonValue<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    return JSON.parse(val) as T;
  }
  return val as T;
}

function extractPgErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

function mapPgRepairError(err: unknown): never {
  const msg = extractPgErrorMessage(err);
  if (msg.includes('INVALID_OTP')) {
    throw new InvalidOtpError(msg);
  }
  if (msg.includes('QUOTE_LOCKED_AFTER_PAYMENT')) {
    throw new RepairDomainError('QUOTE_LOCKED_AFTER_PAYMENT', msg, 409);
  }
  if (msg.includes('QUOTE_NOT_PENDING')) {
    throw new RepairDomainError('QUOTE_NOT_PENDING', msg, 409);
  }
  if (msg.includes('REPAIR_TICKET_NOT_FOUND')) {
    throw new RepairDomainError('REPAIR_TICKET_NOT_FOUND', msg, 404);
  }
  if (msg.includes('REPAIR_QUOTE_NOT_FOUND')) {
    throw new RepairDomainError('REPAIR_QUOTE_NOT_FOUND', msg, 404);
  }
  if (msg.includes('INVALID_REPAIR_STATE_TRANSITION')) {
    throw new InvalidRepairStateTransitionError(msg);
  }
  if (msg.includes('EMPTY_REPAIR_QUOTE')) {
    throw new RepairDomainError('EMPTY_REPAIR_QUOTE', msg, 400);
  }
  throw err instanceof Error ? err : new Error(msg);
}

export class PostgresRepairTicketRepository implements RepairTicketRepository {
  constructor(private readonly db: DbQueryExecutor) {}

  public async createTicket(ticket: RepairTicketDTO): Promise<void> {
    const ticketUuid = toDeterministicAuditUuid(ticket.id);
    const customerUuid = toDeterministicAuditUuid(ticket.customerId);
    const techUuid = ticket.assignedTechnicianId
      ? toDeterministicAuditUuid(ticket.assignedTechnicianId)
      : null;

    await this.db.query(
      `INSERT INTO public.repair_tickets (
         id,
         tracking_code,
         customer_id,
         assigned_technician_id,
         device_type,
         device_brand_model,
         reported_issue,
         intake_checklist,
         captured_serials,
         linked_fulfillment_order_id,
         approved_quote_id,
         approved_quote_version,
         payment_settled,
         delivery_signature_hash,
         qa_result,
         status,
         created_at,
         updated_at
       ) VALUES (
         $1::uuid, $2::text, $3::uuid, $4::uuid, $5::text, $6::text, $7::text,
         $8::jsonb, $9::jsonb, $10::uuid, $11::uuid, $12::integer, $13::boolean,
         $14::text, $15::jsonb, $16::text, $17::timestamptz, $18::timestamptz
       )`,
      [
        ticketUuid,
        ticket.trackingCode,
        customerUuid,
        techUuid,
        ticket.deviceType,
        ticket.deviceModel,
        ticket.reportedIssue,
        JSON.stringify(ticket.checklist),
        JSON.stringify(ticket.capturedSerials),
        ticket.linkedFulfillmentOrderId ? toDeterministicAuditUuid(ticket.linkedFulfillmentOrderId) : null,
        ticket.approvedQuoteId ? toDeterministicAuditUuid(ticket.approvedQuoteId) : null,
        ticket.approvedQuoteVersion,
        ticket.paymentSettled,
        ticket.deliverySignatureHash,
        ticket.qaResult ? JSON.stringify(ticket.qaResult) : null,
        ticket.status,
        ticket.createdAt,
        ticket.updatedAt,
      ],
    );

    await this.upsertIntakeMedia(ticketUuid, customerUuid, ticket.intakeMedia);
  }

  public async getTicketById(ticketId: string): Promise<RepairTicketDTO | null> {
    const ticketUuid = toDeterministicAuditUuid(ticketId);
    const { rows } = await this.db.query<RawRepairTicketRow>(
      `SELECT * FROM public.repair_tickets WHERE id = $1::uuid`,
      [ticketUuid],
    );
    const row = rows[0];
    if (!row) return null;
    return this.hydrateTicket(row);
  }

  public async getTicketByTrackingCode(trackingCode: string): Promise<RepairTicketDTO | null> {
    const { rows } = await this.db.query<RawRepairTicketRow>(
      `SELECT * FROM public.repair_tickets WHERE upper(tracking_code) = upper($1::text) LIMIT 1`,
      [trackingCode.trim()],
    );
    const row = rows[0];
    if (!row) return null;
    return this.hydrateTicket(row);
  }

  public async listTickets(filter?: {
    customerId?: string;
    status?: RepairStatus;
  }): Promise<RepairTicketDTO[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter?.customerId) {
      params.push(toDeterministicAuditUuid(filter.customerId));
      conditions.push(`customer_id = $${params.length}::uuid`);
    }
    if (filter?.status) {
      params.push(filter.status);
      conditions.push(`status = $${params.length}::text`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await this.db.query<RawRepairTicketRow>(
      `SELECT * FROM public.repair_tickets ${where} ORDER BY created_at DESC LIMIT 100`,
      params,
    );

    return Promise.all(rows.map((r) => this.hydrateTicket(r)));
  }

  public async updateTicket(ticket: RepairTicketDTO): Promise<void> {
    const ticketUuid = toDeterministicAuditUuid(ticket.id);
    const techUuid = ticket.assignedTechnicianId
      ? toDeterministicAuditUuid(ticket.assignedTechnicianId)
      : null;

    await this.db.query(
      `UPDATE public.repair_tickets
       SET assigned_technician_id = $2::uuid,
           device_brand_model = $3::text,
           reported_issue = $4::text,
           intake_checklist = $5::jsonb,
           captured_serials = $6::jsonb,
           linked_fulfillment_order_id = $7::uuid,
           approved_quote_id = $8::uuid,
           approved_quote_version = $9::integer,
           payment_settled = $10::boolean,
           delivery_signature_hash = $11::text,
           qa_result = $12::jsonb,
           status = $13::text,
           updated_at = $14::timestamptz
       WHERE id = $1::uuid`,
      [
        ticketUuid,
        techUuid,
        ticket.deviceModel,
        ticket.reportedIssue,
        JSON.stringify(ticket.checklist),
        JSON.stringify(ticket.capturedSerials),
        ticket.linkedFulfillmentOrderId ? toDeterministicAuditUuid(ticket.linkedFulfillmentOrderId) : null,
        ticket.approvedQuoteId ? toDeterministicAuditUuid(ticket.approvedQuoteId) : null,
        ticket.approvedQuoteVersion,
        ticket.paymentSettled,
        ticket.deliverySignatureHash,
        ticket.qaResult ? JSON.stringify(ticket.qaResult) : null,
        ticket.status,
        ticket.updatedAt,
      ],
    );

    await this.upsertIntakeMedia(
      ticketUuid,
      techUuid ?? toDeterministicAuditUuid(ticket.customerId),
      ticket.intakeMedia,
    );
  }

  public async saveOtpChallenge(challenge: OtpChallengeRecord): Promise<void> {
    const quoteUuid = toDeterministicAuditUuid(challenge.quoteId);
    await this.db.query(
      `INSERT INTO public.repair_quote_otp_challenges (
         repair_quote_id, approval_otp_hash, expires_at, consumed_at
       ) VALUES ($1::uuid, $2::text, $3::timestamptz, $4::timestamptz)
       ON CONFLICT (repair_quote_id) DO UPDATE
       SET approval_otp_hash = EXCLUDED.approval_otp_hash,
           expires_at = EXCLUDED.expires_at,
           consumed_at = EXCLUDED.consumed_at`,
      [quoteUuid, challenge.otpHash, challenge.expiresAtIso, challenge.consumedAtIso],
    );
  }

  public async getActiveOtpChallenge(
    _ticketId: string,
    quoteId: string,
  ): Promise<OtpChallengeRecord | null> {
    const quoteUuid = toDeterministicAuditUuid(quoteId);
    const { rows } = await this.db.query<RawOtpChallengeRow>(
      `SELECT repair_quote_id, approval_otp_hash, expires_at, consumed_at
       FROM public.repair_quote_otp_challenges
       WHERE repair_quote_id = $1::uuid`,
      [quoteUuid],
    );
    const row = rows[0];
    if (!row) return null;

    return {
      id: row.repair_quote_id,
      ticketId: _ticketId,
      quoteId: row.repair_quote_id,
      otpHash: row.approval_otp_hash,
      expiresAtIso: toIso(row.expires_at) ?? new Date().toISOString(),
      consumedAtIso: toIso(row.consumed_at),
    };
  }

  public async markOtpConsumed(challengeId: string, consumedAtIso: string): Promise<void> {
    const quoteUuid = toDeterministicAuditUuid(challengeId);
    await this.db.query(
      `UPDATE public.repair_quote_otp_challenges
       SET consumed_at = $2::timestamptz
       WHERE repair_quote_id = $1::uuid`,
      [quoteUuid, consumedAtIso],
    );
  }

  public async createQuoteVersionedAtomic(input: AtomicCreateQuoteInput): Promise<RepairQuoteDTO> {
    const ticketUuid = toDeterministicAuditUuid(input.ticketId);
    const quoteUuid = toDeterministicAuditUuid(input.quote.id);
    const techUuid = toDeterministicAuditUuid(input.quote.createdByTechnicianId);
    const serializedLines = JSON.stringify(
      input.quote.lines.map((l) => ({
        id: toDeterministicAuditUuid(l.id),
        lineType: l.lineType,
        productId: l.productId ? toDeterministicAuditUuid(l.productId) : null,
        supplierSku: l.supplierSku ?? null,
        description: l.description,
        quantity: l.quantity,
        unitPriceCents: l.unitPriceCents,
        taxBps: l.taxBps ?? 1600,
        warrantyDays: l.warrantyDays,
      })),
    );

    try {
      let rpcResult: { quote_id: string; version: number } | undefined;
      if (this.db.rpc) {
        rpcResult = await this.db.rpc<{ quote_id: string; version: number }>(
          'create_repair_quote_versioned',
          {
            p_ticket_id: ticketUuid,
            p_quote_id: quoteUuid,
            p_technician_id: techUuid,
            p_currency: input.quote.currency,
            p_parts_local_subtotal_cents: input.quote.partsLocalSubtotalCents,
            p_parts_dropship_subtotal_cents: input.quote.partsDropshipSubtotalCents,
            p_labor_subtotal_cents: input.quote.laborSubtotalCents,
            p_tax_total_cents: input.quote.taxIncludedTotalCents,
            p_total_cents: input.quote.totalCents,
            p_lines: JSON.parse(serializedLines),
            p_otp_hash: input.otpChallenge.otpHash,
            p_otp_expires_at: input.otpChallenge.expiresAtIso,
          },
        );
      } else {
        const { rows } = await this.db.query<{ res: { quote_id: string; version: number } }>(
          `SELECT public.create_repair_quote_versioned(
             $1::uuid, $2::uuid, $3::uuid, $4::text,
             $5::bigint, $6::bigint, $7::bigint, $8::bigint, $9::bigint,
             $10::jsonb, $11::text, $12::timestamptz
           ) AS res`,
          [
            ticketUuid,
            quoteUuid,
            techUuid,
            input.quote.currency,
            input.quote.partsLocalSubtotalCents,
            input.quote.partsDropshipSubtotalCents,
            input.quote.laborSubtotalCents,
            input.quote.taxIncludedTotalCents,
            input.quote.totalCents,
            serializedLines,
            input.otpChallenge.otpHash,
            input.otpChallenge.expiresAtIso,
          ],
        );
        rpcResult = rows[0]?.res;
      }

      return {
        ...input.quote,
        id: rpcResult?.quote_id ?? quoteUuid,
        version: rpcResult?.version ?? input.quote.version,
      };
    } catch (err) {
      mapPgRepairError(err);
    }
  }

  public async verifyAndConsumeOtpAtomic(input: AtomicVerifyOtpInput): Promise<{
    ticket: RepairTicketDTO;
    quoteVersion: number;
    newTicketStatus: RepairStatus;
    linkedFulfillmentOrderId: string | null;
    approvedAtIso: string | null;
  }> {
    const ticketUuid = toDeterministicAuditUuid(input.ticketId);
    const quoteUuid = toDeterministicAuditUuid(input.quoteId);
    const linkedFoUuid = input.linkedFulfillmentOrderId
      ? toDeterministicAuditUuid(input.linkedFulfillmentOrderId)
      : null;

    try {
      let rpcResult:
        | {
            quote_version: number;
            new_ticket_status: string;
            linked_fulfillment_order_id: string | null;
            approved_at: string | null;
          }
        | undefined;

      if (this.db.rpc) {
        rpcResult = await this.db.rpc('verify_and_consume_repair_quote_otp', {
          p_ticket_id: ticketUuid,
          p_quote_id: quoteUuid,
          p_provided_otp_hash: input.providedOtpHash,
          p_decision: input.decision,
          p_requires_dropship: input.requiresDropship,
          p_linked_fulfillment_order_id: linkedFoUuid,
        });
      } else {
        const { rows } = await this.db.query<{
          res: {
            quote_version: number;
            new_ticket_status: string;
            linked_fulfillment_order_id: string | null;
            approved_at: string | null;
          };
        }>(
          `SELECT public.verify_and_consume_repair_quote_otp(
             $1::uuid, $2::uuid, $3::text, $4::text, $5::boolean, $6::uuid
           ) AS res`,
          [
            ticketUuid,
            quoteUuid,
            input.providedOtpHash,
            input.decision,
            input.requiresDropship,
            linkedFoUuid,
          ],
        );
        rpcResult = rows[0]?.res;
      }

      const updatedTicket = await this.getTicketById(ticketUuid);
      if (!updatedTicket) {
        throw new RepairDomainError('REPAIR_TICKET_NOT_FOUND', `Ticket no encontrado: ${ticketUuid}`, 404);
      }

      return {
        ticket: updatedTicket,
        quoteVersion: Number(rpcResult?.quote_version ?? 1),
        newTicketStatus: RepairStatusSchema.parse(rpcResult?.new_ticket_status ?? updatedTicket.status),
        linkedFulfillmentOrderId: rpcResult?.linked_fulfillment_order_id ?? null,
        approvedAtIso: rpcResult?.approved_at ? toIso(rpcResult.approved_at) : null,
      };
    } catch (err) {
      mapPgRepairError(err);
    }
  }

  private async upsertIntakeMedia(
    ticketUuid: string,
    capturedByUuid: string,
    media: RepairIntakeMedia[],
  ): Promise<void> {
    for (const item of media) {
      const mediaUuid = toDeterministicAuditUuid(item.id);
      await this.db.query(
        `INSERT INTO public.repair_intake_media (
           id, repair_ticket_id, label, storage_path, sha256_hash, captured_by, created_at
         ) VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::uuid, $7::timestamptz)
         ON CONFLICT (id) DO NOTHING`,
        [
          mediaUuid,
          ticketUuid,
          item.label,
          item.storagePath,
          item.sha256Hash,
          capturedByUuid,
          item.capturedAt,
        ],
      );
    }
  }

  private async hydrateTicket(row: RawRepairTicketRow): Promise<RepairTicketDTO> {
    const mediaRes = await this.db.query<RawIntakeMediaRow>(
      `SELECT id, repair_ticket_id, label, storage_path, sha256_hash, created_at
       FROM public.repair_intake_media
       WHERE repair_ticket_id = $1::uuid
       ORDER BY created_at ASC`,
      [row.id],
    );

    const quotesRes = await this.db.query<RawRepairQuoteRow>(
      `SELECT * FROM public.repair_quotes
       WHERE repair_ticket_id = $1::uuid
       ORDER BY version ASC`,
      [row.id],
    );

    const quoteIds = quotesRes.rows.map((q) => q.id);
    const linesByQuote = new Map<string, RepairQuoteLineDTO[]>();

    if (quoteIds.length > 0) {
      const linesRes = await this.db.query<RawRepairQuoteLineRow>(
        `SELECT * FROM public.repair_quote_lines
         WHERE repair_quote_id = ANY($1::uuid[])
         ORDER BY id ASC`,
        [quoteIds],
      );

      for (const l of linesRes.rows) {
        const unitPriceCents = toMoneyCents(Number(l.unit_cents));
        const subtotal = multiplyMoneyInt(unitPriceCents, l.qty);
        const taxIncludedCents = applyBasisPoints(subtotal, l.tax_bps, 'half-even');
        const lineTotalCents = addMoney(subtotal, taxIncludedCents);
        const dto: RepairQuoteLineDTO = {
          id: l.id,
          lineType: RepairQuoteLineTypeSchema.parse(l.line_type),
          description: l.description,
          productId: l.master_product_id,
          supplierSku: l.supplier_sku ?? null,
          quantity: l.qty,
          unitPriceCents,
          taxBps: l.tax_bps,
          taxIncludedCents,
          lineTotalCents,
          warrantyDays: l.warranty_days,
        };
        const arr = linesByQuote.get(l.repair_quote_id) ?? [];
        arr.push(dto);
        linesByQuote.set(l.repair_quote_id, arr);
      }
    }

    const quotes: RepairQuoteDTO[] = quotesRes.rows.map((q) => {
      const currency = 'MXN' as const;
      const laborSubtotal = toMoneyCents(Number(q.labor_subtotal_cents), currency);
      const partsLocal = toMoneyCents(Number(q.parts_local_subtotal_cents), currency);
      const partsDropship = toMoneyCents(Number(q.parts_dropship_subtotal_cents), currency);
      const partsExTax = toMoneyCents(Number(q.parts_subtotal_cents), currency);

      return {
        id: q.id,
        ticketId: q.repair_ticket_id,
        version: Number(q.version),
        status: RepairQuoteStatusSchema.parse(q.status),
        lines: linesByQuote.get(q.id) ?? [],
        partsSubtotalExTaxCents: partsExTax,
        partsLocalSubtotalCents: partsLocal,
        partsDropshipSubtotalCents: partsDropship,
        laborSubtotalExTaxCents: laborSubtotal,
        laborSubtotalCents: laborSubtotal,
        taxIncludedTotalCents: toMoneyCents(Number(q.tax_total_cents), currency),
        totalCents: toMoneyCents(Number(q.total_cents), currency),
        currency,
        createdByTechnicianId: q.created_by,
        approvedAt: toIso(q.approved_at),
        createdAt: toIso(q.created_at) ?? new Date().toISOString(),
      };
    });

    return {
      id: row.id,
      trackingCode: row.tracking_code,
      customerId: row.customer_id,
      deviceType: RepairDeviceTypeSchema.parse(row.device_type),
      deviceModel: row.device_brand_model,
      reportedIssue: row.reported_issue,
      capturedSerials: parseJsonValue<string[]>(row.captured_serials, []),
      intakeMedia: mediaRes.rows.map((m) => ({
        id: m.id,
        storagePath: m.storage_path,
        label: m.label,
        sha256Hash: m.sha256_hash,
        capturedAt: toIso(m.created_at) ?? new Date().toISOString(),
      })),
      checklist: parseJsonValue<RepairIntakeChecklistItem[]>(row.intake_checklist, []),
      status: RepairStatusSchema.parse(row.status),
      assignedTechnicianId: row.assigned_technician_id,
      linkedFulfillmentOrderId: row.linked_fulfillment_order_id,
      approvedQuoteId: row.approved_quote_id,
      approvedQuoteVersion: row.approved_quote_version,
      paymentSettled: Boolean(row.payment_settled),
      deliverySignatureHash: row.delivery_signature_hash,
      qaResult: parseJsonValue<QaStressTestResult | null>(row.qa_result, null),
      quotes,
      createdAt: toIso(row.created_at) ?? new Date().toISOString(),
      updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
    };
  }
}

export class PostgresSerialRegistryRepository implements SerialRegistryRepository {
  constructor(private readonly db: DbQueryExecutor) {}

  public async saveDispatchedSerials(records: DispatchedSerialRecord[]): Promise<void> {
    for (const rec of records) {
      try {
        await this.db.query(
          `INSERT INTO public.item_serial_numbers (
             id,
             fulfillment_item_id,
             repair_ticket_id,
             master_product_id,
             serial_number,
             source_type,
             supplier_id,
             supplier_order_id,
             supplier_sku,
             warranty_expires_at,
             recorded_by,
             created_at
           ) VALUES (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text,
             $7::uuid, $8::text, $9::text, $10::timestamptz, $11::uuid, $12::timestamptz
           )`,
          [
            toDeterministicAuditUuid(rec.id),
            rec.fulfillmentItemId ? toDeterministicAuditUuid(rec.fulfillmentItemId) : null,
            rec.repairTicketId ? toDeterministicAuditUuid(rec.repairTicketId) : null,
            rec.masterProductId ? toDeterministicAuditUuid(rec.masterProductId) : null,
            rec.serialNumber,
            rec.sourceType,
            rec.supplierId ? toDeterministicAuditUuid(rec.supplierId) : null,
            rec.supplierOrderId,
            rec.supplierSku,
            rec.warrantyExpiresAtIso,
            toDeterministicAuditUuid(rec.registeredByStaffId),
            rec.registeredAtIso,
          ],
        );
      } catch (err) {
        const msg = extractPgErrorMessage(err);
        if (msg.includes('duplicate key') || msg.includes('unique constraint')) {
          throw new RepairDomainError(
            'SERIAL_ALREADY_REGISTERED',
            `El número de serie ${rec.serialNumber} ya está registrado en item_serial_numbers`,
            409,
            { serial: rec.serialNumber },
          );
        }
        throw err;
      }
    }
  }

  public async findByFulfillmentItemId(
    fulfillmentItemId: string,
  ): Promise<DispatchedSerialRecord[]> {
    const itemUuid = toDeterministicAuditUuid(fulfillmentItemId);
    const { rows } = await this.db.query<RawSerialRow>(
      `SELECT * FROM public.item_serial_numbers WHERE fulfillment_item_id = $1::uuid ORDER BY created_at ASC`,
      [itemUuid],
    );
    return rows.map((r) => this.mapRow(r));
  }

  public async findByRepairTicketId(repairTicketId: string): Promise<DispatchedSerialRecord[]> {
    const ticketUuid = toDeterministicAuditUuid(repairTicketId);
    const { rows } = await this.db.query<RawSerialRow>(
      `SELECT * FROM public.item_serial_numbers WHERE repair_ticket_id = $1::uuid ORDER BY created_at ASC`,
      [ticketUuid],
    );
    return rows.map((r) => this.mapRow(r));
  }

  public async findBySerialNumber(serialNumber: string): Promise<DispatchedSerialRecord | null> {
    const { rows } = await this.db.query<RawSerialRow>(
      `SELECT * FROM public.item_serial_numbers WHERE serial_number = $1::text LIMIT 1`,
      [serialNumber.trim()],
    );
    return rows[0] ? this.mapRow(rows[0]) : null;
  }

  private mapRow(row: RawSerialRow): DispatchedSerialRecord {
    return {
      id: row.id,
      fulfillmentItemId: row.fulfillment_item_id,
      repairTicketId: row.repair_ticket_id,
      masterProductId: row.master_product_id,
      serialNumber: row.serial_number,
      sourceType: (row.source_type as DispatchedSerialRecord['sourceType']) ?? 'LOCAL',
      supplierId: row.supplier_id,
      supplierOrderId: row.supplier_order_id,
      supplierSku: row.supplier_sku,
      warrantyExpiresAtIso: toIso(row.warranty_expires_at),
      registeredByStaffId: row.recorded_by ?? 'staff',
      registeredAtIso: toIso(row.created_at) ?? new Date().toISOString(),
    };
  }
}

export class PostgresRmaRepository implements RmaRepository {
  constructor(private readonly db: DbQueryExecutor) {}

  public async createRmaCase(rma: RmaCaseDTO): Promise<void> {
    const rmaUuid = toDeterministicAuditUuid(rma.id);
    const foItemUuid = rma.fulfillmentItemId
      ? toDeterministicAuditUuid(rma.fulfillmentItemId)
      : null;
    const ticketUuid = rma.repairTicketId ? toDeterministicAuditUuid(rma.repairTicketId) : null;
    const customerId = await this.resolveCustomerId(foItemUuid, ticketUuid);

    await this.db.query(
      `INSERT INTO public.rma_cases (
         id,
         fulfillment_item_id,
         repair_ticket_id,
         customer_id,
         serial_number,
         claim_scope,
         resolution_channel,
         reason,
         status,
         supplier_rma_id,
         return_carrier,
         return_tracking_number,
         instructions,
         created_at,
         updated_at
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text,
         $7::text, $8::text, $9::text, $10::text, $11::text, $12::text,
         $13::text, $14::timestamptz, $15::timestamptz
       )`,
      [
        rmaUuid,
        foItemUuid,
        ticketUuid,
        customerId,
        rma.serialNumber,
        rma.claimScope,
        rma.resolutionChannel,
        rma.reason,
        rma.status,
        rma.supplierRmaRef,
        rma.returnCarrier,
        rma.returnTrackingNumber,
        rma.instructions,
        rma.createdAt,
        rma.updatedAt,
      ],
    );
  }

  public async getRmaById(rmaId: string): Promise<RmaCaseDTO | null> {
    const rmaUuid = toDeterministicAuditUuid(rmaId);
    const { rows } = await this.db.query<RawRmaRow>(
      `SELECT * FROM public.rma_cases WHERE id = $1::uuid`,
      [rmaUuid],
    );
    return rows[0] ? this.mapRow(rows[0]) : null;
  }

  public async listRmaCases(filter?: {
    customerId?: string;
    repairTicketId?: string;
    fulfillmentItemId?: string;
  }): Promise<RmaCaseDTO[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter?.customerId) {
      params.push(toDeterministicAuditUuid(filter.customerId));
      conditions.push(`customer_id = $${params.length}::uuid`);
    }
    if (filter?.repairTicketId) {
      params.push(toDeterministicAuditUuid(filter.repairTicketId));
      conditions.push(`repair_ticket_id = $${params.length}::uuid`);
    }
    if (filter?.fulfillmentItemId) {
      params.push(toDeterministicAuditUuid(filter.fulfillmentItemId));
      conditions.push(`fulfillment_item_id = $${params.length}::uuid`);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await this.db.query<RawRmaRow>(
      `SELECT * FROM public.rma_cases ${where} ORDER BY created_at DESC LIMIT 100`,
      params,
    );
    return rows.map((r) => this.mapRow(r));
  }

  public async updateRmaCase(rma: RmaCaseDTO): Promise<void> {
    const rmaUuid = toDeterministicAuditUuid(rma.id);
    await this.db.query(
      `UPDATE public.rma_cases
       SET status = $2::text,
           supplier_rma_id = $3::text,
           return_carrier = $4::text,
           return_tracking_number = $5::text,
           instructions = $6::text,
           updated_at = $7::timestamptz
       WHERE id = $1::uuid`,
      [
        rmaUuid,
        rma.status,
        rma.supplierRmaRef,
        rma.returnCarrier,
        rma.returnTrackingNumber,
        rma.instructions,
        rma.updatedAt,
      ],
    );
  }

  private async resolveCustomerId(
    foItemUuid: string | null,
    ticketUuid: string | null,
  ): Promise<string> {
    if (ticketUuid) {
      const { rows } = await this.db.query<{ customer_id: string }>(
        `SELECT customer_id FROM public.repair_tickets WHERE id = $1::uuid`,
        [ticketUuid],
      );
      if (rows[0]?.customer_id) return rows[0].customer_id;
    }
    if (foItemUuid) {
      const { rows } = await this.db.query<{ customer_id: string }>(
        `SELECT o.customer_id
         FROM public.fulfillment_items fi
         JOIN public.fulfillment_orders fo ON fo.id = fi.fulfillment_order_id
         JOIN public.orders o ON o.id = fo.order_id
         WHERE fi.id = $1::uuid`,
        [foItemUuid],
      );
      if (rows[0]?.customer_id) return rows[0].customer_id;
    }
    return toDeterministicAuditUuid('system:rma-customer');
  }

  private mapRow(row: RawRmaRow): RmaCaseDTO {
    return {
      id: row.id,
      fulfillmentItemId: row.fulfillment_item_id,
      repairTicketId: row.repair_ticket_id,
      serialNumber: row.serial_number,
      claimScope: RmaClaimScopeSchema.parse(row.claim_scope),
      resolutionChannel: RmaResolutionChannelSchema.parse(row.resolution_channel),
      reason: row.reason,
      status: RmaStatusSchema.parse(row.status),
      supplierRmaRef: row.supplier_rma_id,
      returnCarrier: row.return_carrier,
      returnTrackingNumber: row.return_tracking_number,
      instructions: row.instructions ?? '',
      createdAt: toIso(row.created_at) ?? new Date().toISOString(),
      updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
    };
  }
}

export class PostgresWorkshopAssemblyRepository implements WorkshopAssemblyRepository {
  constructor(private readonly db: DbQueryExecutor) {}

  public async createJob(job: WorkshopAssemblyJobDTO): Promise<void> {
    await this.db.query(
      `INSERT INTO public.workshop_assembly_jobs (
         id,
         fulfillment_order_id,
         order_id,
         assigned_technician_id,
         status,
         component_product_ids,
         estimated_peak_wattage,
         recommended_psu_wattage,
         qa_result,
         assembled_serials,
         created_at,
         updated_at
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text,
         $6::jsonb, $7::integer, $8::integer, $9::jsonb, $10::jsonb,
         $11::timestamptz, $12::timestamptz
       )`,
      [
        toDeterministicAuditUuid(job.id),
        toDeterministicAuditUuid(job.fulfillmentOrderId),
        toDeterministicAuditUuid(job.orderId),
        job.assignedTechnicianId ? toDeterministicAuditUuid(job.assignedTechnicianId) : null,
        job.status,
        JSON.stringify(job.componentProductIds),
        job.estimatedPeakWattage,
        job.recommendedPsuWattage,
        job.qaResult ? JSON.stringify(job.qaResult) : null,
        JSON.stringify(job.assembledSerials),
        job.createdAt,
        job.updatedAt,
      ],
    );
  }

  public async getJobById(jobId: string): Promise<WorkshopAssemblyJobDTO | null> {
    const { rows } = await this.db.query<RawWorkshopAssemblyRow>(
      `SELECT * FROM public.workshop_assembly_jobs WHERE id = $1::uuid`,
      [toDeterministicAuditUuid(jobId)],
    );
    return rows[0] ? this.mapRow(rows[0]) : null;
  }

  public async getJobByFulfillmentOrderId(
    fulfillmentOrderId: string,
  ): Promise<WorkshopAssemblyJobDTO | null> {
    const { rows } = await this.db.query<RawWorkshopAssemblyRow>(
      `SELECT * FROM public.workshop_assembly_jobs WHERE fulfillment_order_id = $1::uuid`,
      [toDeterministicAuditUuid(fulfillmentOrderId)],
    );
    return rows[0] ? this.mapRow(rows[0]) : null;
  }

  public async updateJob(job: WorkshopAssemblyJobDTO): Promise<void> {
    await this.db.query(
      `UPDATE public.workshop_assembly_jobs
       SET assigned_technician_id = $2::uuid,
           status = $3::text,
           qa_result = $4::jsonb,
           assembled_serials = $5::jsonb,
           updated_at = $6::timestamptz
       WHERE id = $1::uuid`,
      [
        toDeterministicAuditUuid(job.id),
        job.assignedTechnicianId ? toDeterministicAuditUuid(job.assignedTechnicianId) : null,
        job.status,
        job.qaResult ? JSON.stringify(job.qaResult) : null,
        JSON.stringify(job.assembledSerials),
        job.updatedAt,
      ],
    );
  }

  public async markFulfillmentReadyForPickup(fulfillmentOrderId: string): Promise<void> {
    await this.db.query(
      `UPDATE public.fulfillment_orders
       SET status = 'READY_FOR_PICKUP_OR_COURIER',
           updated_at = pg_catalog.now()
       WHERE id = $1::uuid
         AND status = 'WAITING_BUILD_BENCH'`,
      [toDeterministicAuditUuid(fulfillmentOrderId)],
    );
  }

  private mapRow(row: RawWorkshopAssemblyRow): WorkshopAssemblyJobDTO {
    return {
      id: row.id,
      fulfillmentOrderId: row.fulfillment_order_id,
      orderId: row.order_id,
      assignedTechnicianId: row.assigned_technician_id,
      status: WorkshopAssemblyStatusSchema.parse(row.status),
      componentProductIds: parseJsonValue<string[]>(row.component_product_ids, []),
      estimatedPeakWattage: Number(row.estimated_peak_wattage),
      recommendedPsuWattage: Number(row.recommended_psu_wattage),
      qaResult: parseJsonValue<QaStressTestResult | null>(row.qa_result, null),
      assembledSerials: parseJsonValue<string[]>(row.assembled_serials, []),
      createdAt: toIso(row.created_at) ?? new Date().toISOString(),
      updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
    };
  }
}
