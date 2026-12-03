import { describe, expect, it } from 'vitest';
import {
  CryptoOtpSecurityAdapter,
  InMemoryDropshipProcurementPort,
  InMemoryRepairAuditPort,
  InMemoryRepairRealtimePort,
  InMemoryRepairTicketRepository,
  InMemoryRmaRepository,
  InMemorySerialRegistryRepository,
  InMemorySupplierRmaPort,
  IncompatiblePcBuildError,
  IntakeValidationError,
  InvalidOtpError,
  QuoteApprovalRequiredError,
  RepairDomainError,
  SerialMismatchError,
  assertAssemblyComponentsCompatible,
  createRepairRmaModule,
  toMoneyCents,
} from '../index.js';

const VALID_SHA = 'a'.repeat(64);

function buildRepairModule(nowFn?: () => Date) {
  const ticketRepo = new InMemoryRepairTicketRepository();
  const serialRepo = new InMemorySerialRegistryRepository();
  const rmaRepo = new InMemoryRmaRepository();
  const otpSecurity = new CryptoOtpSecurityAdapter();
  const dropshipProcurement = new InMemoryDropshipProcurementPort();
  const supplierRma = new InMemorySupplierRmaPort();
  const realtime = new InMemoryRepairRealtimePort();
  const audit = new InMemoryRepairAuditPort();

  const mod = createRepairRmaModule({
    ticketRepo,
    serialRepo,
    rmaRepo,
    otpSecurity,
    dropshipProcurement,
    supplierRma,
    realtime,
    audit,
    now: nowFn,
  });

  return {
    mod,
    ticketRepo,
    serialRepo,
    rmaRepo,
    dropshipProcurement,
    supplierRma,
    realtime,
    audit,
  };
}

describe('Taller Local, Armado de PCs, Cotizaciones OTP y RMA (Equipo 7)', () => {
  it('R-REP-01: bloquea recepción sin >= 2 fotos SHA-256 o sin checklist físico', async () => {
    const { mod } = buildRepairModule();

    await expect(
      mod.checkInRepairDevice({
        customerId: 'cust-1',
        deviceType: 'LAPTOP',
        deviceModel: 'ASUS ROG Strix G16',
        reportedIssue: 'No da video y ventilador hace ruido',
        capturedSerials: ['SN-ASUS-9988'],
        checklist: [{ item: 'Carcasa sin golpes', passed: true }],
        photos: [
          {
            id: 'p1',
            storagePath: 'intake/p1.jpg',
            label: 'Vista frontal',
            sha256Hash: VALID_SHA,
            capturedAt: '2026-12-01T10:00:00.000Z',
          },
        ],
      }),
    ).rejects.toThrow(IntakeValidationError);
  });

  it('R-REP-02, R-REP-04 y R-REP-05: separa PART_LOCAL/PART_DROPSHIP/LABOR, bloquea reparación sin OTP y vincula dropshipping', async () => {
    let clockMs = Date.parse('2026-12-01T10:00:00.000Z');
    const { mod, dropshipProcurement, audit } = buildRepairModule(() => new Date(clockMs));

    const ticket = await mod.checkInRepairDevice({
      customerId: 'cust-1',
      deviceType: 'DESKTOP_PC',
      deviceModel: 'PC Gamer Custom RTX',
      reportedIssue: 'Fuente quemada y requiere pasta térmica nueva',
      capturedSerials: ['CASE-SN-001'],
      checklist: [
        { item: 'Cristal templado intacto', passed: true },
        { item: 'Enciende LED standby', passed: false },
      ],
      photos: [
        {
          id: 'p1',
          storagePath: 'intake/p1.jpg',
          label: 'Exterior',
          sha256Hash: VALID_SHA,
          capturedAt: '2026-12-01T10:00:00.000Z',
        },
        {
          id: 'p2',
          storagePath: 'intake/p2.jpg',
          label: 'Interior',
          sha256Hash: 'b'.repeat(64),
          capturedAt: '2026-12-01T10:00:05.000Z',
        },
      ],
    });
    expect(ticket.status).toBe('CHECKED_IN');

    await mod.intakeService.assignTechnicianAndStartDiagnosis(ticket.id, 'tech-carlos');

    // No se puede empezar a reparar antes de tener cotización aprobada
    await expect(
      mod.intakeService.startRepairInProgress(ticket.id, 'tech-carlos'),
    ).rejects.toThrow(QuoteApprovalRequiredError);

    const quoteRes = await mod.createRepairQuote(
      ticket.id,
      [
        {
          lineType: 'PART_LOCAL',
          description: 'Pasta térmica Kryonaut',
          productId: 'mp-pasta-local',
          quantity: 1,
          unitPriceCents: toMoneyCents(25_000),
          taxBps: 1600,
          warrantyDays: 90,
        },
        {
          lineType: 'PART_DROPSHIP',
          description: 'Fuente Corsair RM850e 850W',
          productId: 'mp-psu-850',
          supplierSku: 'CT-PSU-RM850E',
          quantity: 1,
          unitPriceCents: toMoneyCents(220_000),
          taxBps: 1600,
          warrantyDays: 365,
        },
        {
          lineType: 'LABOR',
          description: 'Diagnóstico + reemplazo de PSU + cableado',
          productId: null,
          quantity: 1,
          unitPriceCents: toMoneyCents(60_000),
          taxBps: 1600,
          warrantyDays: 30,
        },
      ],
      'tech-carlos',
    );

    expect(quoteRes.quote.partsLocalSubtotalCents).toBe(25_000);
    expect(quoteRes.quote.partsDropshipSubtotalCents).toBe(220_000);
    expect(quoteRes.quote.laborSubtotalCents).toBe(60_000);
    expect(quoteRes.quote.totalCents).toBe(353_800); // 305_000 + 16% IVA (48_800)

    // OTP incorrecto falla
    await expect(
      mod.approveRepairQuoteByCustomer(ticket.id, quoteRes.quoteId, '000000'),
    ).rejects.toThrow(InvalidOtpError);

    // OTP válido aprueba, dispara pedido dropshipping a TIENDA_LOCAL y pasa a WAITING_PARTS
    const approval = await mod.approveRepairQuoteByCustomer(
      ticket.id,
      quoteRes.quoteId,
      quoteRes.approvalOtpToken,
    );
    expect(approval.newTicketStatus).toBe('WAITING_PARTS');
    expect(approval.requiresDropshipParts).toBe(true);
    expect(approval.linkedFulfillmentOrderId).toBe('fo_rep_1');
    expect(dropshipProcurement.createdOrders[0]?.destination).toBe('TIENDA_LOCAL');

    // Reutilizar el mismo OTP (replay) falla
    await expect(
      mod.approveRepairQuoteByCustomer(ticket.id, quoteRes.quoteId, quoteRes.approvalOtpToken),
    ).rejects.toThrow(RepairDomainError);

    // Llega refacción -> técnico inicia reparación -> QA -> pago -> entrega
    await mod.intakeService.startRepairInProgress(ticket.id, 'tech-carlos');
    const ready = await mod.intakeService.recordQaStressTesting(ticket.id, {
      maxCpuTempCelsius: 74,
      maxGpuTempCelsius: 71,
      voltageRailsStable: true,
      stressTestMinutes: 30,
      passed: true,
      technicianId: 'tech-carlos',
    });
    expect(ready.status).toBe('READY_FOR_PAYMENT_AND_PICKUP');

    await mod.intakeService.markRepairPaymentSettled(ticket.id, 'cashier-1');

    // Error Mortal #10: prohibido alterar/crear nueva cotización tras pago liquidado
    await expect(
      mod.createRepairQuote(
        ticket.id,
        [
          {
            lineType: 'LABOR',
            description: 'Cargo extra post pago',
            productId: null,
            quantity: 1,
            unitPriceCents: toMoneyCents(10_000),
            taxBps: 1600,
            warrantyDays: 30,
          },
        ],
        'tech-carlos',
      ),
    ).rejects.toThrow(RepairDomainError);

    const delivered = await mod.intakeService.deliverRepairedDevice(
      ticket.id,
      'sig_sha256_customer_ok',
      'staff-frontdesk',
    );
    expect(delivered.status).toBe('DELIVERED_UNDER_WARRANTY');
    expect(audit.entries.length).toBeGreaterThanOrEqual(5);

    clockMs += 1000;
  });

  it('R-REP-03: registra seriales despachados, previene fraude por intercambio de serie y enruta RMA', async () => {
    const { mod, supplierRma } = buildRepairModule();

    await mod.registerDispatchedSerials('foi-gpu-1', ['SN-RTX4080-REAL'], 'staff-wh', {
      masterProductId: 'mp-gpu-4080',
      sourceType: 'DROPSHIP',
      supplierId: 'ct-online',
      supplierOrderId: 'W01-000999',
      supplierSku: 'VIDNVDRTX4080',
      warrantyDays: 365,
    });

    // Intento de reclamar RMA con serie falsa/quemada distinta -> SerialMismatchError
    await expect(
      mod.openRmaClaim({
        fulfillmentItemId: 'foi-gpu-1',
        repairTicketId: null,
        serialNumber: 'SN-QUEMADA-FALSA',
        claimScope: 'SUPPLIER_DOA',
        reason: 'No da señal DisplayPort',
      }),
    ).rejects.toThrow(SerialMismatchError);

    // Serie original legítima -> abre RMA contra proveedor CT
    const rmaSupplier = await mod.openRmaClaim({
      fulfillmentItemId: 'foi-gpu-1',
      repairTicketId: null,
      serialNumber: 'SN-RTX4080-REAL',
      claimScope: 'SUPPLIER_DOA',
      reason: 'Artefactos de memoria al encender',
    });
    expect(rmaSupplier.resolutionChannel).toBe('DROPSHIP_SUPPLIER');
    expect(rmaSupplier.status).toBe('RETURN_LABEL_ISSUED');
    expect(rmaSupplier.supplierRmaRef).toContain('W01-000999');
    expect(supplierRma.calls).toHaveLength(1);

    // Garantía interna de mano de obra de taller -> LOCAL_WORKSHOP
    const rmaLabor = await mod.openRmaClaim({
      fulfillmentItemId: 'foi-gpu-1',
      repairTicketId: null,
      serialNumber: 'SN-RTX4080-REAL',
      claimScope: 'WORKSHOP_LABOR_WARRANTY',
      reason: 'Revisión de conexión interna de taller',
    });
    expect(rmaLabor.resolutionChannel).toBe('LOCAL_WORKSHOP');
    expect(rmaLabor.status).toBe('IN_INSPECTION');
  });

  it('valida compatibilidad de armado de PC en taller', () => {
    expect(() =>
      assertAssemblyComponentsCompatible([
        { productId: 'cpu1', name: 'Ryzen 7', category: 'CPU', socket: 'AM5', tdpWatts: 120 },
        { productId: 'mobo1', name: 'B650', category: 'MOTHERBOARD', socket: 'AM5', ramType: 'DDR5' },
        { productId: 'ram1', name: 'DDR4 16GB', category: 'RAM', ramType: 'DDR4' },
      ]),
    ).toThrow(IncompatiblePcBuildError);
  });

  it('rechaza RMA si la garantía expiró y soporta avance de ciclo de vida RMA + rechazo OTP', async () => {
    let clockMs = Date.parse('2026-01-01T10:00:00.000Z');
    const { mod } = buildRepairModule(() => new Date(clockMs));

    await mod.registerDispatchedSerials('foi-exp-1', ['SN-EXP-001'], 'staff-wh', {
      masterProductId: 'mp-ssd-1',
      sourceType: 'LOCAL',
      warrantyDays: 30,
    });

    // 45 días después -> garantía vencida
    clockMs += 45 * 86_400_000;
    await expect(
      mod.openRmaClaim({
        fulfillmentItemId: 'foi-exp-1',
        repairTicketId: null,
        serialNumber: 'SN-EXP-001',
        claimScope: 'MANUFACTURER_WARRANTY',
        reason: 'SSD dejó de responder',
      }),
    ).rejects.toThrow(RepairDomainError);

    // Ticket rechazado por cliente con OTP -> CANCELLED_RETURN_UNREPAIRED
    const ticket = await mod.checkInRepairDevice({
      customerId: 'cust-reject',
      deviceType: 'LAPTOP',
      deviceModel: 'MSI Raider',
      reportedIssue: 'No carga batería',
      capturedSerials: ['SN-MSI-REJ-1'],
      checklist: [{ item: 'Equipo completo', passed: true }],
      photos: [
        {
          id: 'p1',
          storagePath: 'intake/1.jpg',
          label: 'Frente',
          sha256Hash: VALID_SHA,
          capturedAt: '2026-02-15T10:00:00.000Z',
        },
        {
          id: 'p2',
          storagePath: 'intake/2.jpg',
          label: 'Base',
          sha256Hash: 'b'.repeat(64),
          capturedAt: '2026-02-15T10:01:00.000Z',
        },
      ],
    });
    await mod.intakeService.assignTechnicianAndStartDiagnosis(ticket.id, 'tech-1');
    const q = await mod.createRepairQuote(
      ticket.id,
      [
        {
          lineType: 'LABOR',
          description: 'Cambio de centro de carga',
          productId: null,
          quantity: 1,
          unitPriceCents: toMoneyCents(95_000),
          warrantyDays: 90,
        },
      ],
      'tech-1',
    );
    const rejected = await mod.approveRepairQuoteByCustomer(
      ticket.id,
      q.quoteId,
      q.approvalOtpToken,
      'REJECT',
    );
    expect(rejected.newTicketStatus).toBe('CANCELLED_RETURN_UNREPAIRED');
    expect(rejected.linkedFulfillmentOrderId).toBeNull();
  });
});
