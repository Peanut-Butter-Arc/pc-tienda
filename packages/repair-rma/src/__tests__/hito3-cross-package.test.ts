import { describe, expect, it } from 'vitest';
import {
  DefaultSsrfUrlGuard,
  DefaultStrictHtmlSanitizer,
  InMemoryDistributedCache,
  InMemoryDropshipCatalogRepository,
  InMemoryFulfillmentRepository,
  InMemoryKillSwitch,
  InMemoryOutboxPublisher,
  InMemoryPaymentRefundPort,
  InMemoryRealtimeSignal,
  MockSandboxAdapter,
  MockShippingCarrierAdapter,
  createDropshippingModule,
  loadDropshippingBusinessConfig,
  toMoneyCents as toDropshipCents,
  type AddressDTO,
} from '@pc-tienda/dropshipping';
import {
  CryptoOtpSecurityAdapter,
  InMemoryRepairAuditPort,
  InMemoryRepairRealtimePort,
  InMemoryRepairTicketRepository,
  InMemoryRmaRepository,
  InMemorySerialRegistryRepository,
  createRepairRmaModule,
  toMoneyCents as toRepairCents,
  type DropshipProcurementPort,
  type SupplierRmaPort,
} from '../index.js';

const STORE_ADDRESS: AddressDTO = {
  recipientName: 'Taller Central PC Tienda',
  street: 'Av. Solidaridad',
  crossStreets: 'Calle Cultura',
  exteriorNumber: '100',
  interiorNumber: 'Local 4',
  neighborhood: 'Proyecto Río Sonora',
  state: 'Sonora',
  city: 'Hermosillo',
  postalCode: '83270',
  phone: '6622001122',
};

describe('Integración Cruzada Fase 3: @repo/repair-rma <-> @repo/dropshipping', () => {
  it('conecta aprobación OTP de taller -> despacho dropshipping a TIENDA_LOCAL -> tracking -> RMA al mayorista', async () => {
    // 1. Setup Equipo 2 (@repo/dropshipping)
    const config = loadDropshippingBusinessConfig();
    const cache = new InMemoryDistributedCache();
    const catalogRepo = new InMemoryDropshipCatalogRepository();
    const fulfillmentRepo = new InMemoryFulfillmentRepository();
    const paymentRefund = new InMemoryPaymentRefundPort(fulfillmentRepo);
    const outbox = new InMemoryOutboxPublisher();
    const realtime = new InMemoryRealtimeSignal();
    const killSwitch = new InMemoryKillSwitch();

    const mockSupplier = new MockSandboxAdapter({
      supplierId: 'ct-sandbox-mock',
      seedItems: [
        {
          supplierSku: 'CT-MB-B650',
          mpn: 'PRO-B650M-A',
          brand: 'MSI',
          title: 'Motherboard MSI PRO B650M-A',
          category: 'MOTHERBOARD',
          costCentsMxn: toDropshipCents(280_000, 'MXN'),
          stock: 7,
          warehouseCode: '01A',
        },
      ],
    });

    catalogRepo.seedSupplierProfile({
      supplierId: 'ct-sandbox-mock',
      priorityRank: 1,
      slaScore: 98,
      rmaRiskBps: 150,
      estimatedShippingCents: toDropshipCents(15_000, 'MXN'),
      isActive: true,
    });
    catalogRepo.seedMasterProduct({
      id: 'mp-mb-b650',
      mpn: 'PRO-B650M-A',
      brandNormalized: 'MSI',
      upc: null,
      ean: null,
      name: 'MSI PRO B650M-A WiFi',
      category: 'MOTHERBOARD',
      isHighRiskCategory: false,
    });

    const dropshipMod = createDropshippingModule({
      adapters: [mockSupplier],
      shippingCarrier: new MockShippingCarrierAdapter(),
      catalogRepo,
      fulfillmentRepo,
      cache,
      paymentRefund,
      outbox,
      realtime,
      killSwitch,
      htmlSanitizer: new DefaultStrictHtmlSanitizer(),
      urlGuard: new DefaultSsrfUrlGuard(),
      config,
    });
    await dropshipMod.syncSupplierCatalogBatch('ct-sandbox-mock', 'sync-cross-1');

    // 2. Puertos puente hacia @repo/repair-rma
    const procurementBridge: DropshipProcurementPort = {
      async createLinkedDropshipOrder({ repairTicketId, lines, correlationId }) {
        const plan = await dropshipMod.planSplitFulfillmentOrders(
          `ord_rep_${repairTicketId}`,
          lines.map((line, i) => ({
            orderItemId: `rep_line_${i}`,
            masterProductId: line.productId ?? 'mp-mb-b650',
            skuName: line.description,
            category: 'MOTHERBOARD',
            qty: line.quantity,
            unitRetailPriceCents: toDropshipCents(line.unitPriceCents, 'MXN'),
            taxBps: line.taxBps ?? 1600,
            isService: false,
          })),
          STORE_ADDRESS,
        );

        const planned = plan.fulfillmentOrders[0];
        if (!planned) throw new Error('Expected planned dropship order');
        const fo = fulfillmentRepo.createFromPlannedOrder({
          id: `fo_rep_${repairTicketId}`,
          orderId: `ord_rep_${repairTicketId}`,
          planned,
          shippingAddress: STORE_ADDRESS,
          linkedRepairTicketId: repairTicketId,
        });

        await dropshipMod.dispatchFulfillmentOrderToSupplier(fo.id, correlationId);
        return { fulfillmentOrderId: fo.id };
      },
    };

    const supplierRmaBridge: SupplierRmaPort = {
      async requestSupplierRma(input) {
        return mockSupplier.requestSupplierRma({
          supplierOrderId: input.supplierOrderId,
          supplierSku: input.supplierSku,
          serialNumber: input.serialNumber,
          reason: `${input.reason}: ${input.notes}`,
          correlationId: input.correlationId,
        });
      },
    };

    // 3. Setup Equipo 7 (@repo/repair-rma) conectado a Equipo 2
    const repairMod = createRepairRmaModule({
      ticketRepo: new InMemoryRepairTicketRepository(),
      serialRepo: new InMemorySerialRegistryRepository(),
      rmaRepo: new InMemoryRmaRepository(),
      otpSecurity: new CryptoOtpSecurityAdapter(),
      dropshipProcurement: procurementBridge,
      supplierRma: supplierRmaBridge,
      realtime: new InMemoryRepairRealtimePort(),
      audit: new InMemoryRepairAuditPort(),
    });

    const ticket = await repairMod.checkInRepairDevice({
      customerId: 'cust-cross-1',
      deviceType: 'DESKTOP_PC',
      deviceModel: 'Workstation Ryzen 7',
      reportedIssue: 'Tarjeta madre dañada por variación eléctrica',
      capturedSerials: ['CHASSIS-9001'],
      checklist: [{ item: 'Gabinete completo', passed: true }],
      photos: [
        {
          id: 'ph1',
          storagePath: 'intake/1.jpg',
          label: 'Frente',
          sha256Hash: 'a'.repeat(64),
          capturedAt: '2026-12-01T10:00:00.000Z',
        },
        {
          id: 'ph2',
          storagePath: 'intake/2.jpg',
          label: 'Placa',
          sha256Hash: 'b'.repeat(64),
          capturedAt: '2026-12-01T10:00:10.000Z',
        },
      ],
    });

    await repairMod.intakeService.assignTechnicianAndStartDiagnosis(ticket.id, 'tech-1');
    const quote = await repairMod.createRepairQuote(
      ticket.id,
      [
        {
          lineType: 'PART_DROPSHIP',
          description: 'Motherboard MSI PRO B650M-A',
          productId: 'mp-mb-b650',
          supplierSku: 'CT-MB-B650',
          quantity: 1,
          unitPriceCents: toRepairCents(450_000),
          taxBps: 1600,
          warrantyDays: 365,
        },
        {
          lineType: 'LABOR',
          description: 'Instalación + BIOS update',
          productId: null,
          quantity: 1,
          unitPriceCents: toRepairCents(75_000),
          taxBps: 1600,
          warrantyDays: 30,
        },
      ],
      'tech-1',
    );

    const approval = await repairMod.approveRepairQuoteByCustomer(
      ticket.id,
      quote.quoteId,
      quote.approvalOtpToken,
    );
    expect(approval.newTicketStatus).toBe('WAITING_PARTS');
    expect(approval.linkedFulfillmentOrderId).toBe(`fo_rep_${ticket.id}`);

    // Verificar que la orden de compra ya quedó aceptada en mockSupplier con destino tienda
    const fo = await fulfillmentRepo.getFulfillmentOrderById(`fo_rep_${ticket.id}`);
    expect(fo?.status).toBe('SUPPLIER_ACCEPTED');
    expect(fo?.linkedRepairTicketId).toBe(ticket.id);
    if (!fo?.supplierOrderId) throw new Error('Expected supplierOrderId');

    // Tracking entrega la refacción en tienda -> evento Outbox REPAIR_PARTS_ARRIVED
    mockSupplier.advanceOrderStatus(fo.supplierOrderId, 'DELIVERED', 'EST-LOCAL-01');
    await dropshipMod.syncActiveShipmentsTracking(10);
    expect(outbox.events.some((e) => e.topic === 'REPAIR_PARTS_ARRIVED')).toBe(true);

    // Taller instala refacción, registra número de serie, pasa QA y entrega
    await repairMod.registerDispatchedSerials('foi-mb-1', ['SN-MSI-B650-777'], 'tech-1', {
      repairTicketId: ticket.id,
      masterProductId: 'mp-mb-b650',
      sourceType: 'DROPSHIP',
      supplierId: 'ct-sandbox-mock',
      supplierOrderId: fo.supplierOrderId,
      supplierSku: 'CT-MB-B650',
      warrantyDays: 365,
    });

    await repairMod.intakeService.startRepairInProgress(ticket.id, 'tech-1');
    await repairMod.intakeService.recordQaStressTesting(ticket.id, {
      maxCpuTempCelsius: 68,
      voltageRailsStable: true,
      stressTestMinutes: 20,
      passed: true,
      technicianId: 'tech-1',
    });
    await repairMod.intakeService.markRepairPaymentSettled(ticket.id, 'cashier-1');
    await repairMod.intakeService.deliverRepairedDevice(ticket.id, 'sig_hash_123456', 'staff-1');

    // Cliente regresa por garantía de placa -> RMA se canaliza automáticamente al mayorista
    const rma = await repairMod.openRmaClaim({
      fulfillmentItemId: 'foi-mb-1',
      repairTicketId: ticket.id,
      serialNumber: 'SN-MSI-B650-777',
      claimScope: 'MANUFACTURER_WARRANTY',
      reason: 'Puerto M.2 dejó de detectar NVMe',
    });
    expect(rma.resolutionChannel).toBe('DROPSHIP_SUPPLIER');
    expect(rma.status).toBe('RETURN_LABEL_ISSUED');
    expect(rma.supplierRmaRef).toBe('RMA-ct-sandbox-mock-SN-MSI-B650-777');
  });
});
