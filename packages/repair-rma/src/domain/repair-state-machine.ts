import { InvalidStateTransitionError } from '@repo/contracts';
import {
  REPAIR_TRANSITIONS,
  assertRepairIntakeReady,
  assertRepairQuoteApproved,
  assertValidRepairTransition as assertDomainRepairTransition,
  canTransitionRepair,
} from '@repo/domain';
import {
  InvalidRepairStateTransitionError,
  type RepairStatus,
} from '../contracts/index.js';

export {
  REPAIR_TRANSITIONS,
  assertRepairIntakeReady,
  assertRepairQuoteApproved,
  canTransitionRepair,
};

/**
 * Sección 3.2C del Paper Maestro: Máquina de estados estricta del Taller de Reparaciones
 * delegada a la fuente única de verdad en @repo/domain.
 */
export function assertValidRepairTransition(
  current: RepairStatus,
  next: RepairStatus,
  correlationId?: string,
): void {
  try {
    assertDomainRepairTransition(current, next);
  } catch (err) {
    if (err instanceof InvalidStateTransitionError) {
      throw new InvalidRepairStateTransitionError(
        `Transición de reparación inválida: ${current} -> ${next}`,
        { current, next, ...(err.details ?? {}) },
        correlationId,
      );
    }
    throw err;
  }
}
