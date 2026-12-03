import {
  KillSwitchActiveError,
  SupplierIntegrationError,
  calculateSafeRetailPrice,
  type DispatchResult,
  type FulfillmentOrderRecord,
  type PlannedFulfillmentItem,
  type SupplierPurchaseCommand,
} from '../contracts/index.js';
import type {
  DropshipCatalogRepository,
  DropshippingBusinessConfig,
  FulfillmentRepository,
  KillSwitchPort,
  OutboxPublisherPort,
  PaymentRefundPort,
  RealtimeSignalPort,
  ScopedLoggerPort,
} from '../ports/runtime-ports.js';
import type { ShippingCarrierAdapter } from '../ports/shipping-carrier.interface.js';
import type { SupplierAdapter } from '../ports/supplier-adapter.interface.js';
import { CtConnectAdapter } from '../adapters/ct-online/ct.adapter.js';
import type { DropshipCircuitBreaker } from './circuit-breaker.js';

export interface DispatcherServiceDeps {
  adapters: Map<string, SupplierAdapter>;
  shippingCarrier?: ShippingCarrierAdapter | undefined;
  catalogRepo: DropshipCatalogRepository;
  fulfillmentRepo: FulfillmentRepository;
  paymentRefund: PaymentRefundPort;
  outbox: OutboxPublisherPort;
  realtime: RealtimeSignalPort;
  circuitBreaker: DropshipCircuitBreaker;
  killSwitch: KillSwitchPort;
  config: DropshippingBusinessConfig;
  logger?: ScopedLoggerPort | undefined;
}

/**
 * R-OPS-01, R-OPS-02, R-DROP-07, R-DROP-08, R-PAY-05, R-PAY-06:
 * Despacha una `fulfillment_order` de forma idempotente al proveedor asignado,
 * maneja `AUTH_THEN_CAPTURE`, adjunta guías propias en CT, re-enruta automáticamente
 * a proveedor respaldo si el primario falla/agota stock y dispara reembolso parcial
 * si ningún proveedor tiene stock viable.
 */
export class DropshipDispatcherService {
  constructor(private readonly deps: DispatcherServiceDeps) {}

  public async dispatchFulfillmentOrderToSupplier(
    fulfillmentOrderId: string,
    correlationId: string,
  ): Promise<DispatchResult> {
    const fo = await this.deps.fulfillmentRepo.getFulfillmentOrderById(fulfillmentOrderId);
    if (!fo) {
      throw new Error(`fulfillment_order no encontrada: ${fulfillmentOrderId}`);
    }

    if (fo.sourceType !== 'DROPSHIP_SUPPLIER') {
      return {
        fulfillmentOrderId,
        outcome: 'ALREADY_PROCESSED',
        supplierId: fo.supplierId,
        supplierOrderId: fo.supplierOrderId,
        warehouseCode: fo.warehouseCode,
        message: `Sub-orden ${fulfillmentOrderId} es de tipo ${fo.sourceType}, no requiere despacho dropshipping`,
      };
    }

    if (fo.status === 'SUPPLIER_ACCEPTED' || fo.status === 'IN_TRANSIT' || fo.status === 'DELIVERED') {
      return {
        fulfillmentOrderId,
        outcome: 'ALREADY_PROCESSED',
        supplierId: fo.supplierId,
        supplierOrderId: fo.supplierOrderId,
        warehouseCode: fo.warehouseCode,
        message: 'Sub-orden ya aceptada previamente por proveedor',
      };
    }

    const globalEnabled = await this.deps.killSwitch.isDropshippingEnabled();
    if (!globalEnabled) {
      throw new KillSwitchActiveError('Despacho bloqueado: kill-switch global de dropshipping activo', {
        fulfillmentOrderId,
      }, correlationId);
    }

    const primarySupplierId = fo.supplierId;
    if (!primarySupplierId) {
      return this.failoverOrRefund(fo, 'Sin supplierId primario asignado', correlationId);
    }

    const attemptKey = `fo:${fo.id}:sup:${primarySupplierId}:ref:${fo.supplierNumericRef}`;
    const lock = await this.deps.fulfillmentRepo.acquirePurchaseAttempt({
      idempotencyKey: attemptKey,
      fulfillmentOrderId: fo.id,
      supplierId: primarySupplierId,
    });

    if (!lock.acquired) {
      if (lock.existing?.status === 'ACCEPTED' && lock.existing.supplierOrderId) {
        return {
          fulfillmentOrderId: fo.id,
          outcome: 'ALREADY_PROCESSED',
          supplierId: primarySupplierId,
          supplierOrderId: lock.existing.supplierOrderId,
          warehouseCode: fo.warehouseCode,
          message: 'Intento idempotente ya aceptado previamente',
        };
      }
      if (lock.existing?.status === 'IN_FLIGHT') {
        return {
          fulfillmentOrderId: fo.id,
          outcome: 'RETRY_SCHEDULED',
          supplierId: primarySupplierId,
          supplierOrderId: null,
          warehouseCode: fo.warehouseCode,
          message: 'Despacho en curso por otro worker (idempotencia)',
        };
      }
    }

    const primaryAllowed =
      (await this.deps.killSwitch.isSupplierEnabled(primarySupplierId)) &&
      (await this.deps.circuitBreaker.isCallAllowed(primarySupplierId));

    if (!primaryAllowed) {
      await this.deps.fulfillmentRepo.completePurchaseAttempt({
        idempotencyKey: attemptKey,
        status: 'FAILED_TERMINAL',
        errorMessage: 'Kill-switch o Circuit Breaker abierto en proveedor primario',
      });
      return this.failoverOrRefund(
        fo,
        `Proveedor primario ${primarySupplierId} bloqueado por circuit breaker o kill-switch`,
        correlationId,
      );
    }

    const primaryAdapter = this.deps.adapters.get(primarySupplierId);
    if (!primaryAdapter) {
      await this.deps.fulfillmentRepo.completePurchaseAttempt({
        idempotencyKey: attemptKey,
        status: 'FAILED_TERMINAL',
        errorMessage: 'Adaptador no registrado',
      });
      return this.failoverOrRefund(fo, `Adaptador faltante para ${primarySupplierId}`, correlationId);
    }

    try {
      const cmd = this.buildCommand(fo, attemptKey, correlationId, fo.warehouseCode ?? '01A');
      const ack = await primaryAdapter.placePurchaseOrder(cmd);

      if (ack.accepted) {
        await this.deps.circuitBreaker.recordSuccess(primarySupplierId);
        await this.finalizeAcceptedOrder(fo, primaryAdapter, primarySupplierId, ack, attemptKey, correlationId);
        return {
          fulfillmentOrderId: fo.id,
          outcome: 'SUPPLIER_ACCEPTED',
          supplierId: primarySupplierId,
          supplierOrderId: ack.supplierOrderId,
          warehouseCode: ack.warehouseCode,
          message: `Orden aceptada por ${primarySupplierId} (folio=${ack.supplierOrderId})`,
        };
      }

      // Rechazo de negocio (ej. falta de stock al intentar colocar orden)
      await this.deps.circuitBreaker.recordFailure(
        primarySupplierId,
        ack.rejectionReason ?? 'Rechazo de negocio al crear orden',
        correlationId,
      );
      await this.deps.fulfillmentRepo.completePurchaseAttempt({
        idempotencyKey: attemptKey,
        status: 'FAILED_TERMINAL',
        errorMessage: ack.rejectionReason ?? 'Rechazo de stock en proveedor primario',
      });

      return this.failoverOrRefund(
        fo,
        ack.rejectionReason ?? 'Stock agotado o rechazado en proveedor primario',
        correlationId,
      );
    } catch (err) {
      const isRetryable = err instanceof SupplierIntegrationError ? err.retryable : false;
      const errMsg = err instanceof Error ? err.message : String(err);

      await this.deps.circuitBreaker.recordFailure(primarySupplierId, errMsg, correlationId);

      if (isRetryable && fo.attemptCount + 1 < this.deps.config.maxDispatchAttempts) {
        await this.deps.fulfillmentRepo.completePurchaseAttempt({
          idempotencyKey: attemptKey,
          status: 'FAILED_RETRYABLE',
          errorMessage: errMsg,
        });
        await this.deps.fulfillmentRepo.updateFulfillmentState({
          fulfillmentOrderId: fo.id,
          status: 'SUPPLIER_FAILED_RETRY',
          incrementAttempt: true,
        });

        const nextAttempt = fo.attemptCount + 1;
        // Backoff exponencial con jitter (R-OPS-02)
        const baseDelaySec = Math.min(3600, 30 * 2 ** (nextAttempt - 1));
        const jitterSec = Math.floor(Math.random() * 15);
        await this.deps.outbox.publishEvent({
          topic: 'FULFILLMENT_RETRY_DISPATCH',
          correlationId,
          delaySeconds: baseDelaySec + jitterSec,
          payload: {
            fulfillmentOrderId: fo.id,
            attempt: nextAttempt,
            reason: errMsg,
          },
        });

        return {
          fulfillmentOrderId: fo.id,
          outcome: 'RETRY_SCHEDULED',
          supplierId: primarySupplierId,
          supplierOrderId: null,
          warehouseCode: fo.warehouseCode,
          message: `Error transitorio en ${primarySupplierId}, reintento programado: ${errMsg}`,
        };
      }

      await this.deps.fulfillmentRepo.completePurchaseAttempt({
        idempotencyKey: attemptKey,
        status: 'FAILED_TERMINAL',
        errorMessage: errMsg,
      });

      return this.failoverOrRefund(fo, errMsg, correlationId);
    }
  }

  private async failoverOrRefund(
    fo: FulfillmentOrderRecord,
    primaryFailureReason: string,
    correlationId: string,
  ): Promise<DispatchResult> {
    await this.deps.fulfillmentRepo.updateFulfillmentState({
      fulfillmentOrderId: fo.id,
      status: 'REROUTING_BACKUP_SUPPLIER',
    });

    const profiles = (await this.deps.catalogRepo.listActiveSuppliers()).sort(
      (a, b) => a.priorityRank - b.priorityRank,
    );

    for (const profile of profiles) {
      if (profile.supplierId === fo.supplierId || !profile.isActive) continue;
      if (!(await this.deps.killSwitch.isSupplierEnabled(profile.supplierId))) continue;
      if (!(await this.deps.circuitBreaker.isCallAllowed(profile.supplierId))) continue;

      const backupAdapter = this.deps.adapters.get(profile.supplierId);
      if (!backupAdapter) continue;

      // Verificar que todos los ítems de la sub-orden existan en respaldo con stock y margen válido
      const backupOffers: Array<{ itemIndex: number; supplierSku: string; warehouseCode: string; unitCostCents: typeof fo.items[number]['unitCostCents'] }> = [];
      let allMatchedAndProfitable = true;

      for (let i = 0; i < fo.items.length; i += 1) {
        const line = fo.items[i];
        if (!line) continue;
        const offer = await this.deps.catalogRepo.getOfferBySupplierAndMasterProduct(
          profile.supplierId,
          line.masterProductId,
        );
        if (!offer || !offer.isSellable || offer.publishableStock < line.qty) {
          allMatchedAndProfitable = false;
          break;
        }

        const liveQuotes = await backupAdapter
          .fetchLiveQuote([{ supplierSku: offer.supplierSku, qty: line.qty }], fo.shippingAddress.postalCode)
          .catch(() => []);
        const live = liveQuotes[0];
        if (!live || live.availableStock < line.qty) {
          allMatchedAndProfitable = false;
          break;
        }

        const pricingCheck = calculateSafeRetailPrice({
          supplierCostCents: live.unitCostCents,
          estimatedShippingCents: live.estimatedShippingCents,
          paymentFeeBps: this.deps.config.paymentFeeBps,
          paymentFixedFeeCents: this.deps.config.paymentFixedFeeCents,
          taxBps: this.deps.config.taxBps,
          rmaReserveBps: this.deps.config.rmaReserveBps,
          targetMarginBps: this.deps.config.targetMarginBps,
          minMarginBps: this.deps.config.minMarginBps,
          overrideRetailCents: line.unitRetailPriceCents,
        });

        if (!pricingCheck.isSellable) {
          allMatchedAndProfitable = false;
          break;
        }

        backupOffers.push({
          itemIndex: i,
          supplierSku: offer.supplierSku,
          warehouseCode: live.warehouseCode,
          unitCostCents: live.unitCostCents,
        });
      }

      const firstBackup = backupOffers[0];
      if (!allMatchedAndProfitable || backupOffers.length !== fo.items.length || !firstBackup) {
        continue;
      }

      const targetWarehouse = firstBackup.warehouseCode;
      const backupAttemptKey = `fo:${fo.id}:backup:${profile.supplierId}:ref:${fo.supplierNumericRef}`;
      const lock = await this.deps.fulfillmentRepo.acquirePurchaseAttempt({
        idempotencyKey: backupAttemptKey,
        fulfillmentOrderId: fo.id,
        supplierId: profile.supplierId,
      });

      if (!lock.acquired && lock.existing?.status === 'ACCEPTED' && lock.existing.supplierOrderId) {
        return {
          fulfillmentOrderId: fo.id,
          outcome: 'REROUTED_AND_ACCEPTED',
          supplierId: profile.supplierId,
          supplierOrderId: lock.existing.supplierOrderId,
          warehouseCode: targetWarehouse,
          message: `Orden ya re-enrutada a ${profile.supplierId}`,
        };
      }

      const reroutedFo: FulfillmentOrderRecord = {
        ...fo,
        supplierId: profile.supplierId,
        warehouseCode: targetWarehouse,
        items: fo.items.map((item, idx) => {
          const matched = backupOffers.find((b) => b.itemIndex === idx);
          return {
            ...item,
            supplierSku: matched?.supplierSku ?? item.supplierSku,
            unitCostCents: matched?.unitCostCents ?? item.unitCostCents,
          };
        }),
      };

      try {
        const cmd = this.buildCommand(reroutedFo, backupAttemptKey, correlationId, targetWarehouse);
        const ack = await backupAdapter.placePurchaseOrder(cmd);
        if (ack.accepted) {
          await this.deps.circuitBreaker.recordSuccess(profile.supplierId);
          await this.finalizeAcceptedOrder(
            reroutedFo,
            backupAdapter,
            profile.supplierId,
            ack,
            backupAttemptKey,
            correlationId,
          );
          return {
            fulfillmentOrderId: fo.id,
            outcome: 'REROUTED_AND_ACCEPTED',
            supplierId: profile.supplierId,
            supplierOrderId: ack.supplierOrderId,
            warehouseCode: ack.warehouseCode,
            message: `Failover exitoso: re-enrutado de ${fo.supplierId} a ${profile.supplierId} (motivo previo: ${primaryFailureReason})`,
          };
        }

        await this.deps.fulfillmentRepo.completePurchaseAttempt({
          idempotencyKey: backupAttemptKey,
          status: 'FAILED_TERMINAL',
          errorMessage: ack.rejectionReason ?? 'Rechazo en proveedor respaldo',
        });
      } catch (backupErr) {
        const msg = backupErr instanceof Error ? backupErr.message : String(backupErr);
        await this.deps.circuitBreaker.recordFailure(profile.supplierId, msg, correlationId);
        await this.deps.fulfillmentRepo.completePurchaseAttempt({
          idempotencyKey: backupAttemptKey,
          status: 'FAILED_TERMINAL',
          errorMessage: msg,
        });
      }
    }

    // Todos los proveedores fallaron o agotaron stock -> Reembolso parcial automático (R-PAY-06, Hito 3)
    await this.deps.fulfillmentRepo.updateFulfillmentState({
      fulfillmentOrderId: fo.id,
      status: 'FAILED_REQUIRES_REFUND',
    });

    const refund = await this.deps.paymentRefund.issuePartialFulfillmentRefund({
      fulfillmentOrderId: fo.id,
      reason: 'SUPPLIER_OUT_OF_STOCK',
      actorId: 'system:dropship-dispatcher',
      correlationId,
    });

    await this.deps.outbox.publishEvent({
      topic: 'SUBORDER_FAILED_REFUND',
      correlationId,
      payload: {
        orderId: fo.orderId,
        fulfillmentOrderId: fo.id,
        refundId: refund.refundId,
        refundedCents: refund.refundedCents,
        reason: primaryFailureReason,
      },
    });

    await this.deps.realtime.emitFulfillmentStatusChange({
      orderId: fo.orderId,
      fulfillmentOrderId: fo.id,
      status: 'FAILED_REQUIRES_REFUND',
      linkedRepairTicketId: fo.linkedRepairTicketId,
    });

    return {
      fulfillmentOrderId: fo.id,
      outcome: 'PARTIAL_REFUND_TRIGGERED',
      supplierId: null,
      supplierOrderId: null,
      warehouseCode: null,
      refundId: refund.refundId,
      refundedCents: refund.refundedCents,
      message: `Sin stock viable en proveedor primario ni respaldo (${primaryFailureReason}). Reembolso parcial emitido: ${refund.refundId}`,
    };
  }

  private buildCommand(
    fo: FulfillmentOrderRecord,
    idempotencyKey: string,
    correlationId: string,
    warehouseCode: string,
  ): SupplierPurchaseCommand {
    return {
      fulfillmentOrderId: fo.id,
      supplierNumericRef: fo.supplierNumericRef,
      idempotencyKey,
      correlationId,
      warehouseCode,
      cfdiUse: 'G01',
      shippingAddress: fo.shippingAddress,
      autoConfirmOrder: fo.paymentMode !== 'AUTH_THEN_CAPTURE',
      items: fo.items.map((item) => ({
        masterProductId: item.masterProductId,
        supplierSku: item.supplierSku ?? item.masterProductId,
        qty: item.qty,
        expectedUnitCostCents: item.unitCostCents,
        currency: item.originalCurrency,
      })),
    };
  }

  private async finalizeAcceptedOrder(
    fo: FulfillmentOrderRecord,
    adapter: SupplierAdapter,
    supplierId: string,
    ack: Awaited<ReturnType<SupplierAdapter['placePurchaseOrder']>>,
    attemptKey: string,
    correlationId: string,
  ): Promise<void> {
    // R-PAY-05: Si era pre-autorización, capturar pago ahora que el mayorista aceptó y confirmar orden CT
    if (fo.paymentMode === 'AUTH_THEN_CAPTURE') {
      await this.deps.paymentRefund.captureAuthorizedOrderIfNeeded(fo.orderId, correlationId);
      if (adapter instanceof CtConnectAdapter && !ack.confirmed) {
        await adapter.confirmCtOrder(ack.supplierOrderId);
      }
    }

    // Regla 6 de CT-Connect: generar guía propia con paquetería y adjuntar vía POST /pedido/guias
    let trackingNumber: string | null = null;
    let carrierName: string | null = null;
    if (adapter instanceof CtConnectAdapter && this.deps.shippingCarrier) {
      const label = await this.deps.shippingCarrier.createShippingLabel({
        fulfillmentOrderId: fo.id,
        referenceFolio: ack.supplierOrderId,
        originZip: this.deps.config.storeBaseZip,
        destination: fo.shippingAddress,
        packages: [{ weightKg: 3, lengthCm: 40, widthCm: 30, heightCm: 20 }],
      });
      await adapter.attachShippingGuidesToCtOrder(ack.supplierOrderId, [
        {
          guia: label.trackingNumber,
          paqueteria: label.carrier,
          archivo: label.labelPdfBase64,
        },
      ]);
      trackingNumber = label.trackingNumber;
      carrierName = label.carrier;
    }

    // R-DROP-07: Congelar snapshot inmutable de costos confirmados
    const frozenItems: PlannedFulfillmentItem[] = fo.items.map((item) => {
      const ackLine = ack.frozenItems.find((f) => f.supplierSku === item.supplierSku);
      return {
        ...item,
        unitCostCents: ackLine?.confirmedUnitCostCents ?? item.unitCostCents,
        exchangeRateUsed: ack.exchangeRateUsed ?? item.exchangeRateUsed,
      };
    });

    await this.deps.fulfillmentRepo.completePurchaseAttempt({
      idempotencyKey: attemptKey,
      status: 'ACCEPTED',
      supplierOrderId: ack.supplierOrderId,
    });

    await this.deps.fulfillmentRepo.markSupplierAccepted({
      fulfillmentOrderId: fo.id,
      supplierId,
      warehouseCode: ack.warehouseCode,
      supplierOrderId: ack.supplierOrderId,
      exchangeRateUsed: ack.exchangeRateUsed,
      frozenItems,
    });

    if (trackingNumber) {
      await this.deps.fulfillmentRepo.updateFulfillmentState({
        fulfillmentOrderId: fo.id,
        status: 'SUPPLIER_ACCEPTED',
        trackingNumber,
        carrierName,
      });
    }

    await this.deps.outbox.publishEvent({
      topic: 'FULFILLMENT_DISPATCHED',
      correlationId,
      payload: {
        orderId: fo.orderId,
        fulfillmentOrderId: fo.id,
        supplierId,
        supplierOrderId: ack.supplierOrderId,
        trackingNumber,
      },
    });

    await this.deps.realtime.emitFulfillmentStatusChange({
      orderId: fo.orderId,
      fulfillmentOrderId: fo.id,
      status: 'SUPPLIER_ACCEPTED',
      trackingNumber,
      linkedRepairTicketId: fo.linkedRepairTicketId,
    });
  }
}
