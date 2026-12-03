import crypto from 'node:crypto';
import {
  ValidationError,
  type DeadLetterJobDTO,
  type DeadLetterStatus,
} from '@repo/contracts';
import type { QueueJobEnvelope } from '../contracts/queue-types.js';
import type {
  DeadLetterStorePort,
  QueueBrokerPort,
  QueueLoggerPort,
} from '../ports/queue-ports.js';

export interface DeadLetterServiceDeps {
  deadLetterStore: DeadLetterStorePort;
  queueBroker: QueueBrokerPort;
  logger?: QueueLoggerPort | undefined;
}

export interface ReplayDeadLetterOptions {
  correlationId?: string | undefined;
  maxAttempts?: number | undefined;
}

/**
 * R-OPS-02: Servicio de gestión y replay seguro de Dead Letter Jobs.
 * Garantiza atómicamente que un mismo `dlqId` no pueda re-encolarse dos veces.
 */
export class DeadLetterService {
  constructor(private readonly deps: DeadLetterServiceDeps) {}

  public async listDeadLetters(filter?: {
    status?: DeadLetterStatus | undefined;
    limit?: number | undefined;
  }): Promise<DeadLetterJobDTO[]> {
    return this.deps.deadLetterStore.list(filter);
  }

  public async getDeadLetterById(dlqId: string): Promise<DeadLetterJobDTO | null> {
    return this.deps.deadLetterStore.getById(dlqId);
  }

  public async replayAndReturn(
    dlqId: string,
    adminActorId: string,
    options: ReplayDeadLetterOptions = {},
  ): Promise<DeadLetterJobDTO> {
    if (!dlqId.trim()) {
      throw new ValidationError('dlqId es requerido para replayDeadLetterJob');
    }
    if (!adminActorId.trim()) {
      throw new ValidationError('adminActorId es requerido para replayDeadLetterJob');
    }

    const correlationId = options.correlationId ?? crypto.randomUUID();
    const replayed = await this.deps.deadLetterStore.markReplayedAndAudit(
      dlqId,
      adminActorId,
      correlationId,
    );

    const replayTimestamp = replayed.replayedAt ?? new Date().toISOString();
    const envelope: QueueJobEnvelope = {
      jobId: `replay:${replayed.id}:${Date.now()}`,
      topic: replayed.topic,
      payload: replayed.payload,
      correlationId,
      // Nuevo key de replay para permitir re-ejecución tras arreglo manual,
      // manteniendo la idempotencia aguas abajo (ej. supplier_purchase_attempts).
      idempotencyKey: `replay:${replayed.id}:${replayTimestamp}`,
      outboxEventId: replayed.outboxEventId,
      replayedFromDlqId: replayed.id,
      enqueuedAtIso: new Date().toISOString(),
    };

    await this.deps.queueBroker.enqueue(replayed.topic, envelope, {
      jobId: envelope.jobId,
      maxAttempts: options.maxAttempts,
    });

    this.deps.logger?.info('Job DLQ re-encolado manualmente por operaciones', {
      dlqId: replayed.id,
      topic: replayed.topic,
      adminActorId,
      correlationId,
    });

    return replayed;
  }

  /**
   * Firma exacta obligatoria del Paper Maestro (Módulo 6):
   * `replayDeadLetterJob(dlqId: string, adminActorId: string): Promise<void>`
   */
  public async replayDeadLetterJob(
    dlqId: string,
    adminActorId: string,
    options: ReplayDeadLetterOptions = {},
  ): Promise<void> {
    await this.replayAndReturn(dlqId, adminActorId, options);
  }
}
