import crypto from 'node:crypto';
import {
  CryptoOtpSecurityAdapter,
  createRepairRmaModule,
  type DispatchedSerialRecord,
  type DropshipProcurementPort,
  type OtpChallengeRecord,
  type RepairAuditPort,
  type RepairOutboxPort,
  type RepairRealtimePort,
  type RepairRmaModule,
  type RepairTicketDTO as ModuleRepairTicketDTO,
  type RepairTicketRepository,
  type RmaCaseDTO,
  type RmaRepository,
  type SerialRegistryRepository,
  type SupplierRmaPort,
} from '@repo/repair-rma';
import { toMoneyCents as toDomainCents } from '@repo/repair-rma';
import {
  toDeterministicAuditUuid,
  writeAuditLog,
  createHybridAuditLogWriter,
  InMemoryAuditLogWriter,
  redactSensitiveAuditData,
} from '@repo/security';
import {
  FulfillmentStatusDTO,
  MoneyCents,
  RepairQuoteDTO as WebRepairQuoteDTO,
  RepairTicketDTO as WebRepairTicketDTO,
  RmaClaimDTO as WebRmaClaimDTO,
} from './contracts';
import { getWebQueueModule } from './queue-runtime';
import { realtimeBus } from './sandbox/realtime-bus';
import type { SandboxState } from './sandbox/seed';

const webRepairAuditWriter = new InMemoryAuditLogWriter();
const hybridRepairAuditWriter = createHybridAuditLogWriter({
  fallbackWriter: webRepairAuditWriter,
  sandboxMode: process.env['SANDBOX_MODE'] !== 'false',
});

function ensureSha64(raw: string): string {
  if (/^[a-f0-9]{64}$/i.test(raw)) {
    return raw.toLowerCase();
  }
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function toModuleTicket(web: WebRepairTicketDTO): ModuleRepairTicketDTO {
  return {
    id: web.id,
    trackingCode: web.trackingCode,
    customerId: web.customerId,
    deviceType: web.deviceType,
    deviceModel: web.deviceModel,
    reportedIssue: web.reportedIssue,
    capturedSerials: [...web.capturedSerials],
    intakeMedia: web.intakeMedia.map((m) => ({
      id: m.id,
      storagePath: m.storagePath ?? `sandbox/intake/${m.id}.jpg`,
      label: m.label,
      sha256Hash: ensureSha64(m.sha256Hash),
      capturedAt: m.capturedAt,
    })),
    checklist: web.intakeChecklist.map((c) => ({ ...c })),
    status: web.status,
    assignedTechnicianId: web.assignedTechnician,
    linkedFulfillmentOrderId: web.linkedFulfillmentOrderId,
    approvedQuoteId:
      web.approvedQuoteId ?? web.quotes.find((q) => q.status === 'APPROVED')?.id ?? null,
    approvedQuoteVersion:
      web.approvedQuoteVersion ?? web.quotes.find((q) => q.status === 'APPROVED')?.version ?? null,
    paymentSettled: Boolean(web.paymentSettled),
    deliverySignatureHash: web.deliverySignatureHash ?? null,
    qaResult: web.qaResult ?? null,
    quotes: web.quotes.map((q) => {
      const localSub = q.lines
        .filter((l) => l.lineType === 'PART_LOCAL')
        .reduce((acc, l) => acc + l.unitPriceCents * l.quantity, 0);
      const dropshipSub = q.lines
        .filter((l) => l.lineType === 'PART_DROPSHIP')
        .reduce((acc, l) => acc + l.unitPriceCents * l.quantity, 0);

      return {
        id: q.id,
        ticketId: web.id,
        version: q.version,
        status: q.status,
        lines: q.lines.map((l) => ({
          id: l.id,
          lineType: l.lineType,
          description: l.description,
          productId: l.productId,
          supplierSku: l.supplierSku ?? null,
          quantity: l.quantity,
          unitPriceCents: toDomainCents(l.unitPriceCents),
          taxBps: 1600,
          taxIncludedCents: toDomainCents(l.taxCents),
          lineTotalCents: toDomainCents(l.lineTotalCents),
          warrantyDays: l.warrantyDays,
        })),
        partsSubtotalExTaxCents: toDomainCents(q.partsSubtotalCents),
        partsLocalSubtotalCents: toDomainCents(q.partsLocalSubtotalCents ?? localSub),
        partsDropshipSubtotalCents: toDomainCents(q.partsDropshipSubtotalCents ?? dropshipSub),
        laborSubtotalExTaxCents: toDomainCents(q.laborSubtotalCents),
        laborSubtotalCents: toDomainCents(q.laborSubtotalCents),
        taxIncludedTotalCents: toDomainCents(q.taxTotalCents),
        totalCents: toDomainCents(q.totalCents),
        currency: 'MXN',
        createdByTechnicianId: q.createdByTechnician,
        approvedAt: q.approvedAt,
        createdAt: q.createdAt,
      };
    }),
    createdAt: web.createdAt,
    updatedAt: web.updatedAt,
  };
}

function toWebQuote(q: ModuleRepairTicketDTO['quotes'][number]): WebRepairQuoteDTO {
  return {
    id: q.id,
    version: q.version,
    status: q.status,
    lines: q.lines.map((l) => ({
      id: l.id,
      lineType: l.lineType,
      description: l.description,
      productId: l.productId,
      supplierSku: l.supplierSku ?? null,
      quantity: l.quantity,
      unitPriceCents: l.unitPriceCents as unknown as MoneyCents,
      taxCents: l.taxIncludedCents as unknown as MoneyCents,
      lineTotalCents: l.lineTotalCents as unknown as MoneyCents,
      warrantyDays: l.warrantyDays,
    })),
    partsSubtotalCents: q.partsSubtotalExTaxCents as unknown as MoneyCents,
    partsLocalSubtotalCents: q.partsLocalSubtotalCents as unknown as MoneyCents,
    partsDropshipSubtotalCents: q.partsDropshipSubtotalCents as unknown as MoneyCents,
    laborSubtotalCents: q.laborSubtotalCents as unknown as MoneyCents,
    taxTotalCents: q.taxIncludedTotalCents as unknown as MoneyCents,
    totalCents: q.totalCents as unknown as MoneyCents,
    currency: q.currency,
    createdByTechnician: q.createdByTechnicianId,
    approvedAt: q.approvedAt,
    createdAt: q.createdAt,
  };
}

function mergeIntoWebTicket(
  state: SandboxState,
  mod: ModuleRepairTicketDTO,
  existing?: WebRepairTicketDTO,
  timelineMeta?: { note: string; actorRole: string },
): WebRepairTicketDTO {
  const tones = ['blue', 'slate', 'amber', 'emerald'] as const;
  const baseTimeline = existing ? [...existing.timeline] : [];
  if (timelineMeta) {
    baseTimeline.push({
      status: mod.status,
      note: timelineMeta.note,
      at: mod.updatedAt,
      actorRole: timelineMeta.actorRole,
    });
  } else if (!existing) {
    baseTimeline.push({
      status: mod.status,
      note:
        mod.status === 'INTAKE_DRAFT'
          ? 'Cita registrada por el cliente desde portal web. Pendiente evidencia fotográfica en mostrador.'
          : `Equipo ingresado en mostrador con ${mod.intakeMedia.length} fotos firmadas (R-REP-01).`,
      at: mod.createdAt,
      actorRole: mod.status === 'INTAKE_DRAFT' ? 'customer' : 'technician',
    });
  } else if (existing.status !== mod.status) {
    baseTimeline.push({
      status: mod.status,
      note: `Estado actualizado a ${mod.status}.`,
      at: mod.updatedAt,
      actorRole: 'technician',
    });
  }

  return {
    id: mod.id,
    trackingCode: mod.trackingCode,
    customerId: mod.customerId,
    customerAlias: existing?.customerAlias ?? `Cliente (${mod.customerId})`,
    deviceType: mod.deviceType,
    deviceModel: mod.deviceModel,
    reportedIssue: mod.reportedIssue,
    capturedSerials: [...mod.capturedSerials],
    intakeChecklist: mod.checklist.map((c) => ({ item: c.item, passed: c.passed })),
    intakeMedia: mod.intakeMedia.map((m, idx) => ({
      id: m.id,
      label: m.label,
      storagePath: m.storagePath,
      capturedAt: m.capturedAt,
      sha256Hash: m.sha256Hash,
      previewTone: existing?.intakeMedia[idx]?.previewTone ?? tones[idx % tones.length] ?? 'blue',
    })),
    status: mod.status,
    assignedTechnician: mod.assignedTechnicianId ?? existing?.assignedTechnician ?? null,
    linkedFulfillmentOrderId: mod.linkedFulfillmentOrderId,
    approvedQuoteId: mod.approvedQuoteId,
    approvedQuoteVersion: mod.approvedQuoteVersion,
    paymentSettled: mod.paymentSettled,
    deliverySignatureHash: mod.deliverySignatureHash,
    qaResult: mod.qaResult ?? existing?.qaResult ?? null,
    quotes: mod.quotes.map(toWebQuote),
    qaNotes: mod.qaResult?.notes ?? existing?.qaNotes ?? null,
    timeline: baseTimeline,
    createdAt: mod.createdAt,
    updatedAt: mod.updatedAt,
  };
}

export interface WebRepairRuntimeContext {
  module: RepairRmaModule;
  setTimelineNote: (note: string, actorRole?: string) => void;
  setActorContext: (actorId: string, actorRole: string) => void;
}

export function createWebRepairRmaRuntime(
  state: SandboxState,
  options: { correlationId?: string } = {},
): WebRepairRuntimeContext {
  const otpChallenges = new Map<string, OtpChallengeRecord>();
  const otpSecurity = new CryptoOtpSecurityAdapter('pc-tienda-web-sandbox-otp');
  let pendingTimeline: { note: string; actorRole: string } | undefined;
  let currentActor = { actorId: 'staff:workshop', actorRole: 'technician' };

  const ticketRepo: RepairTicketRepository = {
    async createTicket(ticket) {
      const webTicket = mergeIntoWebTicket(state, ticket, undefined, pendingTimeline);
      pendingTimeline = undefined;
      state.repairTickets.unshift(webTicket);
    },
    async getTicketById(ticketId) {
      const found = state.repairTickets.find((t) => t.id === ticketId);
      return found ? toModuleTicket(found) : null;
    },
    async getTicketByTrackingCode(trackingCode) {
      const clean = trackingCode.trim().toUpperCase();
      const found = state.repairTickets.find((t) => t.trackingCode.toUpperCase() === clean);
      return found ? toModuleTicket(found) : null;
    },
    async updateTicket(ticket) {
      const idx = state.repairTickets.findIndex((t) => t.id === ticket.id);
      const existing = idx >= 0 ? state.repairTickets[idx] : undefined;
      const merged = mergeIntoWebTicket(state, ticket, existing, pendingTimeline);
      pendingTimeline = undefined;
      if (idx >= 0) {
        state.repairTickets[idx] = merged;
      } else {
        state.repairTickets.unshift(merged);
      }
    },
    async saveOtpChallenge(challenge) {
      otpChallenges.set(`${challenge.ticketId}:${challenge.quoteId}`, structuredClone(challenge));
    },
    async getActiveOtpChallenge(ticketId, quoteId) {
      const key = `${ticketId}:${quoteId}`;
      const existing = otpChallenges.get(key);
      if (existing) {
        return structuredClone(existing);
      }
      const seededOtp = state.repairOtpCodes[ticketId];
      if (!seededOtp) return null;
      return {
        id: `otp_seed_${quoteId}`,
        ticketId,
        quoteId,
        otpHash: otpSecurity.computeOtpHash(seededOtp, quoteId),
        expiresAtIso: new Date(Date.now() + 86_400_000).toISOString(),
        consumedAtIso: null,
      };
    },
    async markOtpConsumed(challengeId, consumedAtIso) {
      for (const ch of otpChallenges.values()) {
        if (ch.id === challengeId) {
          ch.consumedAtIso = consumedAtIso;
          delete state.repairOtpCodes[ch.ticketId];
        }
      }
      if (challengeId.startsWith('otp_seed_')) {
        const quoteId = challengeId.slice('otp_seed_'.length);
        const tkt = state.repairTickets.find((t) => t.quotes.some((q) => q.id === quoteId));
        if (tkt) {
          delete state.repairOtpCodes[tkt.id];
        }
      }
    },
  };

  function collectFulfillmentSerials(): DispatchedSerialRecord[] {
    const out: DispatchedSerialRecord[] = [...(state.serialRegistry ?? [])];
    const seen = new Set(out.map((s) => s.serialNumber));
    for (const fo of state.fulfillmentOrders) {
      for (const item of fo.items) {
        for (const sn of item.serialNumbers) {
          if (seen.has(sn)) continue;
          seen.add(sn);
          out.push({
            id: `ser_seed_${item.id}_${sn}`,
            fulfillmentItemId: item.id,
            repairTicketId: fo.linkedRepairTicketId,
            masterProductId: item.productId,
            serialNumber: sn,
            sourceType: fo.sourceType === 'DROPSHIP_SUPPLIER' ? 'DROPSHIP' : 'LOCAL',
            supplierId: fo.supplierCode === 'CT_INTERNACIONAL' ? 'ct_online' : null,
            supplierOrderId: fo.supplierOrderFolio,
            supplierSku: item.supplierSkuSnapshot,
            warrantyExpiresAtIso: null,
            registeredByStaffId: 'staff:seed',
            registeredAtIso: fo.updatedAt,
          });
        }
      }
    }
    return out;
  }

  const serialRepo: SerialRegistryRepository = {
    async saveDispatchedSerials(records) {
      if (!state.serialRegistry) {
        state.serialRegistry = [];
      }
      for (const rec of records) {
        state.serialRegistry.push({
          ...rec,
          fulfillmentItemId: rec.fulfillmentItemId ?? '',
        });
        for (const fo of state.fulfillmentOrders) {
          const item = fo.items.find((i) => i.id === rec.fulfillmentItemId);
          if (item && !item.serialNumbers.includes(rec.serialNumber)) {
            item.serialNumbers.push(rec.serialNumber);
          }
        }
        if (rec.repairTicketId) {
          const tkt = state.repairTickets.find((t) => t.id === rec.repairTicketId);
          if (tkt && !tkt.capturedSerials.includes(rec.serialNumber)) {
            tkt.capturedSerials.push(rec.serialNumber);
          }
        }
      }
    },
    async findByFulfillmentItemId(fulfillmentItemId) {
      return collectFulfillmentSerials().filter((s) => s.fulfillmentItemId === fulfillmentItemId);
    },
    async findByRepairTicketId(repairTicketId) {
      return collectFulfillmentSerials().filter((s) => s.repairTicketId === repairTicketId);
    },
    async findBySerialNumber(serialNumber) {
      return collectFulfillmentSerials().find((s) => s.serialNumber === serialNumber) ?? null;
    },
  };

  function toWebRma(r: RmaCaseDTO): WebRmaClaimDTO {
    return {
      id: r.id,
      fulfillmentItemId: r.fulfillmentItemId,
      repairTicketId: r.repairTicketId,
      serialNumber: r.serialNumber,
      claimScope: r.claimScope,
      resolutionChannel: r.resolutionChannel,
      reason: r.reason,
      status: r.status,
      supplierRmaRef: r.supplierRmaRef,
      returnCarrier: r.returnCarrier,
      returnTrackingNumber: r.returnTrackingNumber,
      instructions: r.instructions,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  const rmaRepo: RmaRepository = {
    async createRmaCase(rma) {
      state.rmaClaims.unshift(toWebRma(rma));
    },
    async getRmaById(rmaId) {
      const found = state.rmaClaims.find((r) => r.id === rmaId);
      if (!found) return null;
      return {
        id: found.id,
        fulfillmentItemId: found.fulfillmentItemId,
        repairTicketId: found.repairTicketId,
        serialNumber: found.serialNumber,
        claimScope: found.claimScope,
        resolutionChannel: found.resolutionChannel ?? 'LOCAL_WORKSHOP',
        reason: found.reason,
        status: found.status,
        supplierRmaRef: found.supplierRmaRef ?? null,
        returnCarrier: found.returnCarrier ?? null,
        returnTrackingNumber: found.returnTrackingNumber ?? null,
        instructions: found.instructions ?? '',
        createdAt: found.createdAt,
        updatedAt: found.updatedAt ?? found.createdAt,
      };
    },
    async updateRmaCase(rma) {
      const idx = state.rmaClaims.findIndex((r) => r.id === rma.id);
      if (idx >= 0) {
        state.rmaClaims[idx] = toWebRma(rma);
      }
    },
  };

  const dropshipProcurement: DropshipProcurementPort = {
    async createLinkedDropshipOrder({ repairTicketId, lines }) {
      const now = new Date().toISOString();
      const numericRef = state.nextSupplierNumericRef++;
      const linkedId = `ful_rep_${crypto.randomUUID().slice(0, 6)}`;
      const linkedSubOrder: FulfillmentStatusDTO = {
        id: linkedId,
        orderId: `repair:${repairTicketId}`,
        sourceType: 'DROPSHIP_SUPPLIER',
        supplierCode: 'CT_INTERNACIONAL',
        warehouseCode: '01A',
        warehouseLabel: 'CT CDMX (01A) -> Tienda Taller',
        supplierNumericRef: numericRef,
        supplierOrderFolio: `W01-${String(numericRef).padStart(6, '0')}`,
        status: 'SUPPLIER_ACCEPTED',
        shippingCostCents: 18900 as unknown as MoneyCents,
        carrier: 'Estafeta -> Recepción Taller',
        trackingNumber: `CTR${numericRef}MX`,
        etaLabel: '2 días hábiles en tienda',
        linkedRepairTicketId: repairTicketId,
        items: lines.map((line) => ({
          id: `fi_rep_${line.id}`,
          productId: line.productId ?? 'prod_part_oem',
          productName: line.description,
          mpn: line.supplierSku ?? 'PART-REPAIR-OEM',
          quantity: line.quantity,
          unitRetailCents: line.unitPriceCents as unknown as MoneyCents,
          supplierSkuSnapshot: line.supplierSku ?? `CT-REP-${line.id}`,
          serialNumbers: [],
        })),
        updatedAt: now,
      };
      state.fulfillmentOrders.unshift(linkedSubOrder);
      return { fulfillmentOrderId: linkedId };
    },
  };

  const supplierRma: SupplierRmaPort = {
    async requestSupplierRma(input) {
      return {
        accepted: true,
        supplierRmaId: `CT-RMA-${input.supplierOrderId}-${input.serialNumber}`,
        returnCarrier: 'estafeta',
        returnTrackingNumber: `RET-CT-${input.serialNumber.slice(-6)}`,
        instructions:
          `Expediente RMA generado ante ${input.supplierId} (orden ${input.supplierOrderId}, SKU ${input.supplierSku}). ` +
          'Presentar componente con empaque antiestático en recepción.',
      };
    },
  };

  const realtime: RepairRealtimePort = {
    async emitTicketStatusChanged(evt) {
      realtimeBus.publish({
        type: 'REPAIR_TICKET_UPDATED',
        channel: `repair:${evt.ticketId}`,
        payload: {
          ticketId: evt.ticketId,
          trackingCode: evt.trackingCode,
          status: evt.status,
          linkedFulfillmentOrderId: evt.linkedFulfillmentOrderId,
          hasPendingQuote: Boolean(evt.hasPendingQuote),
          updatedAt: new Date().toISOString(),
        },
      });
    },
  };

  const outbox: RepairOutboxPort = {
    async publishRepairPartRequested(input) {
      await getWebQueueModule().outboxPublisher.publish({
        topic: 'REPAIR_PART_REQUESTED',
        ticketId: input.ticketId,
        quoteId: input.quoteId,
        fulfillmentOrderId: input.fulfillmentOrderId,
        correlationId: input.correlationId,
      });
    },
  };

  const audit: RepairAuditPort = {
    async writeAuditLog(entry) {
      const resolvedActorId =
        currentActor.actorId !== 'staff:workshop' ? currentActor.actorId : entry.actorId;
      const resolvedRole =
        currentActor.actorRole !== 'technician' || entry.actorRole === undefined
          ? currentActor.actorRole
          : entry.actorRole;

      state.auditLogs.unshift({
        id: `aud_${crypto.randomUUID().slice(0, 8)}`,
        actorId: resolvedActorId,
        actorRole: resolvedRole,
        action: entry.action,
        entityType: entry.entityType.toLowerCase(),
        entityId: entry.entityId,
        summary: `${entry.action} sobre ${entry.entityType} (${entry.entityId})`,
        correlationId: entry.correlationId || options.correlationId || crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      });
      if (state.auditLogs.length > 200) {
        state.auditLogs.length = 200;
      }

      void writeAuditLog(
        {
          actorId: toDeterministicAuditUuid(resolvedActorId),
          actorRole: resolvedRole,
          action: entry.action,
          entityType: entry.entityType,
          entityId: entry.entityId,
          beforeState: redactSensitiveAuditData(entry.before),
          afterState: redactSensitiveAuditData(entry.after),
          correlationId: toDeterministicAuditUuid(
            entry.correlationId || options.correlationId || crypto.randomUUID(),
          ),
        },
        { writer: hybridRepairAuditWriter },
      ).catch(() => undefined);
    },
  };

  const mod = createRepairRmaModule({
    ticketRepo,
    serialRepo,
    rmaRepo,
    otpSecurity,
    dropshipProcurement,
    supplierRma,
    realtime,
    audit,
    outbox,
  });

  return {
    module: mod,
    setTimelineNote(note, actorRole = 'technician') {
      pendingTimeline = { note, actorRole };
    },
    setActorContext(actorId, actorRole) {
      currentActor = { actorId, actorRole };
    },
  };
}
