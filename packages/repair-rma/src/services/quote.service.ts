import crypto from 'node:crypto';
import { sanitizeExternalSupplierHtml } from '@repo/security';
import {
  InvalidOtpError,
  QuoteApprovalRequiredError,
  RepairDomainError,
  RepairQuoteLineInputSchema,
  addMoney,
  applyBasisPoints,
  multiplyMoneyInt,
  toMoneyCents,
  type QuoteApprovalResult,
  type RepairQuoteDTO,
  type RepairQuoteLineDTO,
  type RepairQuoteLineInput,
} from '../contracts/index.js';
import { assertValidRepairTransition } from '../domain/repair-state-machine.js';
import type {
  DropshipProcurementPort,
  OtpSecurityPort,
  RepairAuditPort,
  RepairOutboxPort,
  RepairRealtimePort,
  RepairTicketRepository,
} from '../ports/repair-ports.js';

export interface RepairQuoteServiceDeps {
  ticketRepo: RepairTicketRepository;
  otpSecurity: OtpSecurityPort;
  dropshipProcurement: DropshipProcurementPort;
  realtime: RepairRealtimePort;
  audit: RepairAuditPort;
  outbox?: RepairOutboxPort | undefined;
  otpTtlMinutes?: number | undefined;
  now?: (() => Date) | undefined;
}

/**
 * R-REP-02, R-REP-04, R-REP-05 + Error Mortal #10:
 * Cotizaciones versionadas inmutables separando PART_LOCAL, PART_DROPSHIP y LABOR,
 * aprobación segura con OTP de un solo uso y vinculación automática a dropshipping + Outbox.
 */
export class RepairQuoteService {
  private readonly otpTtlMinutes: number;
  private readonly now: () => Date;

  constructor(private readonly deps: RepairQuoteServiceDeps) {
    this.otpTtlMinutes = deps.otpTtlMinutes ?? 1440; // 24h
    this.now = deps.now ?? (() => new Date());
  }

  public async createRepairQuote(
    ticketId: string,
    rawLines: RepairQuoteLineInput[],
    technicianId: string,
    correlationId = `quote_${ticketId}`,
  ): Promise<{
    quoteId: string;
    quoteVersion: number;
    approvalOtpToken: string;
    quote: RepairQuoteDTO;
  }> {
    if (rawLines.length === 0) {
      throw new RepairDomainError(
        'EMPTY_REPAIR_QUOTE',
        'La cotización requiere al menos una línea',
        400,
        { ticketId },
        correlationId,
      );
    }

    const ticket = await this.deps.ticketRepo.getTicketById(ticketId);
    if (!ticket) {
      throw new RepairDomainError(
        'REPAIR_TICKET_NOT_FOUND',
        `Ticket no encontrado: ${ticketId}`,
        404,
        { ticketId },
        correlationId,
      );
    }

    // Error Mortal #10: Prohibido cambiar cotización después de liquidado el pago
    if (ticket.paymentSettled) {
      throw new RepairDomainError(
        'QUOTE_LOCKED_AFTER_PAYMENT',
        'No se puede modificar ni crear nueva cotización después de pagada la reparación',
        409,
        { ticketId },
        correlationId,
      );
    }

    assertValidRepairTransition(ticket.status, 'QUOTED_AWAITING_APPROVAL', correlationId);

    const validatedLines = rawLines.map((line) => RepairQuoteLineInputSchema.parse(line));
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();

    let partsLocalSubtotalCents = toMoneyCents(0);
    let partsDropshipSubtotalCents = toMoneyCents(0);
    let laborSubtotalCents = toMoneyCents(0);
    let taxIncludedTotalCents = toMoneyCents(0);

    const dtoLines: RepairQuoteLineDTO[] = validatedLines.map((line) => {
      const effectiveTaxBps = line.taxBps ?? 1600;
      const subtotal = multiplyMoneyInt(line.unitPriceCents, line.quantity);
      const taxCents = applyBasisPoints(subtotal, effectiveTaxBps, 'half-even');
      const lineTotalCents = addMoney(subtotal, taxCents);

      if (line.lineType === 'PART_LOCAL') {
        partsLocalSubtotalCents = addMoney(partsLocalSubtotalCents, subtotal);
      } else if (line.lineType === 'PART_DROPSHIP') {
        partsDropshipSubtotalCents = addMoney(partsDropshipSubtotalCents, subtotal);
      } else {
        laborSubtotalCents = addMoney(laborSubtotalCents, subtotal);
      }
      taxIncludedTotalCents = addMoney(taxIncludedTotalCents, taxCents);

      return {
        ...line,
        taxBps: effectiveTaxBps,
        description: sanitizeExternalSupplierHtml(line.description),
        id: crypto.randomUUID(),
        taxIncludedCents: taxCents,
        lineTotalCents,
      };
    });

    const partsSubtotalExTaxCents = addMoney(partsLocalSubtotalCents, partsDropshipSubtotalCents);
    const totalCents = addMoney(
      partsSubtotalExTaxCents,
      addMoney(laborSubtotalCents, taxIncludedTotalCents),
    );

    const nextVersion = ticket.quotes.reduce((max, q) => Math.max(max, q.version), 0) + 1;
    const quoteId = crypto.randomUUID();
    const quote: RepairQuoteDTO = {
      id: quoteId,
      ticketId: ticket.id,
      version: nextVersion,
      status: 'PENDING_APPROVAL',
      lines: dtoLines,
      partsSubtotalExTaxCents,
      partsLocalSubtotalCents,
      partsDropshipSubtotalCents,
      laborSubtotalExTaxCents: laborSubtotalCents,
      laborSubtotalCents,
      taxIncludedTotalCents,
      totalCents,
      currency: 'MXN',
      createdByTechnicianId: technicianId,
      approvedAt: null,
      createdAt: nowIso,
    };

    const { rawOtp, otpHash } = this.deps.otpSecurity.generateNumericOtpAndHash(quote.id);
    const expiresAtIso = new Date(nowDate.getTime() + this.otpTtlMinutes * 60_000).toISOString();
    const prevStatus = ticket.status;

    const otpChallenge = {
      id: crypto.randomUUID(),
      ticketId: ticket.id,
      quoteId: quote.id,
      otpHash,
      expiresAtIso,
      consumedAtIso: null,
    };

    let savedQuote = quote;
    if (this.deps.ticketRepo.createQuoteVersionedAtomic) {
      savedQuote = await this.deps.ticketRepo.createQuoteVersionedAtomic({
        ticketId: ticket.id,
        quote,
        otpChallenge,
      });
    } else {
      for (const prev of ticket.quotes) {
        if (prev.status === 'PENDING_APPROVAL') {
          prev.status = 'SUPERSEDED';
        }
      }
      ticket.quotes.push(quote);
      ticket.status = 'QUOTED_AWAITING_APPROVAL';
      ticket.updatedAt = nowIso;
      await this.deps.ticketRepo.updateTicket(ticket);
      await this.deps.ticketRepo.saveOtpChallenge(otpChallenge);
    }

    await this.deps.audit.writeAuditLog({
      actorId: technicianId,
      actorRole: 'technician',
      action: 'REPAIR_QUOTE_CREATED',
      entityType: 'REPAIR_QUOTE',
      entityId: savedQuote.id,
      before: { status: prevStatus },
      after: {
        quoteVersion: savedQuote.version,
        totalCents: savedQuote.totalCents,
        partsLocalSubtotalCents,
        partsDropshipSubtotalCents,
        laborSubtotalCents,
      },
      correlationId,
    });

    await this.deps.realtime.emitTicketStatusChanged({
      ticketId: ticket.id,
      trackingCode: ticket.trackingCode,
      status: 'QUOTED_AWAITING_APPROVAL',
      linkedFulfillmentOrderId: ticket.linkedFulfillmentOrderId,
      hasPendingQuote: true,
    });

    return {
      quoteId: savedQuote.id,
      quoteVersion: savedQuote.version,
      approvalOtpToken: rawOtp,
      quote: savedQuote,
    };
  }

  /**
   * R-REP-02: Guard obligatorio que impide reparar o cambiar presupuesto sin aprobación explícita.
   */
  public async assertQuoteApproved(ticketId: string, quoteVersion?: number): Promise<RepairQuoteDTO> {
    const ticket = await this.deps.ticketRepo.getTicketById(ticketId);
    if (!ticket) {
      throw new RepairDomainError('REPAIR_TICKET_NOT_FOUND', `Ticket no encontrado: ${ticketId}`, 404);
    }

    const approved = ticket.quotes.find(
      (q) =>
        q.status === 'APPROVED' &&
        (quoteVersion === undefined || q.version === quoteVersion),
    );

    if (!approved) {
      throw new QuoteApprovalRequiredError(
        `R-REP-02: El ticket ${ticketId} no cuenta con cotización aprobada por el cliente`,
        { ticketId, expectedVersion: quoteVersion },
      );
    }
    return approved;
  }

  public async approveRepairQuoteByCustomer(
    ticketId: string,
    quoteId: string,
    otpCode: string,
    decision: 'APPROVE' | 'REJECT' = 'APPROVE',
    correlationId = `approve_${ticketId}`,
  ): Promise<QuoteApprovalResult> {
    const ticket = await this.deps.ticketRepo.getTicketById(ticketId);
    if (!ticket) {
      throw new RepairDomainError('REPAIR_TICKET_NOT_FOUND', `Ticket no encontrado: ${ticketId}`, 404);
    }

    if (ticket.paymentSettled) {
      throw new RepairDomainError(
        'QUOTE_LOCKED_AFTER_PAYMENT',
        'Error Mortal #10: No se puede aprobar ni cancelar una cotización tras pago liquidado',
        409,
        { ticketId, quoteId },
        correlationId,
      );
    }

    const quote = ticket.quotes.find((q) => q.id === quoteId);
    if (!quote) {
      throw new RepairDomainError('REPAIR_QUOTE_NOT_FOUND', `Cotización no encontrada: ${quoteId}`, 404);
    }
    if (quote.status !== 'PENDING_APPROVAL') {
      throw new RepairDomainError(
        'QUOTE_NOT_PENDING',
        `La cotización ${quoteId} está en estado ${quote.status}, no pendiente de aprobación`,
        409,
      );
    }

    const challenge = await this.deps.ticketRepo.getActiveOtpChallenge(ticket.id, quote.id);
    if (!challenge) {
      throw new InvalidOtpError(
        'No existe un reto OTP activo para esta cotización',
        { ticketId, quoteId },
        correlationId,
      );
    }

    if (challenge.consumedAtIso !== null) {
      throw new InvalidOtpError(
        'El código OTP ya fue utilizado (anti-replay)',
        { ticketId, quoteId },
        correlationId,
      );
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    if (nowDate.getTime() > Date.parse(challenge.expiresAtIso)) {
      throw new InvalidOtpError('El código OTP ha expirado', { ticketId, quoteId }, correlationId);
    }

    const otpValid = this.deps.otpSecurity.verifyOtpConstantTime(
      otpCode,
      challenge.otpHash,
      quote.id,
    );
    if (!otpValid) {
      throw new InvalidOtpError('Código OTP de aprobación inválido', { ticketId, quoteId }, correlationId);
    }

    const dropshipLines = quote.lines.filter((l) => l.lineType === 'PART_DROPSHIP');
    const requiresDropshipParts = decision === 'APPROVE' && dropshipLines.length > 0;
    const targetStatus =
      decision === 'REJECT'
        ? 'CANCELLED_RETURN_UNREPAIRED'
        : requiresDropshipParts
          ? 'WAITING_PARTS'
          : 'REPAIR_IN_PROGRESS';

    assertValidRepairTransition(ticket.status, targetStatus, correlationId);

    let linkedFulfillmentOrderId: string | null = ticket.linkedFulfillmentOrderId;
    if (requiresDropshipParts) {
      // R-REP-05: Solicitar fulfillment_order con destino "TIENDA_LOCAL" ligado al ticket
      const procurement = await this.deps.dropshipProcurement.createLinkedDropshipOrder({
        repairTicketId: ticket.id,
        quoteId: quote.id,
        destination: 'TIENDA_LOCAL',
        lines: dropshipLines,
        correlationId,
      });
      linkedFulfillmentOrderId = procurement.fulfillmentOrderId;
    }

    let approvedAtIso: string | null = decision === 'APPROVE' ? nowIso : null;

    if (this.deps.ticketRepo.verifyAndConsumeOtpAtomic) {
      const providedOtpHash = this.deps.otpSecurity.computeOtpHash
        ? this.deps.otpSecurity.computeOtpHash(otpCode, quote.id)
        : challenge.otpHash;
      const atomicRes = await this.deps.ticketRepo.verifyAndConsumeOtpAtomic({
        ticketId: ticket.id,
        quoteId: quote.id,
        providedOtpHash,
        decision,
        requiresDropship: requiresDropshipParts,
        linkedFulfillmentOrderId,
      });
      approvedAtIso = atomicRes.approvedAtIso;
      linkedFulfillmentOrderId = atomicRes.linkedFulfillmentOrderId;
    } else {
      await this.deps.ticketRepo.markOtpConsumed(challenge.id, nowIso);
      if (decision === 'REJECT') {
        quote.status = 'REJECTED';
        ticket.status = 'CANCELLED_RETURN_UNREPAIRED';
      } else {
        quote.status = 'APPROVED';
        quote.approvedAt = nowIso;
        ticket.approvedQuoteId = quote.id;
        ticket.approvedQuoteVersion = quote.version;
        ticket.linkedFulfillmentOrderId = linkedFulfillmentOrderId;
        ticket.status = targetStatus;
      }
      ticket.updatedAt = nowIso;
      await this.deps.ticketRepo.updateTicket(ticket);
    }

    if (requiresDropshipParts && linkedFulfillmentOrderId && this.deps.outbox) {
      await this.deps.outbox.publishRepairPartRequested({
        ticketId: ticket.id,
        quoteId: quote.id,
        fulfillmentOrderId: linkedFulfillmentOrderId,
        correlationId,
      });
    }

    await this.deps.audit.writeAuditLog({
      actorId: ticket.customerId,
      actorRole: 'customer',
      action:
        decision === 'REJECT'
          ? 'REPAIR_QUOTE_REJECTED_BY_CUSTOMER'
          : 'REPAIR_QUOTE_APPROVED_BY_CUSTOMER',
      entityType: 'REPAIR_QUOTE',
      entityId: quote.id,
      before: { status: 'PENDING_APPROVAL' },
      after: {
        status: decision === 'REJECT' ? 'REJECTED' : 'APPROVED',
        quoteVersion: quote.version,
        ticketStatus: targetStatus,
        linkedFulfillmentOrderId,
      },
      correlationId,
    });

    await this.deps.realtime.emitTicketStatusChanged({
      ticketId: ticket.id,
      trackingCode: ticket.trackingCode,
      status: targetStatus,
      linkedFulfillmentOrderId,
      hasPendingQuote: false,
    });

    return {
      ticketId: ticket.id,
      quoteId: quote.id,
      quoteVersion: quote.version,
      decision,
      newTicketStatus: targetStatus,
      linkedFulfillmentOrderId: decision === 'REJECT' ? null : linkedFulfillmentOrderId,
      requiresDropshipParts,
      approvedAtIso,
    };
  }
}
