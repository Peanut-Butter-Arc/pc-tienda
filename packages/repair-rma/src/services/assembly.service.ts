import crypto from 'node:crypto';
import { sanitizeExternalSupplierHtml } from '@repo/security';
import {
  IncompatiblePcBuildError,
  QaStressTestResultSchema,
  RepairDomainError,
  type PcBuildComponentInput,
  type QaStressTestResult,
  type WorkshopAssemblyJobDTO,
} from '../contracts/index.js';
import { validateWorkshopPcBuild } from '../domain/pc-build-assembly.js';
import type {
  RepairAuditPort,
  WorkshopAssemblyRepository,
} from '../ports/repair-ports.js';
import type { SerialTrackingService } from './serials.service.js';

export interface WorkshopAssemblyServiceDeps {
  assemblyRepo: WorkshopAssemblyRepository;
  serialService: SerialTrackingService;
  audit: RepairAuditPort;
  now?: (() => Date) | undefined;
}

/**
 * Flujo B + Sección 3.2B (WAITING_BUILD_BENCH -> READY_FOR_PICKUP_OR_COURIER):
 * Ensamblaje de PCs a medida en banco antiestático de taller, validación de compatibilidad
 * con @repo/domain, registro de seriales instalados y QA térmico/voltaje.
 */
export class WorkshopAssemblyService {
  private readonly now: () => Date;

  constructor(private readonly deps: WorkshopAssemblyServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  public async createAssemblyJob(input: {
    fulfillmentOrderId: string;
    orderId: string;
    components: PcBuildComponentInput[];
    technicianId?: string | null | undefined;
    correlationId?: string | undefined;
  }): Promise<WorkshopAssemblyJobDTO> {
    const correlationId = input.correlationId ?? crypto.randomUUID();
    const report = validateWorkshopPcBuild(input.components);
    if (!report.compatible) {
      throw new IncompatiblePcBuildError(
        report.blockers.map((b) => b.message).join('; '),
        { blockers: report.blockers },
        correlationId,
      );
    }

    const nowIso = this.now().toISOString();
    const job: WorkshopAssemblyJobDTO = {
      id: crypto.randomUUID(),
      fulfillmentOrderId: input.fulfillmentOrderId,
      orderId: input.orderId,
      assignedTechnicianId: input.technicianId ?? null,
      status: input.technicianId ? 'ASSEMBLING' : 'QUEUED',
      componentProductIds: input.components.map((c) => c.productId),
      estimatedPeakWattage: report.estimatedPeakWattage,
      recommendedPsuWattage: report.recommendedPsuWattage,
      qaResult: null,
      assembledSerials: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.deps.assemblyRepo.createJob(job);
    await this.deps.audit.writeAuditLog({
      actorId: input.technicianId ?? 'system:assembly',
      actorRole: 'technician',
      action: 'WORKSHOP_ASSEMBLY_JOB_CREATED',
      entityType: 'WORKSHOP_ASSEMBLY',
      entityId: job.id,
      before: null,
      after: {
        fulfillmentOrderId: job.fulfillmentOrderId,
        status: job.status,
        componentCount: job.componentProductIds.length,
        estimatedPeakWattage: job.estimatedPeakWattage,
      },
      correlationId,
    });

    return job;
  }

  public async completeAssemblyAndQa(input: {
    jobId: string;
    fulfillmentItemId: string;
    componentSerials: string[];
    qaResult: QaStressTestResult;
    technicianId: string;
    correlationId?: string | undefined;
  }): Promise<WorkshopAssemblyJobDTO> {
    const correlationId = input.correlationId ?? crypto.randomUUID();
    const job = await this.deps.assemblyRepo.getJobById(input.jobId);
    if (!job) {
      throw new RepairDomainError(
        'ASSEMBLY_JOB_NOT_FOUND',
        `Orden de armado en taller no encontrada: ${input.jobId}`,
        404,
        { jobId: input.jobId },
        correlationId,
      );
    }

    const qa = QaStressTestResultSchema.parse({
      ...input.qaResult,
      ...(input.qaResult.notes !== undefined
        ? { notes: sanitizeExternalSupplierHtml(input.qaResult.notes) }
        : {}),
    });

    if (input.componentSerials.length > 0) {
      await this.deps.serialService.registerDispatchedSerials(
        input.fulfillmentItemId,
        input.componentSerials,
        input.technicianId,
        {
          sourceType: 'WORKSHOP_INSTALLED',
          warrantyDays: 365,
          correlationId,
        },
      );
    }

    const prevStatus = job.status;
    job.assignedTechnicianId = input.technicianId;
    job.assembledSerials = [...new Set([...job.assembledSerials, ...input.componentSerials.map((s) => s.trim())])];
    job.qaResult = qa;
    job.status =
      qa.passed && qa.voltageRailsStable ? 'READY_FOR_PICKUP_OR_COURIER' : 'ASSEMBLING';
    job.updatedAt = this.now().toISOString();

    await this.deps.assemblyRepo.updateJob(job);
    if (job.status === 'READY_FOR_PICKUP_OR_COURIER' && this.deps.assemblyRepo.markFulfillmentReadyForPickup) {
      await this.deps.assemblyRepo.markFulfillmentReadyForPickup(job.fulfillmentOrderId);
    }

    await this.deps.audit.writeAuditLog({
      actorId: input.technicianId,
      actorRole: 'technician',
      action:
        job.status === 'READY_FOR_PICKUP_OR_COURIER'
          ? 'WORKSHOP_ASSEMBLY_QA_PASSED'
          : 'WORKSHOP_ASSEMBLY_QA_FAILED',
      entityType: 'WORKSHOP_ASSEMBLY',
      entityId: job.id,
      before: { status: prevStatus },
      after: {
        status: job.status,
        assembledSerials: job.assembledSerials,
        qa,
      },
      correlationId,
    });

    return job;
  }
}
