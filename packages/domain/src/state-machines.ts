import {
  type FulfillmentStatus,
  InvalidStateTransitionError,
  type OrderStatus,
  type PaymentStatus,
  type RepairStatus,
} from '@repo/contracts';

export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  DRAFT_CART: ['RESERVED_PENDING_PAYMENT'],
  RESERVED_PENDING_PAYMENT: [
    'EXPIRED_RELEASED',
    'PAYMENT_ACTION_REQUIRED',
    'PAID_VERIFYING_FRAUD',
  ],
  PAYMENT_ACTION_REQUIRED: ['EXPIRED_RELEASED', 'PAID_VERIFYING_FRAUD'],
  EXPIRED_RELEASED: [],
  PAID_VERIFYING_FRAUD: ['MANUAL_FRAUD_REVIEW', 'FULFILLMENT_IN_PROGRESS'],
  MANUAL_FRAUD_REVIEW: ['FULFILLMENT_IN_PROGRESS', 'REFUNDED', 'CANCELLED_REFUNDED'],
  FULFILLMENT_IN_PROGRESS: [
    'PARTIALLY_FULFILLED',
    'COMPLETED',
    'PARTIALLY_REFUNDED',
    'CANCELLED_REFUNDED',
  ],
  PARTIALLY_FULFILLED: ['COMPLETED', 'PARTIALLY_REFUNDED'],
  PARTIALLY_REFUNDED: ['COMPLETED', 'CANCELLED_REFUNDED'],
  COMPLETED: [],
  CANCELLED_REFUNDED: [],
  REFUNDED: [],
};

export const FULFILLMENT_TRANSITIONS: Record<FulfillmentStatus, readonly FulfillmentStatus[]> = {
  PENDING_ROUTING: ['QUEUED_FOR_SUPPLIER', 'PICKING_LOCAL', 'WAITING_BUILD_BENCH'],
  QUEUED_FOR_SUPPLIER: ['SUPPLIER_ACCEPTED', 'SUPPLIER_FAILED_RETRY'],
  SUPPLIER_ACCEPTED: ['IN_TRANSIT', 'DELIVERED'],
  SUPPLIER_FAILED_RETRY: ['QUEUED_FOR_SUPPLIER', 'REROUTING_BACKUP_SUPPLIER'],
  REROUTING_BACKUP_SUPPLIER: ['QUEUED_FOR_SUPPLIER', 'FAILED_REQUIRES_REFUND'],
  FAILED_REQUIRES_REFUND: [],
  PICKING_LOCAL: ['READY_FOR_PICKUP_OR_COURIER'],
  WAITING_BUILD_BENCH: ['READY_FOR_PICKUP_OR_COURIER'],
  READY_FOR_PICKUP_OR_COURIER: ['IN_TRANSIT', 'DELIVERED'],
  IN_TRANSIT: ['DELIVERED'],
  DELIVERED: ['RMA_OPENED'],
  RMA_OPENED: [],
};

export const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  created: ['requires_action', 'authorized', 'captured', 'cancelled', 'failed'],
  requires_action: ['authorized', 'captured', 'cancelled', 'failed'],
  authorized: ['captured', 'cancelled', 'refunded'],
  captured: ['partially_refunded', 'refunded', 'disputed'],
  partially_refunded: ['refunded', 'disputed'],
  refunded: [],
  disputed: ['captured', 'refunded'],
  cancelled: [],
  failed: [],
};

export const REPAIR_TRANSITIONS: Record<RepairStatus, readonly RepairStatus[]> = {
  INTAKE_DRAFT: ['CHECKED_IN'],
  CHECKED_IN: ['DIAGNOSING'],
  DIAGNOSING: ['QUOTED_AWAITING_APPROVAL'],
  QUOTED_AWAITING_APPROVAL: [
    'QUOTED_AWAITING_APPROVAL',
    'WAITING_PARTS',
    'REPAIR_IN_PROGRESS',
    'CANCELLED_RETURN_UNREPAIRED',
  ],
  WAITING_PARTS: ['REPAIR_IN_PROGRESS', 'QUOTED_AWAITING_APPROVAL'],
  REPAIR_IN_PROGRESS: ['QA_STRESS_TESTING', 'QUOTED_AWAITING_APPROVAL'],
  QA_STRESS_TESTING: ['READY_FOR_PAYMENT_AND_PICKUP', 'REPAIR_IN_PROGRESS'],
  READY_FOR_PAYMENT_AND_PICKUP: ['DELIVERED_UNDER_WARRANTY'],
  DELIVERED_UNDER_WARRANTY: [],
  CANCELLED_RETURN_UNREPAIRED: [],
};

function canTransition<T extends string>(
  graph: Record<T, readonly T[]>,
  current: T,
  next: T,
): boolean {
  return graph[current].includes(next);
}

function assertTransition<T extends string>(
  machine: string,
  graph: Record<T, readonly T[]>,
  current: T,
  next: T,
): void {
  const allowed = graph[current];
  if (!allowed.includes(next)) {
    throw new InvalidStateTransitionError(
      `Transición inválida en ${machine}: ${current} -> ${next}`,
      { machine, current, next, allowed },
    );
  }
}

export function canTransitionOrder(current: OrderStatus, next: OrderStatus): boolean {
  return canTransition(ORDER_TRANSITIONS, current, next);
}

export function assertValidOrderTransition(current: OrderStatus, next: OrderStatus): void {
  assertTransition('Order', ORDER_TRANSITIONS, current, next);
}

export function canTransitionFulfillment(
  current: FulfillmentStatus,
  next: FulfillmentStatus,
): boolean {
  return canTransition(FULFILLMENT_TRANSITIONS, current, next);
}

export function assertValidFulfillmentTransition(
  current: FulfillmentStatus,
  next: FulfillmentStatus,
): void {
  assertTransition('FulfillmentOrder', FULFILLMENT_TRANSITIONS, current, next);
}

export function canTransitionPayment(current: PaymentStatus, next: PaymentStatus): boolean {
  return canTransition(PAYMENT_TRANSITIONS, current, next);
}

/**
 * R-PAY-03: Impide que eventos tardíos o fuera de orden sobrescriban estados monetarios finales.
 */
export function assertValidPaymentTransition(current: PaymentStatus, next: PaymentStatus): void {
  assertTransition('Payment', PAYMENT_TRANSITIONS, current, next);
}

export function canTransitionRepair(current: RepairStatus, next: RepairStatus): boolean {
  return canTransition(REPAIR_TRANSITIONS, current, next);
}

export function assertValidRepairTransition(current: RepairStatus, next: RepairStatus): void {
  assertTransition('RepairTicket', REPAIR_TRANSITIONS, current, next);
}

/**
 * R-REP-01: Impide pasar un equipo a CHECKED_IN sin al menos 2 fotos de evidencia y checklist completo.
 */
export function assertRepairIntakeReady(input: {
  photoCount: number;
  checklistComplete: boolean;
}): void {
  if (input.photoCount < 2 || !input.checklistComplete) {
    throw new InvalidStateTransitionError(
      'R-REP-01: El ingreso a taller requiere al menos 2 fotografías y checklist físico completo',
      input,
    );
  }
}

/**
 * R-REP-02: Impide iniciar reparación sin aprobación explícita de la cotización vigente.
 */
export function assertRepairQuoteApproved(input: {
  quoteStatus: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'SUPERSEDED';
  expectedVersion: number;
  actualVersion: number;
}): void {
  if (input.quoteStatus !== 'APPROVED' || input.expectedVersion !== input.actualVersion) {
    throw new InvalidStateTransitionError(
      'R-REP-02: No se puede iniciar la reparación sin aprobación de la cotización vigente',
      input,
    );
  }
}
