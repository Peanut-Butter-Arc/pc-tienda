import crypto from 'node:crypto';
import { sanitizeExternalSupplierHtml } from '@repo/security';
import {
  CreateWebAppointmentInputSchema,
  IntakeValidationError,
  QaStressTestResultSchema,
  RepairDomainError,
  RepairIntakeInputSchema,
  type CreateWebAppointmentInput,
  type QaStressTestResult,
  type RepairIntakeInput,
  type RepairTicketDTO,
} from '../contracts/index.js';
import {
  assertRepairIntakeReady,
  assertValidRepairTransition,
} from '../domain/repair-state-machine.js';
import type {
  RepairAuditPort,
  RepairRealtimePort,
  RepairTicketRepository,
} from '../ports/repair-ports.js';
import type { RepairQuoteService } from './quote.service.js';

export interface RepairIntakeServiceDeps {
  ticketRepo: RepairTicketRepository;
  quoteService: RepairQuoteService;
  realtime: RepairRealtimePort;
  audit: RepairAuditPort;
  now?: (() => Date) | undefined;
}

/**
 * R-REP-01 + Sección 3.2C:
 * Controla citas web (INTAKE_DRAFT), recepción física con fotos obligatorias (>= 2),
 * diagnóstico, inicio de reparación con cotización aprobada, recepción de refacciones,
 * QA térmico/voltaje y entrega con firma.
 */
export class RepairIntakeService {
  private readonly now: () => Date;

  constructor(private readonly deps: RepairIntakeServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  public async createAppointmentDraft(
    rawInput: CreateWebAppointmentInput,
  ): Promise<RepairTicketDTO> {
    const parsed = CreateWebAppointmentInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new IntakeValidationError(
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        { issues: parsed.error.issues },
        rawInput.correlationId,
      );
    }

    const input = parsed.data;
    const nowIso = this.now().toISOString();
    const id = crypto.randomUUID();
    const trackingCode = `REP-${nowIso.slice(0, 4)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const correlationId = input.correlationId ?? crypto.randomUUID();

    const ticket: RepairTicketDTO = {
      id,
      trackingCode,
      customerId: input.customerId,
      deviceType: input.deviceType,
      deviceModel: sanitizeExternalSupplierHtml(input.deviceModel),
      reportedIssue: sanitizeExternalSupplierHtml(input.reportedIssue),
      capturedSerials: input.capturedSerials.map((s) => s.trim()),
      intakeMedia: [],
      checklist: [
        { item: 'Pendiente recepción física en mostrador', passed: false },
        { item: 'Pendiente fotografía de ingreso (>= 2 fotos R-REP-01)', passed: false },
      ],
      status: 'INTAKE_DRAFT',
      assignedTechnicianId: null,
      linkedFulfillmentOrderId: null,
      approvedQuoteId: null,
      approvedQuoteVersion: null,
      paymentSettled: false,
      deliverySignatureHash: null,
      qaResult: null,
      quotes: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.deps.ticketRepo.createTicket(ticket);

    await this.deps.audit.writeAuditLog({
      actorId: input.customerId,
      actorRole: 'customer',
      action: 'REPAIR_APPOINTMENT_CREATED',
      entityType: 'REPAIR_TICKET',
      entityId: ticket.id,
      before: null,
      after: {
        status: ticket.status,
        trackingCode: ticket.trackingCode,
        deviceModel: ticket.deviceModel,
      },
      correlationId,
    });

    return ticket;
  }

  public async checkInRepairDevice(rawInput: RepairIntakeInput): Promise<RepairTicketDTO> {
    const parsed = RepairIntakeInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new IntakeValidationError(
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        { issues: parsed.error.issues },
        rawInput.correlationId,
      );
    }

    const input = parsed.data;
    const checklistComplete = input.checklist.length > 0;

    assertRepairIntakeReady({
      photoCount: input.photos.length,
      checklistComplete,
    });

    const nowIso = this.now().toISOString();
    const correlationId = input.correlationId ?? crypto.randomUUID();
    const sanitizedChecklist = input.checklist.map((c) => ({
      item: sanitizeExternalSupplierHtml(c.item),
      passed: c.passed,
      ...(c.notes !== undefined ? { notes: sanitizeExternalSupplierHtml(c.notes) } : {}),
    }));
    const sanitizedMedia = input.photos.map((p) => ({
      ...p,
      label: sanitizeExternalSupplierHtml(p.label),
    }));
    const cleanedSerials = input.capturedSerials.map((s) => s.trim());

    // Si viene ticketId (ej. cita web previa en INTAKE_DRAFT), transicionar el expediente existente
    if (input.ticketId) {
      const existing = await this.requireTicket(input.ticketId, correlationId);
      assertValidRepairTransition(existing.status, 'CHECKED_IN', correlationId);

      const prevStatus = existing.status;
      existing.deviceModel = sanitizeExternalSupplierHtml(input.deviceModel);
      existing.reportedIssue = sanitizeExternalSupplierHtml(input.reportedIssue);
      existing.capturedSerials =
        cleanedSerials.length > 0 ? cleanedSerials : existing.capturedSerials;
      existing.intakeMedia = sanitizedMedia;
      existing.checklist = sanitizedChecklist;
      existing.status = 'CHECKED_IN';
      existing.updatedAt = nowIso;

      await this.deps.ticketRepo.updateTicket(existing);
      await this.deps.audit.writeAuditLog({
        actorId: 'staff:intake',
        actorRole: 'technician',
        action: 'REPAIR_CHECKED_IN',
        entityType: 'REPAIR_TICKET',
        entityId: existing.id,
        before: { status: prevStatus },
        after: {
          status: existing.status,
          trackingCode: existing.trackingCode,
          photoCount: existing.intakeMedia.length,
          capturedSerials: existing.capturedSerials,
        },
        correlationId,
      });

      await this.deps.realtime.emitTicketStatusChanged({
        ticketId: existing.id,
        trackingCode: existing.trackingCode,
        status: existing.status,
        linkedFulfillmentOrderId: existing.linkedFulfillmentOrderId,
        hasPendingQuote: existing.quotes.some((q) => q.status === 'PENDING_APPROVAL'),
      });

      return existing;
    }

    const id = crypto.randomUUID();
    const trackingCode = `REP-${nowIso.slice(0, 4)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    // Transición explícita INTAKE_DRAFT -> CHECKED_IN
    assertValidRepairTransition('INTAKE_DRAFT', 'CHECKED_IN', correlationId);

    const ticket: RepairTicketDTO = {
      id,
      trackingCode,
      customerId: input.customerId,
      deviceType: input.deviceType,
      deviceModel: sanitizeExternalSupplierHtml(input.deviceModel),
      reportedIssue: sanitizeExternalSupplierHtml(input.reportedIssue),
      capturedSerials: cleanedSerials,
      intakeMedia: sanitizedMedia,
      checklist: sanitizedChecklist,
      status: 'CHECKED_IN',
      assignedTechnicianId: null,
      linkedFulfillmentOrderId: null,
      approvedQuoteId: null,
      approvedQuoteVersion: null,
      paymentSettled: false,
      deliverySignatureHash: null,
      qaResult: null,
      quotes: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.deps.ticketRepo.createTicket(ticket);

    await this.deps.audit.writeAuditLog({
      actorId: 'staff:intake',
      actorRole: 'technician',
      action: 'REPAIR_CHECKED_IN',
      entityType: 'REPAIR_TICKET',
      entityId: ticket.id,
      before: null,
      after: {
        status: ticket.status,
        trackingCode: ticket.trackingCode,
        photoCount: ticket.intakeMedia.length,
        capturedSerials: ticket.capturedSerials,
      },
      correlationId,
    });

    await this.deps.realtime.emitTicketStatusChanged({
      ticketId: ticket.id,
      trackingCode: ticket.trackingCode,
      status: ticket.status,
      linkedFulfillmentOrderId: null,
      hasPendingQuote: false,
    });

    return ticket;
  }

  public async assignTechnicianAndStartDiagnosis(
    ticketId: string,
    technicianId: string,
    correlationId = `diag_${ticketId}`,
  ): Promise<RepairTicketDTO> {
    const ticket = await this.requireTicket(ticketId, correlationId);
    assertValidRepairTransition(ticket.status, 'DIAGNOSING', correlationId);

    const prevStatus = ticket.status;
    ticket.status = 'DIAGNOSING';
    ticket.assignedTechnicianId = technicianId;
    ticket.updatedAt = this.now().toISOString();

    await this.deps.ticketRepo.updateTicket(ticket);
    await this.deps.audit.writeAuditLog({
      actorId: technicianId,
      actorRole: 'technician',
      action: 'REPAIR_DIAGNOSIS_STARTED',
      entityType: 'REPAIR_TICKET',
      entityId: ticket.id,
      before: { status: prevStatus },
      after: { status: ticket.status, assignedTechnicianId: technicianId },
      correlationId,
    });
    await this.deps.realtime.emitTicketStatusChanged({
      ticketId: ticket.id,
      trackingCode: ticket.trackingCode,
      status: ticket.status,
      linkedFulfillmentOrderId: ticket.linkedFulfillmentOrderId,
      hasPendingQuote: ticket.quotes.some((q) => q.status === 'PENDING_APPROVAL'),
    });
    return ticket;
  }

  /**
   * Maneja evento Outbox REPAIR_PARTS_ARRIVED cuando la refacción dropshipping llega a tienda.
   */
  public async recordPartsArrived(
    ticketId: string,
    fulfillmentOrderId: string,
    actorId = 'system:worker',
    correlationId = `parts_${ticketId}`,
    options: { autoStartRepair?: boolean } = {},
  ): Promise<RepairTicketDTO> {
    const ticket = await this.requireTicket(ticketId, correlationId);
    if (
      ticket.linkedFulfillmentOrderId &&
      ticket.linkedFulfillmentOrderId !== fulfillmentOrderId
    ) {
      throw new RepairDomainError(
        'LINKED_FULFILLMENT_MISMATCH',
        `El ticket ${ticketId} está vinculado a ${ticket.linkedFulfillmentOrderId}, no a ${fulfillmentOrderId}`,
        409,
        { ticketId, fulfillmentOrderId, expected: ticket.linkedFulfillmentOrderId },
        correlationId,
      );
    }

    const prevStatus = ticket.status;
    if (options.autoStartRepair && ticket.status === 'WAITING_PARTS') {
      await this.deps.quoteService.assertQuoteApproved(ticketId);
      assertValidRepairTransition(ticket.status, 'REPAIR_IN_PROGRESS', correlationId);
      ticket.status = 'REPAIR_IN_PROGRESS';
    }
    ticket.linkedFulfillmentOrderId = ticket.linkedFulfillmentOrderId ?? fulfillmentOrderId;
    ticket.updatedAt = this.now().toISOString();

    await this.deps.ticketRepo.updateTicket(ticket);
    await this.deps.audit.writeAuditLog({
      actorId,
      actorRole: 'ops',
      action: 'REPAIR_PARTS_ARRIVED',
      entityType: 'REPAIR_TICKET',
      entityId: ticket.id,
      before: { status: prevStatus },
      after: {
        status: ticket.status,
        linkedFulfillmentOrderId: ticket.linkedFulfillmentOrderId,
      },
      correlationId,
    });
    await this.deps.realtime.emitTicketStatusChanged({
      ticketId: ticket.id,
      trackingCode: ticket.trackingCode,
      status: ticket.status,
      linkedFulfillmentOrderId: ticket.linkedFulfillmentOrderId,
      hasPendingQuote: ticket.quotes.some((q) => q.status === 'PENDING_APPROVAL'),
    });
    return ticket;
  }

  /**
   * R-REP-02 + R-REP-05: Un técnico solo puede pasar a REPAIR_IN_PROGRESS si existe cotización aprobada.
   */
  public async startRepairInProgress(
    ticketId: string,
    technicianId: string,
    correlationId = `rep_start_${ticketId}`,
  ): Promise<RepairTicketDTO> {
    const ticket = await this.requireTicket(ticketId, correlationId);
    await this.deps.quoteService.assertQuoteApproved(ticketId);
    assertValidRepairTransition(ticket.status, 'REPAIR_IN_PROGRESS', correlationId);

    const prevStatus = ticket.status;
    ticket.status = 'REPAIR_IN_PROGRESS';
    ticket.assignedTechnicianId = technicianId;
    ticket.updatedAt = this.now().toISOString();

    await this.deps.ticketRepo.updateTicket(ticket);
    await this.deps.audit.writeAuditLog({
      actorId: technicianId,
      actorRole: 'technician',
      action: 'REPAIR_WORK_STARTED',
      entityType: 'REPAIR_TICKET',
      entityId: ticket.id,
      before: { status: prevStatus },
      after: { status: ticket.status },
      correlationId,
    });
    await this.deps.realtime.emitTicketStatusChanged({
      ticketId: ticket.id,
      trackingCode: ticket.trackingCode,
      status: ticket.status,
      linkedFulfillmentOrderId: ticket.linkedFulfillmentOrderId,
      hasPendingQuote: false,
    });
    return ticket;
  }

  public async recordQaStressTesting(
    ticketId: string,
    rawQa: QaStressTestResult,
    correlationId = `qa_${ticketId}`,
  ): Promise<RepairTicketDTO> {
    const qa = QaStressTestResultSchema.parse({
      ...rawQa,
      ...(rawQa.notes !== undefined
        ? { notes: sanitizeExternalSupplierHtml(rawQa.notes) }
        : {}),
    });
    const ticket = await this.requireTicket(ticketId, correlationId);
    assertValidRepairTransition(ticket.status, 'QA_STRESS_TESTING', correlationId);

    ticket.status = 'QA_STRESS_TESTING';
    ticket.qaResult = qa;
    ticket.updatedAt = this.now().toISOString();
    await this.deps.ticketRepo.updateTicket(ticket);

    if (qa.passed && qa.voltageRailsStable) {
      assertValidRepairTransition('QA_STRESS_TESTING', 'READY_FOR_PAYMENT_AND_PICKUP', correlationId);
      ticket.status = 'READY_FOR_PAYMENT_AND_PICKUP';
      ticket.updatedAt = this.now().toISOString();
      await this.deps.ticketRepo.updateTicket(ticket);
    } else {
      assertValidRepairTransition('QA_STRESS_TESTING', 'REPAIR_IN_PROGRESS', correlationId);
      ticket.status = 'REPAIR_IN_PROGRESS';
      ticket.updatedAt = this.now().toISOString();
      await this.deps.ticketRepo.updateTicket(ticket);
    }

    await this.deps.audit.writeAuditLog({
      actorId: qa.technicianId,
      actorRole: 'technician',
      action: qa.passed && qa.voltageRailsStable ? 'REPAIR_QA_PASSED' : 'REPAIR_QA_FAILED',
      entityType: 'REPAIR_TICKET',
      entityId: ticket.id,
      before: { status: 'REPAIR_IN_PROGRESS' },
      after: { status: ticket.status, qa },
      correlationId,
    });
    await this.deps.realtime.emitTicketStatusChanged({
      ticketId: ticket.id,
      trackingCode: ticket.trackingCode,
      status: ticket.status,
      linkedFulfillmentOrderId: ticket.linkedFulfillmentOrderId,
      hasPendingQuote: false,
    });
    return ticket;
  }

  public async markRepairPaymentSettled(
    ticketId: string,
    actorId: string,
    correlationId = `pay_${ticketId}`,
  ): Promise<RepairTicketDTO> {
    const ticket = await this.requireTicket(ticketId, correlationId);
    ticket.paymentSettled = true;
    ticket.updatedAt = this.now().toISOString();
    await this.deps.ticketRepo.updateTicket(ticket);
    await this.deps.audit.writeAuditLog({
      actorId,
      actorRole: 'ops',
      action: 'REPAIR_PAYMENT_SETTLED',
      entityType: 'REPAIR_TICKET',
      entityId: ticket.id,
      before: { paymentSettled: false },
      after: { paymentSettled: true },
      correlationId,
    });
    return ticket;
  }

  public async deliverRepairedDevice(
    ticketId: string,
    deliverySignatureHash: string,
    staffId: string,
    correlationId = `deliver_${ticketId}`,
  ): Promise<RepairTicketDTO> {
    const ticket = await this.requireTicket(ticketId, correlationId);
    if (!ticket.paymentSettled) {
      throw new RepairDomainError(
        'PAYMENT_REQUIRED_FOR_DELIVERY',
        'No se puede entregar equipo sin liquidar el pago verificado',
        409,
        { ticketId },
        correlationId,
      );
    }
    if (!deliverySignatureHash || deliverySignatureHash.trim().length < 8) {
      throw new RepairDomainError(
        'DELIVERY_SIGNATURE_REQUIRED',
        'Firma/acta de entrega obligatoria para cerrar garantía',
        400,
        { ticketId },
        correlationId,
      );
    }

    assertValidRepairTransition(ticket.status, 'DELIVERED_UNDER_WARRANTY', correlationId);
    ticket.status = 'DELIVERED_UNDER_WARRANTY';
    ticket.deliverySignatureHash = deliverySignatureHash.trim();
    ticket.updatedAt = this.now().toISOString();

    await this.deps.ticketRepo.updateTicket(ticket);
    await this.deps.audit.writeAuditLog({
      actorId: staffId,
      actorRole: 'technician',
      action: 'REPAIR_DELIVERED_UNDER_WARRANTY',
      entityType: 'REPAIR_TICKET',
      entityId: ticket.id,
      before: { status: 'READY_FOR_PAYMENT_AND_PICKUP' },
      after: { status: ticket.status, deliverySignatureHash: ticket.deliverySignatureHash },
      correlationId,
    });
    await this.deps.realtime.emitTicketStatusChanged({
      ticketId: ticket.id,
      trackingCode: ticket.trackingCode,
      status: ticket.status,
      linkedFulfillmentOrderId: ticket.linkedFulfillmentOrderId,
      hasPendingQuote: false,
    });
    return ticket;
  }

  private async requireTicket(ticketId: string, correlationId: string): Promise<RepairTicketDTO> {
    const ticket = await this.deps.ticketRepo.getTicketById(ticketId);
    if (!ticket) {
      throw new RepairDomainError(
        'REPAIR_TICKET_NOT_FOUND',
        `Ticket de reparación no encontrado: ${ticketId}`,
        404,
        { ticketId },
        correlationId,
      );
    }
    return ticket;
  }
}
