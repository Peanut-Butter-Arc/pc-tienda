import {
  createQueueModule,
  InMemoryDeadLetterStore,
  type QueueModule,
} from '@repo/queue';
import type { DeadLetterJobRecord } from './sandbox/seed';

const globalForQueue = globalThis as unknown as {
  __pcTiendaWebQueueModule?: QueueModule;
  __pcTiendaWebQueueSeeded?: boolean;
};

function createSeededWebQueueModule(): QueueModule {
  const queueModule = createQueueModule({
    killSwitchCacheTtlMs: 5000,
    outboxBatchSize: 25,
  });

  // Consumidores idempotentes base en modo web/sandbox
  queueModule.registerIdempotentConsumer('ORDER_PAID_DISPATCH', async () => {});
  queueModule.registerIdempotentConsumer('REPAIR_PART_REQUESTED', async () => {});
  queueModule.registerIdempotentConsumer('SUBORDER_FAILED_REFUND', async () => {});
  queueModule.registerIdempotentConsumer('INVOICE_REQUESTED', async () => {});

  return queueModule;
}

export function getWebQueueModule(): QueueModule {
  if (!globalForQueue.__pcTiendaWebQueueModule) {
    globalForQueue.__pcTiendaWebQueueModule = createSeededWebQueueModule();
    globalForQueue.__pcTiendaWebQueueSeeded = false;
  }
  return globalForQueue.__pcTiendaWebQueueModule;
}

export function resetWebQueueModuleForTests(): void {
  globalForQueue.__pcTiendaWebQueueModule = createSeededWebQueueModule();
  globalForQueue.__pcTiendaWebQueueSeeded = false;
}

export async function ensureDlqRecordsInQueueModule(
  dlqJobs: DeadLetterJobRecord[],
): Promise<void> {
  const mod = getWebQueueModule();
  if (globalForQueue.__pcTiendaWebQueueSeeded) return;

  for (const rec of dlqJobs) {
    const existing = await mod.deadLetterStore.getById(rec.id);
    if (!existing) {
      await mod.deadLetterStore.moveToDeadLetter({
        id: rec.id,
        outboxEventId: null,
        topic: rec.topic,
        payload: {
          orderId: rec.referenceId,
          referenceId: rec.referenceId,
          supplierCode: rec.supplierCode,
        },
        errorMessage: rec.lastError,
        attempts: rec.attempts,
        idempotencyKey: `seed:${rec.id}`,
        correlationId: `corr-${rec.id}`,
        sourceQueue: `dropship:${rec.supplierCode}`,
        alertSentAtIso: rec.createdAt,
      });
      if (rec.status === 'REPLAYED' && mod.deadLetterStore instanceof InMemoryDeadLetterStore) {
        const stored = mod.deadLetterStore.jobs.get(rec.id);
        if (stored) {
          stored.status = 'REPLAYED';
          stored.replayedAt = rec.replayedAt;
        }
      }
    }
  }

  globalForQueue.__pcTiendaWebQueueSeeded = true;
}

export async function replayDlqViaQueueModule(
  dlqId: string,
  adminActorId: string,
  correlationId: string,
  sandboxDlqJobs: DeadLetterJobRecord[],
) {
  await ensureDlqRecordsInQueueModule(sandboxDlqJobs);
  const mod = getWebQueueModule();
  return mod.dlqService.replayAndReturn(dlqId, adminActorId, { correlationId });
}

export async function syncKillSwitchFlagsToQueueModule(
  patch: {
    dropshippingEnabled?: boolean;
    toggleSupplierCode?: 'CT_INTERNACIONAL' | 'CVA_BACKUP';
    supplierKillSwitch?: boolean;
  },
  actorId: string,
  correlationId: string,
): Promise<void> {
  const mod = getWebQueueModule();
  if (typeof patch.dropshippingEnabled === 'boolean') {
    await mod.killSwitch.setDropshippingEnabled(
      patch.dropshippingEnabled,
      actorId,
      correlationId,
      'Admin dashboard toggle',
    );
  }
  if (patch.toggleSupplierCode && typeof patch.supplierKillSwitch === 'boolean') {
    await mod.killSwitch.setSupplierEnabled(
      patch.toggleSupplierCode,
      !patch.supplierKillSwitch,
      actorId,
      correlationId,
      'Admin supplier kill-switch toggle',
    );
  }
}
