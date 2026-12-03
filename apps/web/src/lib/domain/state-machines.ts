import {
  FulfillmentStatus,
  InvalidStateTransitionError,
  OrderStatus,
  PaymentStatus,
  RepairStatus,
} from '../contracts';

const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  DRAFT_CART: ['RESERVED_PENDING_PAYMENT'],
  RESERVED_PENDING_PAYMENT: [
    'EXPIRED_RELEASED',
    'PAYMENT_ACTION_REQUIRED',
    'PAID_VERIFYING_FRAUD',
  ],
  PAYMENT_ACTION_REQUIRED: ['EXPIRED_RELEASED', 'PAID_VERIFYING_FRAUD'],
  EXPIRED_RELEASED: [],
  PAID_VERIFYING_FRAUD: ['MANUAL_FRAUD_REVIEW', 'FULFILLMENT_IN_PROGRESS'],
  MANUAL_FRAUD_REVIEW: ['FULFILLMENT_IN_PROGRESS', 'CANCELLED_REFUNDED'],
  FULFILLMENT_IN_PROGRESS: [
    'PARTIALLY_FULFILLED',
    'PARTIALLY_REFUNDED',
    'COMPLETED',
    'CANCELLED_REFUNDED',
  ],
  PARTIALLY_FULFILLED: ['PARTIALLY_REFUNDED', 'COMPLETED'],
  PARTIALLY_REFUNDED: ['COMPLETED', 'CANCELLED_REFUNDED'],
  COMPLETED: [],
  CANCELLED_REFUNDED: [],
};

const FULFILLMENT_TRANSITIONS: Record<FulfillmentStatus, readonly FulfillmentStatus[]> = {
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

const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  created: ['requires_action', 'authorized', 'captured'],
  requires_action: ['authorized', 'captured'],
  authorized: ['captured', 'refunded'],
  captured: ['partially_refunded', 'refunded', 'disputed'],
  partially_refunded: ['refunded', 'disputed'],
  refunded: [],
  disputed: ['captured', 'refunded'],
};

const REPAIR_TRANSITIONS: Record<RepairStatus, readonly RepairStatus[]> = {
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

function assertTransition<T extends string>(
  machine: string,
  graph: Record<T, readonly T[]>,
  current: T,
  next: T
): void {
  const allowed = graph[current] ?? [];
  if (!allowed.includes(next)) {
    throw new InvalidStateTransitionError(
      `Transición inválida en ${machine}: ${current} -> ${next}`,
      { machine, current, next, allowed }
    );
  }
}

export function assertValidOrderTransition(current: OrderStatus, next: OrderStatus): void {
  assertTransition('Order', ORDER_TRANSITIONS, current, next);
}

export function assertValidFulfillmentTransition(
  current: FulfillmentStatus,
  next: FulfillmentStatus
): void {
  assertTransition('FulfillmentOrder', FULFILLMENT_TRANSITIONS, current, next);
}

export function assertValidPaymentTransition(current: PaymentStatus, next: PaymentStatus): void {
  assertTransition('Payment', PAYMENT_TRANSITIONS, current, next);
}

export function assertValidRepairTransition(current: RepairStatus, next: RepairStatus): void {
  assertTransition('RepairTicket', REPAIR_TRANSITIONS, current, next);
}
