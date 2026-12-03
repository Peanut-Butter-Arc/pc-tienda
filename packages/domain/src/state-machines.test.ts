import { InvalidStateTransitionError } from '@repo/contracts';
import { describe, expect, it } from 'vitest';
import {
  assertRepairIntakeReady,
  assertRepairQuoteApproved,
  assertValidFulfillmentTransition,
  assertValidOrderTransition,
  assertValidPaymentTransition,
  assertValidRepairTransition,
  canTransitionFulfillment,
  canTransitionOrder,
  canTransitionPayment,
  canTransitionRepair,
} from './index.js';

describe('state-machines', () => {
  it('validates Order transitions cleanly', () => {
    expect(canTransitionOrder('DRAFT_CART', 'RESERVED_PENDING_PAYMENT')).toBe(true);
    expect(canTransitionOrder('COMPLETED', 'DRAFT_CART')).toBe(false);

    expect(() =>
      assertValidOrderTransition('RESERVED_PENDING_PAYMENT', 'PAID_VERIFYING_FRAUD'),
    ).not.toThrow();
    expect(() =>
      assertValidOrderTransition('MANUAL_FRAUD_REVIEW', 'REFUNDED'),
    ).not.toThrow();
    expect(() =>
      assertValidOrderTransition('EXPIRED_RELEASED', 'FULFILLMENT_IN_PROGRESS'),
    ).toThrow(InvalidStateTransitionError);
  });

  it('validates FulfillmentOrder transitions cleanly', () => {
    expect(canTransitionFulfillment('PENDING_ROUTING', 'QUEUED_FOR_SUPPLIER')).toBe(true);
    expect(canTransitionFulfillment('RMA_OPENED', 'DELIVERED')).toBe(false);

    expect(() =>
      assertValidFulfillmentTransition('QUEUED_FOR_SUPPLIER', 'SUPPLIER_ACCEPTED'),
    ).not.toThrow();
    expect(() =>
      assertValidFulfillmentTransition('DELIVERED', 'QUEUED_FOR_SUPPLIER'),
    ).toThrow(InvalidStateTransitionError);
  });

  it('enforces R-PAY-03 monotonic Payment transitions', () => {
    expect(canTransitionPayment('created', 'captured')).toBe(true);
    expect(canTransitionPayment('captured', 'created')).toBe(false);

    expect(() => assertValidPaymentTransition('authorized', 'captured')).not.toThrow();
    expect(() => assertValidPaymentTransition('captured', 'requires_action')).toThrow(
      InvalidStateTransitionError,
    );
    expect(() => assertValidPaymentTransition('refunded', 'captured')).toThrow(
      InvalidStateTransitionError,
    );
  });

  it('validates RepairTicket transitions and R-REP-01 / R-REP-02 guards', () => {
    expect(canTransitionRepair('INTAKE_DRAFT', 'CHECKED_IN')).toBe(true);
    expect(canTransitionRepair('DIAGNOSING', 'REPAIR_IN_PROGRESS')).toBe(false);

    expect(() =>
      assertValidRepairTransition('QUOTED_AWAITING_APPROVAL', 'WAITING_PARTS'),
    ).not.toThrow();
    expect(() =>
      assertValidRepairTransition('QUOTED_AWAITING_APPROVAL', 'QUOTED_AWAITING_APPROVAL'),
    ).not.toThrow();
    expect(() =>
      assertValidRepairTransition('QA_STRESS_TESTING', 'REPAIR_IN_PROGRESS'),
    ).not.toThrow();
    expect(() =>
      assertValidRepairTransition('REPAIR_IN_PROGRESS', 'QUOTED_AWAITING_APPROVAL'),
    ).not.toThrow();
    expect(() =>
      assertValidRepairTransition('DIAGNOSING', 'REPAIR_IN_PROGRESS'),
    ).toThrow(InvalidStateTransitionError);

    expect(() =>
      assertRepairIntakeReady({ photoCount: 2, checklistComplete: true }),
    ).not.toThrow();
    expect(() =>
      assertRepairIntakeReady({ photoCount: 1, checklistComplete: true }),
    ).toThrow(InvalidStateTransitionError);
    expect(() =>
      assertRepairIntakeReady({ photoCount: 3, checklistComplete: false }),
    ).toThrow(InvalidStateTransitionError);

    expect(() =>
      assertRepairQuoteApproved({
        quoteStatus: 'APPROVED',
        expectedVersion: 2,
        actualVersion: 2,
      }),
    ).not.toThrow();
    expect(() =>
      assertRepairQuoteApproved({
        quoteStatus: 'PENDING_APPROVAL',
        expectedVersion: 1,
        actualVersion: 1,
      }),
    ).toThrow(InvalidStateTransitionError);
    expect(() =>
      assertRepairQuoteApproved({
        quoteStatus: 'APPROVED',
        expectedVersion: 2,
        actualVersion: 1,
      }),
    ).toThrow(InvalidStateTransitionError);
  });
});
