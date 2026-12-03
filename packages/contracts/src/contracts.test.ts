import { describe, expect, it } from 'vitest';
import {
  AddressDTOSchema,
  BalancedLedgerTransactionSchema,
  BasisPointsSchema,
  CartItemInputSchema,
  ConflictError,
  CorrelationIdSchema,
  DomainError,
  ErrorResponseDTOSchema,
  ForbiddenError,
  FraudBlockedError,
  IdempotencyKeySchema,
  IncompatibleBuildError,
  InsufficientStockError,
  InvalidMoneyError,
  InvalidOtpError,
  InvalidStateTransitionError,
  KNOWN_SUPPLIER_CODES,
  KillSwitchActiveError,
  LedgerEntryDTOSchema,
  MasterProductDTOSchema,
  MfaRequiredError,
  MoneyAmountSchema,
  MoneyCentsSchema,
  NotFoundError,
  OutboxEventSchema,
  PaymentIntentRequestSchema,
  PcBuildCartInputSchema,
  PrepareCheckoutInputSchema,
  PreparedCheckoutDTOSchema,
  PublicAvailabilityEventSchema,
  RateLimitedError,
  RealtimeEventSchema,
  RepairIntakeInputSchema,
  RepairQuoteDTOSchema,
  RmaClaimInputSchema,
  SignedMoneyCentsSchema,
  SupplierCodeSchema,
  SupplierOfferDTOSchema,
  SupplierUnavailableError,
  UnauthorizedError,
  ValidationError,
  MarginViolationError,
  toHttpStatus,
  type DomainErrorCode,
} from './index.js';

describe('money contracts', () => {
  it('accepts safe integer cents and rejects floats/negatives/unsafe ints', () => {
    expect(MoneyCentsSchema.parse(0)).toBe(0);
    expect(MoneyCentsSchema.parse(159900)).toBe(159900);
    expect(() => MoneyCentsSchema.parse(19.99)).toThrow();
    expect(() => MoneyCentsSchema.parse(-1)).toThrow();
    expect(() => MoneyCentsSchema.parse(Number.MAX_SAFE_INTEGER + 1)).toThrow();

    expect(SignedMoneyCentsSchema.parse(-500)).toBe(-500);
    expect(() => SignedMoneyCentsSchema.parse(12.5)).toThrow();
    expect(() => SignedMoneyCentsSchema.parse(Number.MAX_SAFE_INTEGER + 1)).toThrow();

    expect(MoneyAmountSchema.parse({ amountCents: 100 })).toEqual({
      amountCents: 100,
      currency: 'MXN',
    });

    expect(BasisPointsSchema.parse(1600)).toBe(1600);
    expect(() => BasisPointsSchema.parse(-10)).toThrow();
    expect(() => BasisPointsSchema.parse(100_001)).toThrow();

    expect(CorrelationIdSchema.parse('corr-01941234-5678')).toBe('corr-01941234-5678');
    expect(IdempotencyKeySchema.parse('idem-order-123-1')).toBe('idem-order-123-1');
  });
});

describe('errors contracts', () => {
  it('maps every DomainErrorCode to the expected HTTP status', () => {
    const expected: Record<DomainErrorCode, number> = {
      VALIDATION_ERROR: 400,
      INVALID_MONEY: 400,
      UNAUTHORIZED: 401,
      FORBIDDEN: 403,
      MFA_REQUIRED: 403,
      FRAUD_BLOCKED: 403,
      NOT_FOUND: 404,
      INSUFFICIENT_STOCK: 409,
      INVALID_STATE_TRANSITION: 409,
      CONFLICT: 409,
      INCOMPATIBLE_BUILD: 422,
      MARGIN_VIOLATION: 422,
      INVALID_OTP: 422,
      RATE_LIMITED: 429,
      SUPPLIER_UNAVAILABLE: 503,
      KILL_SWITCH_ACTIVE: 503,
    };

    for (const [code, status] of Object.entries(expected)) {
      expect(toHttpStatus(code as DomainErrorCode)).toBe(status);
    }
  });

  it('constructs DomainError subclasses and serializes ErrorResponseDTO cleanly', () => {
    const baseWithoutExtras = new DomainError('NOT_FOUND', 'No encontrado');
    expect(baseWithoutExtras.statusCode).toBe(404);
    expect(baseWithoutExtras.toJSON()).toEqual({
      code: 'NOT_FOUND',
      message: 'No encontrado',
      statusCode: 404,
    });

    const baseWithExtras = new DomainError(
      'CONFLICT',
      'Conflicto',
      418,
      { id: '1' },
      'corr-12345678',
    );
    expect(baseWithExtras.statusCode).toBe(418);
    expect(
      ErrorResponseDTOSchema.parse(baseWithExtras.toJSON()),
    ).toEqual({
      code: 'CONFLICT',
      message: 'Conflicto',
      statusCode: 418,
      correlationId: 'corr-12345678',
      details: { id: '1' },
    });

    expect(new ValidationError('bad input').statusCode).toBe(400);
    expect(new InvalidMoneyError('bad money').statusCode).toBe(400);
    expect(new UnauthorizedError().statusCode).toBe(401);
    expect(new ForbiddenError().statusCode).toBe(403);
    expect(new MfaRequiredError().statusCode).toBe(403);
    expect(new FraudBlockedError('high risk').statusCode).toBe(403);
    expect(new NotFoundError('missing').statusCode).toBe(404);
    expect(new InsufficientStockError('out of stock').statusCode).toBe(409);
    expect(new InvalidStateTransitionError('bad edge').statusCode).toBe(409);
    expect(new ConflictError('dup').statusCode).toBe(409);
    expect(new IncompatibleBuildError('socket mismatch').statusCode).toBe(422);
    expect(new MarginViolationError('margin').statusCode).toBe(422);
    expect(new InvalidOtpError().statusCode).toBe(422);

    const rateErr = new RateLimitedError('too fast', 45);
    expect(rateErr.statusCode).toBe(429);
    expect(rateErr.retryAfterSeconds).toBe(45);
    expect(new RateLimitedError('default retry').retryAfterSeconds).toBe(60);

    expect(new SupplierUnavailableError('timeout').statusCode).toBe(503);
    const killErr = new KillSwitchActiveError('ct_online');
    expect(killErr.statusCode).toBe(503);
    expect(killErr.message).toContain('ct_online');
  });
});

describe('catalog & checkout contracts', () => {
  it('supports known and extensible supplier codes', () => {
    expect(SupplierCodeSchema.parse(KNOWN_SUPPLIER_CODES.LOCAL)).toBe('local');
    expect(SupplierCodeSchema.parse(KNOWN_SUPPLIER_CODES.CT_ONLINE)).toBe('ct_online');
    expect(SupplierCodeSchema.parse(KNOWN_SUPPLIER_CODES.MOCK_SANDBOX)).toBe('mock_sandbox');
    expect(SupplierCodeSchema.parse('cva_mexico')).toBe('cva_mexico');
    expect(() => SupplierCodeSchema.parse('CT-INVALID')).toThrow();
  });

  it('validates MasterProductDTO, SupplierOfferDTO, and PublicAvailabilityEvent without PII', () => {
    const product = MasterProductDTOSchema.parse({
      id: 'prod-1',
      slug: 'ryzen-7-7800x3d',
      mpn: '100-100000910WOF',
      brand: 'AMD',
      ean: '0730143314930',
      upc: '730143314930',
      satCode: '43201503',
      name: 'AMD Ryzen 7 7800X3D',
      category: 'CPU',
      shortDescription: 'Procesador AM5',
      descriptionSafe: 'Procesador de 8 núcleos',
      specs: { socket: 'AM5', tdpWatts: 120 },
      weightKg: 0.35,
      lengthCm: 12,
      heightCm: 12,
      widthCm: 8,
      warrantyMonths: 36,
      safetyBuffer: 2,
      targetMarginBps: 1200,
      minMarginBps: 600,
      rmaReserveBps: 200,
      isActive: true,
      updatedAt: '2026-12-01T12:00:00.000Z',
    });
    expect(product.category).toBe('CPU');

    const offer = SupplierOfferDTOSchema.parse({
      id: 'off-1',
      supplierId: 'sup-ct',
      supplierCode: 'ct_online',
      supplierSku: 'PROAMD123',
      masterProductId: 'prod-1',
      warehouseCode: '01A',
      costCents: 650000,
      currency: 'MXN',
      exchangeRateUsed: null,
      promoPriceCents: null,
      promoStartsAt: null,
      promoEndsAt: null,
      stockRaw: 8,
      safetyBuffer: 2,
      availableStock: 6,
      estimatedShippingCents: 18000,
      floorPriceCents: 820000,
      recommendedRetailCents: 899900,
      retailCurrency: 'MXN',
      isSellable: true,
      satCode: '43201503',
      lastSyncedAt: '2026-12-01T12:00:00.000Z',
    });
    expect(offer.isCircuitOpen).toBe(false);

    const pub = PublicAvailabilityEventSchema.parse({
      productId: 'prod-1',
      slug: 'ryzen-7-7800x3d',
      availabilityStatus: 'IN_STOCK_DROPSHIP',
      localAvailableQty: 0,
      dropshipAvailableQty: 6,
      displayPriceCents: 899900,
      currency: 'MXN',
      isSellable: true,
      updatedAt: '2026-12-01T12:00:00.000Z',
    });
    expect(pub.currency).toBe('MXN');
  });

  it('preserves leading-zero Mexican postal codes and validates checkout payloads', () => {
    const address = AddressDTOSchema.parse({
      fullName: 'Juan Pérez',
      phone: '5512345678',
      street: 'Av. Reforma',
      extNumber: '222',
      neighborhood: 'Juárez',
      city: 'Cuauhtémoc',
      state: 'CDMX',
      postalCode: '06600',
    });
    expect(address.postalCode).toBe('06600');
    expect(address.countryCode).toBe('MX');
    expect(() =>
      AddressDTOSchema.parse({
        ...address,
        postalCode: '6600',
      }),
    ).toThrow();

    const item = CartItemInputSchema.parse({ productId: 'prod-1', quantity: 1 });
    const pcBuild = PcBuildCartInputSchema.parse({
      components: [{ productId: 'prod-1', name: 'CPU', category: 'CPU', specs: { socket: 'AM5' } }],
    });
    expect(pcBuild.includeAssembly).toBe(false);

    const req = PrepareCheckoutInputSchema.parse({
      items: [item],
      shippingAddress: address,
      gateway: 'stripe',
      paymentMethodKind: 'card',
    });
    expect(req.isPcBuild).toBe(false);

    const prepared = PreparedCheckoutDTOSchema.parse({
      orderId: 'ord-1',
      orderNumber: 'ORD-2026-0001',
      paymentIntentId: 'pi_123',
      clientSecret: 'cs_test_123',
      gateway: 'mercadopago',
      paymentMethodKind: 'spei',
      captureMode: 'automatic',
      reservationExpiresAt: '2026-12-01T12:15:00.000Z',
      splitPlan: {
        groups: [
          {
            groupKey: 'ct_online:01A',
            sourceType: 'DROPSHIP',
            supplierCode: 'ct_online',
            warehouseCode: '01A',
            warehouseLabel: 'CDMX',
            shippingCostCents: 18000,
            etaLabel: '2-3 días',
            items: [
              {
                productId: 'prod-1',
                mpn: '100-100000910WOF',
                productName: 'Ryzen 7 7800X3D',
                quantity: 1,
                unitRetailCents: 899900,
                lineTotalCents: 899900,
                taxIncludedCents: 124124,
              },
            ],
          },
        ],
        subtotalExTaxCents: 775776,
        taxIncludedTotalCents: 124124,
        shippingTotalCents: 18000,
        grandTotalCents: 917900,
        currency: 'MXN',
      },
      offlineInstructions: {
        kind: 'spei',
        referenceCode: 'REF123',
        clabe: '646180110400000000',
        expiresAt: '2026-12-02T12:00:00.000Z',
        warning: 'El pedido al mayorista se envía tras acreditar transferencia.',
      },
    });
    expect(prepared.splitPlan.currency).toBe('MXN');
  });
});

describe('payments, repair & events contracts', () => {
  it('enforces balanced double-entry ledger transactions and rejects imbalanced ones', () => {
    const valid = BalancedLedgerTransactionSchema.parse({
      referenceType: 'ORDER_CAPTURED',
      referenceId: 'ord-1',
      currency: 'MXN',
      entries: [
        { accountCode: 'CASH_CLEARING', direction: 'DEBIT', amountCents: 11600 },
        { accountCode: 'REVENUE_HARDWARE', direction: 'CREDIT', amountCents: 10000 },
        { accountCode: 'TAX_PAYABLE_IVA', direction: 'CREDIT', amountCents: 1600 },
      ],
    });
    expect(valid.entries).toHaveLength(3);

    expect(
      LedgerEntryDTOSchema.parse({
        referenceType: 'ORDER_CAPTURED',
        referenceId: 'ord-1',
        accountCode: 'CASH_CLEARING',
        direction: 'DEBIT',
        amountCents: 11600,
        currency: 'MXN',
      }).amountCents,
    ).toBe(11600);
    expect(() =>
      LedgerEntryDTOSchema.parse({
        referenceType: 'ORDER_CAPTURED',
        referenceId: 'ord-1',
        accountCode: 'CASH_CLEARING',
        direction: 'DEBIT',
        amountCents: 0,
        currency: 'MXN',
      }),
    ).toThrow();

    expect(() =>
      BalancedLedgerTransactionSchema.parse({
        referenceType: 'ORDER_CAPTURED',
        referenceId: 'ord-1',
        currency: 'MXN',
        entries: [
          { accountCode: 'CASH_CLEARING', direction: 'DEBIT', amountCents: 11600 },
          { accountCode: 'REVENUE_HARDWARE', direction: 'CREDIT', amountCents: 11500 },
        ],
      }),
    ).toThrow();

    const pi = PaymentIntentRequestSchema.parse({
      orderId: 'ord-1',
      userId: 'usr-1',
      gateway: 'stripe',
      paymentMethodKind: 'card',
      captureMode: 'manual',
      correlationId: 'corr-12345678',
      idempotencyKey: 'idem-ord-1-attempt-1',
    });
    expect(pi.captureMode).toBe('manual');
  });

  it('validates repair intake (min 2 photos), quotes, and RMA links', () => {
    const validHash = 'a'.repeat(64);
    expect(() =>
      RepairIntakeInputSchema.parse({
        customerId: 'usr-1',
        deviceType: 'LAPTOP',
        deviceModel: 'ASUS ROG',
        reportedIssue: 'No da video',
        capturedSerials: ['SN12345'],
        checklist: [{ item: 'Cargador incluido', passed: true }],
        photos: [
          {
            id: 'ph-1',
            storagePath: 'intake/1.jpg',
            label: 'Tapa',
            sha256Hash: validHash,
            capturedAt: '2026-12-01T12:00:00.000Z',
          },
        ],
      }),
    ).toThrow();

    const intake = RepairIntakeInputSchema.parse({
      customerId: 'usr-1',
      deviceType: 'LAPTOP',
      deviceModel: 'ASUS ROG',
      reportedIssue: 'No da video',
      capturedSerials: ['SN12345'],
      checklist: [{ item: 'Cargador incluido', passed: true }],
      photos: [
        {
          id: 'ph-1',
          storagePath: 'intake/1.jpg',
          label: 'Tapa',
          sha256Hash: validHash,
          capturedAt: '2026-12-01T12:00:00.000Z',
        },
        {
          id: 'ph-2',
          storagePath: 'intake/2.jpg',
          label: 'Base',
          sha256Hash: validHash,
          capturedAt: '2026-12-01T12:01:00.000Z',
        },
      ],
    });
    expect(intake.photos).toHaveLength(2);

    const quote = RepairQuoteDTOSchema.parse({
      id: 'q-1',
      ticketId: 't-1',
      version: 1,
      status: 'PENDING_APPROVAL',
      lines: [
        {
          id: 'ql-1',
          lineType: 'LABOR',
          description: 'Mantenimiento preventivo',
          productId: null,
          quantity: 1,
          unitPriceCents: 80000,
          taxIncludedCents: 11035,
          lineTotalCents: 80000,
          warrantyDays: 90,
        },
      ],
      partsSubtotalExTaxCents: 0,
      laborSubtotalExTaxCents: 68965,
      taxIncludedTotalCents: 11035,
      totalCents: 80000,
      currency: 'MXN',
      createdByTechnicianId: 'tech-1',
      approvedAt: null,
      createdAt: '2026-12-01T12:05:00.000Z',
    });
    expect(quote.totalCents).toBe(80000);

    expect(() =>
      RmaClaimInputSchema.parse({
        fulfillmentItemId: null,
        repairTicketId: null,
        serialNumber: 'SN99999',
        claimScope: 'SUPPLIER_DOA',
        reason: 'Artifacting en pantalla',
      }),
    ).toThrow();

    const rma = RmaClaimInputSchema.parse({
      fulfillmentItemId: 'fi-1',
      repairTicketId: null,
      serialNumber: 'SN99999',
      claimScope: 'SUPPLIER_DOA',
      reason: 'Artifacting en pantalla',
    });
    expect(rma.claimScope).toBe('SUPPLIER_DOA');
  });

  it('validates OutboxEvent and RealtimeEvent discriminated unions', () => {
    const outbox = OutboxEventSchema.parse({
      topic: 'ORDER_PAID_DISPATCH',
      orderId: 'ord-1',
      correlationId: 'corr-12345678',
    });
    expect(outbox.topic).toBe('ORDER_PAID_DISPATCH');

    const retryEvt = OutboxEventSchema.parse({
      topic: 'FULFILLMENT_RETRY_DISPATCH',
      fulfillmentOrderId: 'fo-1',
      attempt: 2,
      reason: 'HTTP 503',
      correlationId: 'corr-12345678',
    });
    expect(retryEvt.topic).toBe('FULFILLMENT_RETRY_DISPATCH');

    const circuitEvt = OutboxEventSchema.parse({
      topic: 'SUPPLIER_CIRCUIT_OPENED',
      supplierId: 'ct_online',
      reason: 'Error rate > 15%',
      correlationId: 'corr-12345678',
    });
    expect(circuitEvt.topic).toBe('SUPPLIER_CIRCUIT_OPENED');

    const rt = RealtimeEventSchema.parse({
      type: 'ORDER_STATUS_UPDATED',
      channel: 'private:order:ord-1',
      payload: {
        orderId: 'ord-1',
        orderStatus: 'FULFILLMENT_IN_PROGRESS',
        fulfillmentUpdates: [
          {
            fulfillmentId: 'ff-1',
            status: 'SUPPLIER_ACCEPTED',
            trackingNumber: null,
          },
        ],
        updatedAt: '2026-12-01T12:10:00.000Z',
      },
    });
    expect(rt.channel).toBe('private:order:ord-1');

    expect(() =>
      RealtimeEventSchema.parse({
        type: 'ORDER_STATUS_UPDATED',
        channel: 'public:orders',
        payload: {
          orderId: 'ord-1',
          orderStatus: 'FULFILLMENT_IN_PROGRESS',
          fulfillmentUpdates: [],
          updatedAt: '2026-12-01T12:10:00.000Z',
        },
      }),
    ).toThrow();
  });
});
