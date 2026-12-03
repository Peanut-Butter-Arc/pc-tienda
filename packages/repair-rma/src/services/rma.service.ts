import crypto from 'node:crypto';
import { sanitizeExternalSupplierHtml } from '@repo/security';
import {
  RepairDomainError,
  RmaClaimInputSchema,
  SerialMismatchError,
  type DispatchedSerialRecord,
  type RmaCaseDTO,
  type RmaClaimInput,
  type RmaStatus,
} from '../contracts/index.js';
import type {
  RepairAuditPort,
  RepairTicketRepository,
  RmaRepository,
  SerialRegistryRepository,
  SupplierRmaPort,
} from '../ports/repair-ports.js';

export interface RmaServiceDeps {
  serialRepo: SerialRegistryRepository;
  ticketRepo: RepairTicketRepository;
  rmaRepo: RmaRepository;
  supplierRma: SupplierRmaPort;
  audit: RepairAuditPort;
  now?: (() => Date) | undefined;
}

const RMA_TRANSITIONS: Record<RmaStatus, readonly RmaStatus[]> = {
  OPENED: ['VALIDATING_SERIAL', 'RETURN_LABEL_ISSUED', 'IN_INSPECTION', 'REJECTED'],
  VALIDATING_SERIAL: ['RETURN_LABEL_ISSUED', 'IN_INSPECTION', 'REJECTED'],
  RETURN_LABEL_ISSUED: ['IN_INSPECTION', 'RESOLVED_REPLACEMENT', 'RESOLVED_REFUND', 'REJECTED'],
  IN_INSPECTION: ['RESOLVED_REPLACEMENT', 'RESOLVED_REFUND', 'REJECTED'],
  RESOLVED_REPLACEMENT: [],
  RESOLVED_REFUND: [],
  REJECTED: [],
};

/**
 * R-REP-03 + R-REP-04 + Sección 5 Módulo 7:
 * Verifica coincidencia exacta de número de serie vendido/instalado (anti-fraude de intercambio),
 * distingue RMA contra mayorista dropshipping vs garantía interna de taller y genera tracking de retorno.
 */
export class RmaService {
  private readonly now: () => Date;

  constructor(private readonly deps: RmaServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  public async openRmaClaim(rawInput: RmaClaimInput): Promise<RmaCaseDTO> {
    const parsed = RmaClaimInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new RepairDomainError(
        'RMA_VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        400,
      );
    }

    const input = parsed.data;
    const correlationId = input.correlationId ?? crypto.randomUUID();
    const normalizedSerial = input.serialNumber.trim();
    const safeReason = sanitizeExternalSupplierHtml(input.reason);

    let matchedSerialRecord: DispatchedSerialRecord | null = null;
    let ticketCapturedMatch = false;

    if (input.fulfillmentItemId) {
      const itemSerials = await this.deps.serialRepo.findByFulfillmentItemId(input.fulfillmentItemId);
      if (itemSerials.length === 0) {
        throw new SerialMismatchError(
          `R-REP-03: No existen números de serie registrados para el ítem ${input.fulfillmentItemId}`,
          { fulfillmentItemId: input.fulfillmentItemId, claimedSerial: normalizedSerial },
          correlationId,
        );
      }
      matchedSerialRecord = itemSerials.find((s) => s.serialNumber === normalizedSerial) ?? null;
      if (!matchedSerialRecord) {
        throw new SerialMismatchError(
          `R-REP-03: Número de serie ${normalizedSerial} no coincide con el originalmente despachado en ${input.fulfillmentItemId}`,
          {
            fulfillmentItemId: input.fulfillmentItemId,
            claimedSerial: normalizedSerial,
            expectedSerials: itemSerials.map((s) => s.serialNumber),
          },
          correlationId,
        );
      }
    }

    if (!matchedSerialRecord && input.repairTicketId) {
      const ticketSerials = await this.deps.serialRepo.findByRepairTicketId(input.repairTicketId);
      matchedSerialRecord = ticketSerials.find((s) => s.serialNumber === normalizedSerial) ?? null;

      if (!matchedSerialRecord) {
        const ticket = await this.deps.ticketRepo.getTicketById(input.repairTicketId);
        if (ticket?.capturedSerials.includes(normalizedSerial)) {
          ticketCapturedMatch = true;
        }
      }

      if (!matchedSerialRecord && !ticketCapturedMatch) {
        throw new SerialMismatchError(
          `R-REP-03: Número de serie ${normalizedSerial} no corresponde al ticket ${input.repairTicketId}`,
          { repairTicketId: input.repairTicketId, claimedSerial: normalizedSerial },
          correlationId,
        );
      }
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    if (
      matchedSerialRecord?.warrantyExpiresAtIso &&
      nowDate.getTime() > Date.parse(matchedSerialRecord.warrantyExpiresAtIso)
    ) {
      throw new RepairDomainError(
        'WARRANTY_EXPIRED',
        `La garantía del número de serie ${normalizedSerial} venció el ${matchedSerialRecord.warrantyExpiresAtIso}`,
        409,
        { serialNumber: normalizedSerial, warrantyExpiresAtIso: matchedSerialRecord.warrantyExpiresAtIso },
        correlationId,
      );
    }

    const rmaId = crypto.randomUUID();
    let rmaCase: RmaCaseDTO;

    if (
      matchedSerialRecord !== null &&
      matchedSerialRecord.sourceType === 'DROPSHIP' &&
      matchedSerialRecord.supplierId &&
      matchedSerialRecord.supplierOrderId &&
      matchedSerialRecord.supplierSku &&
      input.claimScope !== 'WORKSHOP_LABOR_WARRANTY'
    ) {
      const supplierAck = await this.deps.supplierRma.requestSupplierRma({
        rmaId,
        supplierId: matchedSerialRecord.supplierId,
        fulfillmentOrderId: matchedSerialRecord.fulfillmentItemId ?? rmaId,
        supplierOrderId: matchedSerialRecord.supplierOrderId,
        supplierSku: matchedSerialRecord.supplierSku,
        serialNumber: normalizedSerial,
        reason: input.claimScope === 'SUPPLIER_DOA' ? 'DOA' : 'WARRANTY',
        notes: safeReason,
        correlationId,
      });

      rmaCase = {
        id: rmaId,
        fulfillmentItemId: input.fulfillmentItemId,
        repairTicketId: input.repairTicketId,
        serialNumber: normalizedSerial,
        claimScope: input.claimScope,
        resolutionChannel: 'DROPSHIP_SUPPLIER',
        reason: safeReason,
        status: supplierAck.accepted ? 'RETURN_LABEL_ISSUED' : 'REJECTED',
        supplierRmaRef: supplierAck.supplierRmaId,
        returnCarrier: supplierAck.returnCarrier ?? null,
        returnTrackingNumber: supplierAck.returnTrackingNumber ?? null,
        instructions: supplierAck.instructions,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    } else {
      rmaCase = {
        id: rmaId,
        fulfillmentItemId: input.fulfillmentItemId,
        repairTicketId: input.repairTicketId,
        serialNumber: normalizedSerial,
        claimScope: input.claimScope,
        resolutionChannel: 'LOCAL_WORKSHOP',
        reason: safeReason,
        status: 'IN_INSPECTION',
        supplierRmaRef: null,
        returnCarrier: 'local_courier',
        returnTrackingNumber: `RET-TALLER-${rmaId.slice(-6).toUpperCase()}`,
        instructions:
          'Garantía de taller local / refacción interna. Presentar equipo en mostrador para revisión técnica.',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    }

    await this.deps.rmaRepo.createRmaCase(rmaCase);

    await this.deps.audit.writeAuditLog({
      actorId: 'system:rma',
      actorRole: 'ops',
      action: 'RMA_CLAIM_OPENED',
      entityType: 'RMA_CASE',
      entityId: rmaCase.id,
      before: null,
      after: {
        serialNumber: rmaCase.serialNumber,
        claimScope: rmaCase.claimScope,
        resolutionChannel: rmaCase.resolutionChannel,
        status: rmaCase.status,
        supplierRmaRef: rmaCase.supplierRmaRef,
      },
      correlationId,
    });

    return rmaCase;
  }

  public async advanceRmaStatus(
    rmaId: string,
    nextStatus: RmaStatus,
    staffId: string,
    resolutionNotes?: string,
    correlationId = `rma_adv_${rmaId}`,
  ): Promise<RmaCaseDTO> {
    const existing = await this.deps.rmaRepo.getRmaById(rmaId);
    if (!existing) {
      throw new RepairDomainError('RMA_CASE_NOT_FOUND', `Caso RMA no encontrado: ${rmaId}`, 404);
    }

    const allowed = RMA_TRANSITIONS[existing.status];
    if (!allowed.includes(nextStatus)) {
      throw new RepairDomainError(
        'INVALID_RMA_STATE_TRANSITION',
        `Transición RMA inválida: ${existing.status} -> ${nextStatus}`,
        409,
        { rmaId, current: existing.status, next: nextStatus },
        correlationId,
      );
    }

    const prevStatus = existing.status;
    existing.status = nextStatus;
    if (resolutionNotes) {
      existing.instructions = sanitizeExternalSupplierHtml(resolutionNotes);
    }
    existing.updatedAt = this.now().toISOString();

    await this.deps.rmaRepo.updateRmaCase(existing);
    await this.deps.audit.writeAuditLog({
      actorId: staffId,
      actorRole: 'technician',
      action: 'RMA_STATUS_ADVANCED',
      entityType: 'RMA_CASE',
      entityId: existing.id,
      before: { status: prevStatus },
      after: { status: existing.status, instructions: existing.instructions },
      correlationId,
    });

    return existing;
  }
}
