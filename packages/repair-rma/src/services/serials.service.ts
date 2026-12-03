import crypto from 'node:crypto';
import {
  RepairDomainError,
  type DispatchedSerialRecord,
} from '../contracts/index.js';
import type { RepairAuditPort, SerialRegistryRepository } from '../ports/repair-ports.js';

export interface SerialMetadataInput {
  repairTicketId?: string | null | undefined;
  masterProductId?: string | null | undefined;
  sourceType?: 'LOCAL' | 'DROPSHIP' | 'WORKSHOP_INSTALLED' | undefined;
  supplierId?: string | null | undefined;
  supplierOrderId?: string | null | undefined;
  supplierSku?: string | null | undefined;
  warrantyDays?: number | undefined;
  correlationId?: string | undefined;
}

export interface SerialServiceDeps {
  serialRepo: SerialRegistryRepository;
  audit: RepairAuditPort;
  now?: (() => Date) | undefined;
}

/**
 * R-REP-03: Trazabilidad estricta de números de serie despachados o instalados en taller.
 */
export class SerialTrackingService {
  private readonly now: () => Date;

  constructor(private readonly deps: SerialServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  public async registerDispatchedSerials(
    fulfillmentItemId: string,
    serialNumbers: string[],
    staffId: string,
    metadata?: SerialMetadataInput,
  ): Promise<DispatchedSerialRecord[]> {
    if (!fulfillmentItemId || fulfillmentItemId.trim() === '') {
      throw new RepairDomainError('INVALID_FULFILLMENT_ITEM', 'fulfillmentItemId obligatorio', 400);
    }
    if (serialNumbers.length === 0) {
      throw new RepairDomainError('EMPTY_SERIAL_LIST', 'Debe registrar al menos un número de serie', 400);
    }

    const cleaned = serialNumbers.map((s) => s.trim());
    if (cleaned.some((s) => s.length < 3)) {
      throw new RepairDomainError(
        'INVALID_SERIAL_FORMAT',
        'Cada número de serie debe tener al menos 3 caracteres',
        400,
      );
    }

    const uniqueSet = new Set(cleaned);
    if (uniqueSet.size !== cleaned.length) {
      throw new RepairDomainError(
        'DUPLICATE_SERIAL_IN_BATCH',
        'Números de serie duplicados dentro del mismo despacho',
        409,
      );
    }

    for (const serial of cleaned) {
      const existing = await this.deps.serialRepo.findBySerialNumber(serial);
      if (existing) {
        throw new RepairDomainError(
          'SERIAL_ALREADY_REGISTERED',
          `El número de serie ${serial} ya está asignado a otro despacho (${existing.fulfillmentItemId ?? existing.repairTicketId ?? existing.id})`,
          409,
          { serial, existingFulfillmentItemId: existing.fulfillmentItemId },
        );
      }
    }

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const warrantyExpiresAtIso =
      metadata?.warrantyDays !== undefined
        ? new Date(nowDate.getTime() + metadata.warrantyDays * 86_400_000).toISOString()
        : null;

    const records: DispatchedSerialRecord[] = cleaned.map((serialNumber) => ({
      id: crypto.randomUUID(),
      fulfillmentItemId,
      repairTicketId: metadata?.repairTicketId ?? null,
      masterProductId: metadata?.masterProductId ?? null,
      serialNumber,
      sourceType: metadata?.sourceType ?? 'LOCAL',
      supplierId: metadata?.supplierId ?? null,
      supplierOrderId: metadata?.supplierOrderId ?? null,
      supplierSku: metadata?.supplierSku ?? null,
      warrantyExpiresAtIso,
      registeredByStaffId: staffId,
      registeredAtIso: nowIso,
    }));

    await this.deps.serialRepo.saveDispatchedSerials(records);

    await this.deps.audit.writeAuditLog({
      actorId: staffId,
      actorRole: 'warehouse',
      action: 'SERIAL_NUMBERS_REGISTERED',
      entityType: 'ITEM_SERIAL',
      entityId: fulfillmentItemId,
      before: null,
      after: {
        serialNumbers: cleaned,
        sourceType: metadata?.sourceType ?? 'LOCAL',
        supplierOrderId: metadata?.supplierOrderId ?? null,
      },
      correlationId: metadata?.correlationId ?? `ser_${fulfillmentItemId}`,
    });

    return records;
  }
}
