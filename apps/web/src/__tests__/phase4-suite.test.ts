import { beforeEach, describe, expect, it } from 'vitest';
import {
  DomainError,
  InsufficientStockError,
  MarginViolationError,
  PublicAvailabilityEventSchema,
  RealtimeEvent,
} from '@/lib/contracts';
import {
  applyBasisPoints,
  assertValidOrderTransition,
  calculateSafeRetailPrice,
  toMoneyCents,
  validatePcBuildCompatibility,
} from '@/lib/domain';
import { realtimeBus } from '@/lib/sandbox/realtime-bus';
import {
  assertStaffSessionWithMFA as requireStaffWithMFA,
  DomainError as SecurityDomainError,
  sanitizeExternalSupplierHtml,
  signSessionToken,
  signWebhookPayload,
  verifyHmacWebhookSafe as verifyHmacWebhook,
  verifySessionToken,
  type SessionUser,
} from '@repo/security';
import { bffClient } from '@/lib/bff-client';
import { resetSandboxStateForTests, sandboxStore } from '@/lib/sandbox/store';

const CUSTOMER_A: SessionUser = {
  userId: 'usr_cliente_a',
  displayName: 'Carlos M.',
  email: 'carlos@ejemplo.mx',
  appMetadata: { role: 'customer' },
  aal: 'aal1',
  exp: Math.floor(Date.now() / 1000) + 3600,
};

const CUSTOMER_B: SessionUser = {
  userId: 'usr_cliente_b',
  displayName: 'Ana L.',
  email: 'ana@ejemplo.mx',
  appMetadata: { role: 'customer' },
  aal: 'aal1',
  exp: Math.floor(Date.now() / 1000) + 3600,
};

const STAFF_NO_MFA: SessionUser = {
  userId: 'usr_staff_nomfa',
  displayName: 'Tech Sin MFA',
  email: 'nomfa@pctienda.mx',
  appMetadata: { role: 'technician' },
  aal: 'aal1',
  exp: Math.floor(Date.now() / 1000) + 3600,
};

const ADMIN_MFA: SessionUser = {
  userId: 'usr_admin_1',
  displayName: 'Admin MFA',
  email: 'admin@pctienda.mx',
  appMetadata: { role: 'admin' },
  aal: 'aal2',
  exp: Math.floor(Date.now() / 1000) + 3600,
};

const VALID_ADDRESS = {
  fullName: 'Carlos Mendoza',
  phone: '5512345678',
  street: 'Av. Universidad',
  extNumber: '1200',
  neighborhood: 'Del Valle',
  city: 'Benito Juárez',
  state: 'CDMX',
  postalCode: '03100',
};

describe('Fase 4 — Suite de Integridad, Concurrencia, Seguridad y Dominio', () => {
  beforeEach(() => {
    resetSandboxStateForTests();
  });

  it('R-ARCH-01 & R-DROP-02: bloquea floats y detecta margen por debajo del piso de seguridad', () => {
    expect(() => toMoneyCents(19.99)).toThrow(DomainError);
    expect(() => toMoneyCents(-50)).toThrow(DomainError);

    expect(applyBasisPoints(toMoneyCents(10000), 1600)).toBe(1600);

    const safe = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(100000),
      estimatedShippingCents: toMoneyCents(15000),
      paymentFeeBps: 360,
      paymentFixedFeeCents: toMoneyCents(300),
      taxBps: 1600,
      rmaReserveBps: 200,
      targetMarginBps: 1400,
      minMarginBps: 800,
    });
    expect(safe.isSellable).toBe(true);

    const unsafe = calculateSafeRetailPrice({
      supplierCostCents: toMoneyCents(100000),
      estimatedShippingCents: toMoneyCents(15000),
      paymentFeeBps: 360,
      paymentFixedFeeCents: toMoneyCents(300),
      taxBps: 1600,
      rmaReserveBps: 200,
      targetMarginBps: 1400,
      minMarginBps: 800,
      competitorPriceCents: toMoneyCents(90000),
    });
    expect(unsafe.isSellable).toBe(false);
  });

  it('R-DROP-05: valida compatibilidad determinista de PC Builder (bloqueadores y build válido)', async () => {
    const invalid = await sandboxStore.validatePcBuild(
      [
        'prod_cpu_7800x3d', // AM5
        'prod_mb_b550_msi', // AM4 + DDR4
        'prod_ram_ddr5_32', // DDR5
        'prod_gpu_4090', // 358mm, 450W TDP
        'prod_psu_450w', // 450W < pico
        'prod_case_q300l', // max GPU 300mm, max cooler 159mm
        'prod_cooler_nhd15', // 165mm
      ],
      false
    );
    expect(invalid.report.compatible).toBe(false);
    const codes = invalid.report.blockers.map((b) => b.code);
    expect(codes).toContain('CPU_MOTHERBOARD_SOCKET_MISMATCH');
    expect(codes).toContain('RAM_GENERATION_MISMATCH');
    expect(codes).toContain('GPU_LENGTH_EXCEEDS_CASE');
    expect(codes).toContain('COOLER_HEIGHT_EXCEEDS_CASE');
    expect(codes).toContain('PSU_INSUFFICIENT_WATTAGE');

    const valid = await sandboxStore.validatePcBuild(
      [
        'prod_cpu_7800x3d',
        'prod_mb_b650_tuf',
        'prod_ram_ddr5_32',
        'prod_gpu_4070s',
        'prod_ssd_990pro',
        'prod_psu_850w',
        'prod_case_h5',
        'prod_cooler_pa120',
      ],
      true
    );
    expect(valid.report.compatible).toBe(true);
    expect(valid.report.blockers).toHaveLength(0);
  });

  it('test:concurrency (R-DB-01 & R-DB-02): 50 peticiones concurrentes sobre stock_on_hand=3 dejan exactamente 3 reservas y 47 INSUFFICIENT_STOCK', async () => {
    // Apagar dropshipping para probar límite físico exacto en bodega local
    await sandboxStore.updateSupplierOrRuntimeFlags(
      { dropshippingEnabled: false },
      ADMIN_MFA,
      'test-conc-1'
    );

    // prod_case_h5 tiene localStockOnHand = 3
    const attempts = Array.from({ length: 50 }, (_, idx) =>
      sandboxStore.prepareCheckout(
        {
          items: [{ productId: 'prod_case_h5', quantity: 1 }],
          shippingAddress: VALID_ADDRESS,
          gateway: 'stripe',
          paymentMethodKind: 'card',
          isPcBuild: false,
          includeAssembly: false,
          billingSameAsShipping: true,
        },
        { ...CUSTOMER_A, userId: `usr_conc_${idx}` },
        `corr-conc-${idx}`
      )
    );

    const results = await Promise.allSettled(attempts);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(3);
    expect(rejected).toHaveLength(47);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(InsufficientStockError);
    }

    const updatedCase = await sandboxStore.getProductBySlug('nzxt-h5-flow-atx-blanco');
    expect(updatedCase?.localStockReserved).toBe(3);
    expect(updatedCase?.localAvailableQty).toBe(0);
  });

  it('test:webhooks (R-PAY-01, R-PAY-02, R-PAY-04, R-SEC-04): firma alterada, replay > 5m y 5 webhooks paralelos idempotentes', async () => {
    const prepared = await sandboxStore.prepareCheckout(
      {
        items: [{ productId: 'prod_cpu_7800x3d', quantity: 1 }],
        shippingAddress: VALID_ADDRESS,
        gateway: 'stripe',
        paymentMethodKind: 'card',
        isPcBuild: false,
        includeAssembly: false,
        billingSameAsShipping: true,
      },
      CUSTOMER_A,
      'corr-wh-1'
    );

    const payloadObj = {
      provider: 'stripe' as const,
      providerEventId: 'evt_parallel_test_001',
      eventType: 'payment_intent.succeeded' as const,
      orderId: prepared.orderId,
      amountCents: prepared.splitPlan.grandTotalCents,
      currency: 'MXN' as const,
      occurredAtUnix: Math.floor(Date.now() / 1000),
    };
    const rawBuf = Buffer.from(JSON.stringify(payloadObj), 'utf8');

    // Firma alterada -> rechazada
    const tampered = verifyHmacWebhook({
      rawBody: rawBuf,
      signatureHeader: `t=${Math.floor(Date.now() / 1000)},v1=deadbeef`,
    });
    expect(tampered.valid).toBe(false);

    // Timestamp de hace 10 minutos -> rechazado por anti-replay
    const oldTs = Math.floor(Date.now() / 1000) - 600;
    const oldSig = signWebhookPayload(rawBuf, undefined, oldTs);
    const replayOld = verifyHmacWebhook({ rawBody: rawBuf, signatureHeader: oldSig });
    expect(replayOld.valid).toBe(false);

    // Firma válida -> procesada exactamente 1 vez entre 5 paralelas
    const validSig = signWebhookPayload(rawBuf);
    expect(verifyHmacWebhook({ rawBody: rawBuf, signatureHeader: validSig }).valid).toBe(true);

    const parallelCalls = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        sandboxStore.processVerifiedPaymentWebhook(payloadObj, `corr-par-${i}`)
      )
    );

    const firstProcesses = parallelCalls.filter((r) => !r.alreadyProcessed);
    const duplicateIgnores = parallelCalls.filter((r) => r.alreadyProcessed);
    expect(firstProcesses).toHaveLength(1);
    expect(duplicateIgnores).toHaveLength(4);

    // Validar que los asientos contables del pago suman cero (DEBIT == CREDIT)
    const adminData = await sandboxStore.listAdminOrders();
    const orderEntries = adminData.ledgerEntries.filter((e) => e.referenceId === prepared.orderId);
    const debits = orderEntries
      .filter((e) => e.direction === 'DEBIT')
      .reduce((acc, e) => acc + e.amountCents, 0);
    const credits = orderEntries
      .filter((e) => e.direction === 'CREDIT')
      .reduce((acc, e) => acc + e.amountCents, 0);
    expect(debits).toBe(credits);
    expect(debits).toBe(prepared.splitPlan.grandTotalCents);

    // Máquina de estados monotónica: no puede volver atrás
    expect(() =>
      assertValidOrderTransition('FULFILLMENT_IN_PROGRESS', 'RESERVED_PENDING_PAYMENT')
    ).toThrow(DomainError);
  });

  it('test:security (R-SEC-02, R-SEC-06, R-SEC-07, R-DB-04): bloquea acceso cruzado, exige MFA aal2, sanitiza XSS y emite Realtime zero-PII', async () => {
    // 1. Cliente A no puede ver orden de Cliente B
    await expect(
      sandboxStore.getOrderWithFulfillments('ord_demo_105', CUSTOMER_A)
    ).rejects.toMatchObject({ statusCode: 403 });

    // 2. Cliente A no puede ver ticket de Cliente B
    await expect(
      sandboxStore.getRepairTicket('tkt_rep_8842', CUSTOMER_A)
    ).rejects.toMatchObject({ statusCode: 403 });

    // 3. Cliente ni técnico sin MFA pueden entrar a Admin
    expect(() => requireStaffWithMFA(CUSTOMER_A, ['admin'])).toThrow(SecurityDomainError);
    expect(() => requireStaffWithMFA(STAFF_NO_MFA, ['technician', 'admin'])).toThrow(SecurityDomainError);
    expect(requireStaffWithMFA(ADMIN_MFA, ['admin']).userId).toBe('usr_admin_1');

    // 4. Token de sesión alterado es rechazado
    const signed = signSessionToken({
      userId: CUSTOMER_B.userId,
      displayName: CUSTOMER_B.displayName,
      email: CUSTOMER_B.email,
      appMetadata: { role: 'customer' },
      aal: 'aal1',
    });
    expect(verifySessionToken(signed)?.userId).toBe('usr_cliente_b');
    expect(verifySessionToken(`${signed}tamper`)).toBeNull();

    // 5. Sanitización XSS en feeds/descripciones
    const clean = sanitizeExternalSupplierHtml(
      'Tarjeta Madre <script>alert(1)</script><img src=x onerror="steal()">'
    );
    expect(clean).not.toContain('<script>');
    expect(clean).not.toContain('onerror=');

    // 6. Realtime público (public:catalog) emite evento sin PII
    const receivedEvents: RealtimeEvent[] = [];
    const unsub = realtimeBus.subscribe('public:catalog', (evt) => receivedEvents.push(evt));
    await sandboxStore.adjustLocalStock('prod_gpu_4070s', 1, ADMIN_MFA, 'corr-rt-1');
    unsub();

    expect(receivedEvents).toHaveLength(1);
    const payload = receivedEvents[0]!.payload;
    expect(PublicAvailabilityEventSchema.safeParse(payload).success).toBe(true);
    expect(Object.keys(payload)).not.toContain('email');
    expect(Object.keys(payload)).not.toContain('customerId');
  });

  it('R-REP-01, R-REP-02, R-REP-05 & R-DROP-04: fotos obligatorias en taller, aprobación OTP y bloqueo por subida de precio', async () => {
    // Crear cita nueva -> requiere >= 2 fotos para CHECKED_IN
    const appt = await sandboxStore.createRepairAppointment(
      {
        deviceType: 'DESKTOP_PC',
        deviceModel: 'PC Gamer Custom RTX',
        reportedIssue: 'Reinicio bajo carga en juegos',
        capturedSerials: ['SN-TEST-1'],
      },
      CUSTOMER_A,
      'corr-rep-1'
    );

    await expect(
      sandboxStore.checkInRepairDevice(
        {
          ticketId: appt.id,
          photosCount: 1,
          serials: ['SN-TEST-1'],
          technicianName: 'Ing. Sofía',
        },
        ADMIN_MFA,
        'corr-rep-2'
      )
    ).rejects.toMatchObject({ statusCode: 422 });

    await sandboxStore.checkInRepairDevice(
      {
        ticketId: appt.id,
        photosCount: 2,
        serials: ['SN-TEST-1'],
        technicianName: 'Ing. Sofía',
      },
      ADMIN_MFA,
      'corr-rep-3'
    );

    // No se puede saltar a REPAIR_IN_PROGRESS sin cotización aprobada
    await expect(
      sandboxStore.advanceRepairTicket(
        { ticketId: appt.id, nextStatus: 'REPAIR_IN_PROGRESS', note: 'Salto' },
        ADMIN_MFA,
        'corr-rep-4'
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    // Aprobación OTP inválida vs válida en REP-8841
    await expect(
      sandboxStore.approveRepairQuote(
        'tkt_rep_8841',
        { quoteId: 'qte_8841_v1', otpCode: '000000', decision: 'APPROVE' },
        CUSTOMER_A,
        'corr-rep-5'
      )
    ).rejects.toMatchObject({ statusCode: 422 });

    const approved = await sandboxStore.approveRepairQuote(
      'tkt_rep_8841',
      { quoteId: 'qte_8841_v1', otpCode: '482910', decision: 'APPROVE' },
      CUSTOMER_A,
      'corr-rep-6'
    );
    expect(approved.status).toBe('WAITING_PARTS');
    expect(approved.linkedFulfillmentOrderId).toBeTruthy();

    // R-DROP-04: subida súbita de costo (+25%) aborta checkout de producto dropship antes de cobrar
    await sandboxStore.updateSupplierOrRuntimeFlags(
      { simulatePriceSpikePct: 25 },
      ADMIN_MFA,
      'corr-spike-1'
    );

    await expect(
      sandboxStore.prepareCheckout(
        {
          items: [{ productId: 'prod_gpu_4090', quantity: 1 }],
          shippingAddress: VALID_ADDRESS,
          gateway: 'stripe',
          paymentMethodKind: 'card',
          isPcBuild: false,
          includeAssembly: false,
          billingSameAsShipping: true,
        },
        CUSTOMER_A,
        'corr-spike-2'
      )
    ).rejects.toBeInstanceOf(MarginViolationError);
  });

  it('Módulo 6 en apps/web: replay DLQ auditable sin doble replay y KillSwitch sincronizado (< 5s TTL)', async () => {
    const replayed = await sandboxStore.replayDlqJob('dlq_ct_0098', ADMIN_MFA, 'corr-dlq-web-1');
    expect(replayed.status).toBe('REPLAYED');
    expect(replayed.replayedAt).toBeTruthy();

    // Segundo replay del mismo job debe rechazarse (409 Conflict)
    await expect(
      sandboxStore.replayDlqJob('dlq_ct_0098', ADMIN_MFA, 'corr-dlq-web-2')
    ).rejects.toMatchObject({ statusCode: 409 });

    await sandboxStore.updateSupplierOrRuntimeFlags(
      { dropshippingEnabled: false, toggleSupplierCode: 'CT_INTERNACIONAL', supplierKillSwitch: true },
      ADMIN_MFA,
      'corr-ks-web-1'
    );
    const ksSnap = await bffClient.queue.getKillSwitchSnapshot();
    expect(ksSnap.dropshippingEnabled).toBe(false);
    expect(ksSnap.disabledSuppliers).toContain('CT_INTERNACIONAL');
  });

  it('Módulo 7 en apps/web (@repo/repair-rma): QA, bloqueo post-pago, entrega firmada, seriales R-REP-03 y RMA', async () => {
    // 1. Flujo completo QA fail -> QA pass -> pago -> bloqueo Error Mortal #10 -> entrega firmada
    await sandboxStore.advanceRepairTicket(
      { ticketId: 'tkt_rep_8842', nextStatus: 'DIAGNOSING', note: 'Inicio diagnóstico' },
      ADMIN_MFA,
      'corr-m7-0'
    ).catch(() => undefined); // ya está en DIAGNOSING

    const qRes = await sandboxStore.createRepairQuote(
      {
        ticketId: 'tkt_rep_8842',
        lines: [
          {
            lineType: 'PART_LOCAL',
            description: 'Pasta térmica PTM7950',
            unitPriceCents: 35000,
          },
          {
            lineType: 'LABOR',
            description: 'Servicio correctivo + limpieza',
            unitPriceCents: 65000,
          },
        ],
      },
      ADMIN_MFA,
      'corr-m7-1'
    );
    const quoteId = qRes.ticket.quotes[qRes.ticket.quotes.length - 1]!.id;

    await sandboxStore.approveRepairQuote(
      'tkt_rep_8842',
      { quoteId, otpCode: qRes.generatedOtp, decision: 'APPROVE' },
      CUSTOMER_B,
      'corr-m7-2'
    );

    const qaFail = await sandboxStore.recordRepairQaStressTest(
      {
        ticketId: 'tkt_rep_8842',
        qa: {
          maxCpuTempCelsius: 96,
          voltageRailsStable: true,
          stressTestMinutes: 20,
          passed: false,
          notes: 'Temperatura alta',
        },
      },
      ADMIN_MFA,
      'corr-m7-3'
    );
    expect(qaFail.status).toBe('REPAIR_IN_PROGRESS');

    const qaPass = await sandboxStore.recordRepairQaStressTest(
      {
        ticketId: 'tkt_rep_8842',
        qa: {
          maxCpuTempCelsius: 71,
          voltageRailsStable: true,
          stressTestMinutes: 30,
          passed: true,
        },
      },
      ADMIN_MFA,
      'corr-m7-4'
    );
    expect(qaPass.status).toBe('READY_FOR_PAYMENT_AND_PICKUP');

    // Entrega bloqueada sin pago liquidado
    await expect(
      sandboxStore.deliverRepairDevice(
        { ticketId: 'tkt_rep_8842', deliverySignatureHash: 'sig_entrega_validada_123' },
        ADMIN_MFA,
        'corr-m7-5'
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    await sandboxStore.settleRepairPayment('tkt_rep_8842', ADMIN_MFA, 'corr-m7-6');

    // Error Mortal #10: prohibido re-cotizar tras pago
    await expect(
      sandboxStore.createRepairQuote(
        {
          ticketId: 'tkt_rep_8842',
          lines: [{ lineType: 'LABOR', description: 'Cargo extra', unitPriceCents: 10000 }],
        },
        ADMIN_MFA,
        'corr-m7-7'
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    const delivered = await sandboxStore.deliverRepairDevice(
      { ticketId: 'tkt_rep_8842', deliverySignatureHash: 'sig_entrega_validada_123' },
      ADMIN_MFA,
      'corr-m7-8'
    );
    expect(delivered.status).toBe('DELIVERED_UNDER_WARRANTY');

    // 2. Registro de seriales + anti-fraude RMA + aislamiento de propietario (R-REP-03 / R-SEC-02)
    // fi_104_2 pertenece a ord_demo_104 (Customer A, CT Internacional folio W01-004821)
    await sandboxStore.registerDispatchedSerials(
      {
        fulfillmentItemId: 'fi_104_2',
        serialNumbers: ['SN-4070S-WEB-999'],
        sourceType: 'DROPSHIP',
        warrantyDays: 365,
      },
      ADMIN_MFA,
      'corr-m7-9'
    );

    // Cliente B no puede abrir RMA sobre orden de Cliente A
    await expect(
      sandboxStore.openRmaClaim(
        {
          fulfillmentItemId: 'fi_104_2',
          repairTicketId: null,
          serialNumber: 'SN-4070S-WEB-999',
          claimScope: 'SUPPLIER_DOA',
          reason: 'Intento cruzado',
        },
        CUSTOMER_B,
        'corr-m7-10'
      )
    ).rejects.toMatchObject({ statusCode: 403 });

    // Cliente A con serial falso -> 422 SERIAL_MISMATCH
    await expect(
      sandboxStore.openRmaClaim(
        {
          fulfillmentItemId: 'fi_104_2',
          repairTicketId: null,
          serialNumber: 'SN-FALSA-QUEMADA',
          claimScope: 'SUPPLIER_DOA',
          reason: 'No da video',
        },
        CUSTOMER_A,
        'corr-m7-11'
      )
    ).rejects.toMatchObject({ statusCode: 422 });

    // Cliente A con serial legítimo -> abre RMA enrutado a proveedor dropshipping
    const rma = await sandboxStore.openRmaClaim(
      {
        fulfillmentItemId: 'fi_104_2',
        repairTicketId: null,
        serialNumber: 'SN-4070S-WEB-999',
        claimScope: 'SUPPLIER_DOA',
        reason: 'Artefactos de memoria al iniciar',
      },
      CUSTOMER_A,
      'corr-m7-12'
    );
    expect(rma.resolutionChannel).toBe('DROPSHIP_SUPPLIER');
    expect(rma.status).toBe('RETURN_LABEL_ISSUED');

    const resolved = await sandboxStore.advanceRmaClaim(
      { rmaId: rma.id, nextStatus: 'RESOLVED_REPLACEMENT', resolutionNotes: 'Reemplazo autorizado' },
      ADMIN_MFA,
      'corr-m7-13'
    );
    expect(resolved.status).toBe('RESOLVED_REPLACEMENT');
  });
});
