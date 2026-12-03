import {
  InsufficientStockError,
  KillSwitchActiveError,
  MarginViolationError,
  addMoney,
  applyBasisPoints,
  assertPcBuildCompatible,
  multiplyMoney,
  toMoneyCents,
  type AddressDTO,
  type FulfillmentSourceType,
  type MoneyCents,
  type NormalizedSupplierOffer,
  type OrderLineInput,
  type PcBuildComponentInput,
  type PlannedFulfillmentItem,
  type PlannedFulfillmentOrder,
  type RoutingDecisionSnapshot,
  type SplitOrderPlanDTO,
} from '../contracts/index.js';
import type { DropshipCircuitBreaker } from '../fulfillment/circuit-breaker.js';
import type {
  DropshipCatalogRepository,
  DropshippingBusinessConfig,
  KillSwitchPort,
  SupplierProfile,
} from '../ports/runtime-ports.js';
import { selectOptimalCtWarehouseFromStocks } from '../adapters/ct-online/ct.warehouse-router.js';
import type { CtStockByWarehouseMap } from '../adapters/ct-online/ct.schemas.js';

export interface SmartRouterDeps {
  catalogRepo: DropshipCatalogRepository;
  circuitBreaker: DropshipCircuitBreaker;
  killSwitch: KillSwitchPort;
  config: DropshippingBusinessConfig;
}

interface CandidateOption {
  sourceType: FulfillmentSourceType;
  supplierId: string | null;
  supplierSku: string | null;
  warehouseCode: string | null;
  unitCostCents: MoneyCents;
  estimatedOrderShippingCents: MoneyCents;
  landedUnitCostCents: MoneyCents;
  slaScore: number;
  rmaRiskBps: number;
  currency: 'MXN' | 'USD';
  exchangeRateUsed: number | null;
  codigoSat: string | null;
  offer?: NormalizedSupplierOffer | undefined;
}

/**
 * R-DROP-05, R-DROP-06, R-ARCH-04, R-CT-04:
 * Planifica el split óptimo de una orden híbrida entre:
 * - Bodega Local (`LOCAL_WAREHOUSE`)
 * - Taller/Armado de PC (`LOCAL_WORKSHOP`)
 * - Proveedores Dropshipping (`DROPSHIP_SUPPLIER`) optimizando consolidación de fletes
 *   y respetando que CT Internacional solo acepta un `almacen` por `POST /pedido`.
 */
export class SmartOrderRouter {
  constructor(private readonly deps: SmartRouterDeps) {}

  public async planSplitFulfillmentOrders(
    orderId: string,
    orderItems: OrderLineInput[],
    shippingAddress: AddressDTO,
  ): Promise<SplitOrderPlanDTO> {
    const nowIso = new Date().toISOString();

    // 1. R-DROP-05: Si hay componentes de armado de PC, validar compatibilidad determinista
    const buildGroups = new Map<string, PcBuildComponentInput[]>();
    for (const line of orderItems) {
      if (line.buildGroupId && line.pcSpecs && !line.isService) {
        const group = buildGroups.get(line.buildGroupId) ?? [];
        group.push({
          masterProductId: line.masterProductId,
          skuName: line.skuName,
          qty: line.qty,
          specs: line.pcSpecs,
        });
        buildGroups.set(line.buildGroupId, group);
      }
    }
    for (const components of buildGroups.values()) {
      assertPcBuildCompatible(components);
    }

    const profiles = await this.deps.catalogRepo.listActiveSuppliers();
    const profileById = new Map<string, SupplierProfile>(profiles.map((p) => [p.supplierId, p]));
    const dropshipGlobalEnabled = await this.deps.killSwitch.isDropshippingEnabled();

    const localWarehouseItems: PlannedFulfillmentItem[] = [];
    const localWorkshopItems: PlannedFulfillmentItem[] = [];
    const dropshipCandidatesByLine = new Map<
      string,
      { line: OrderLineInput; candidates: CandidateOption[]; auditTrail: RoutingDecisionSnapshot['candidatesEvaluated'] }
    >();
    const allRoutingDecisions: RoutingDecisionSnapshot[] = [];

    for (const line of orderItems) {
      const catEnabled = await this.deps.killSwitch.isCategoryEnabled(line.category);
      if (!catEnabled) {
        throw new KillSwitchActiveError(`Categoría bloqueada por kill-switch: ${line.category}`, {
          category: line.category,
        });
      }

      const lineTaxPerUnit = applyBasisPoints(line.unitRetailPriceCents, line.taxBps, 'half-even');

      // A) Servicios de armado / taller local -> siempre van a LOCAL_WORKSHOP
      if (line.isService) {
        const snapshot: RoutingDecisionSnapshot = {
          masterProductId: line.masterProductId,
          chosenSourceType: 'LOCAL_WORKSHOP',
          chosenSupplierId: null,
          chosenWarehouseCode: 'TIENDA_LOCAL',
          landedCostCents: toMoneyCents(0, 'MXN'),
          estimatedShippingShareCents: toMoneyCents(0, 'MXN'),
          slaScore: 100,
          rmaRiskBps: 0,
          candidatesEvaluated: [
            {
              sourceType: 'LOCAL_WORKSHOP',
              supplierId: null,
              warehouseCode: 'TIENDA_LOCAL',
              landedCostCents: toMoneyCents(0, 'MXN'),
              eligible: true,
            },
          ],
          decidedAtIso: nowIso,
        };
        allRoutingDecisions.push(snapshot);
        localWorkshopItems.push({
          orderItemId: line.orderItemId,
          masterProductId: line.masterProductId,
          skuName: line.skuName,
          qty: line.qty,
          supplierSku: null,
          unitCostCents: toMoneyCents(0, 'MXN'),
          unitRetailPriceCents: line.unitRetailPriceCents,
          taxCents: multiplyMoney(lineTaxPerUnit, line.qty),
          originalCurrency: 'MXN',
          exchangeRateUsed: null,
          codigoSat: '81111800',
          routingSnapshot: snapshot,
        });
        continue;
      }

      const auditTrail: RoutingDecisionSnapshot['candidatesEvaluated'] = [];

      // B) Evaluar inventario local propio primero (prioridad 1 si hay stock y margen)
      const localStock = await this.deps.catalogRepo.getLocalAvailableQuantity(line.masterProductId);
      const localUnitCost = await this.deps.catalogRepo.getLocalUnitCostCents(line.masterProductId);
      if (localStock >= line.qty && localUnitCost !== null) {
        const localShippingShare = toMoneyCents(9500, 'MXN');
        const landed = addMoney(localUnitCost, localShippingShare);
        auditTrail.push({
          sourceType: 'LOCAL_WAREHOUSE',
          supplierId: null,
          warehouseCode: 'TIENDA_LOCAL',
          landedCostCents: landed,
          eligible: true,
        });

        const snapshot: RoutingDecisionSnapshot = {
          masterProductId: line.masterProductId,
          chosenSourceType: 'LOCAL_WAREHOUSE',
          chosenSupplierId: null,
          chosenWarehouseCode: 'TIENDA_LOCAL',
          landedCostCents: landed,
          estimatedShippingShareCents: localShippingShare,
          slaScore: 99,
          rmaRiskBps: 50,
          candidatesEvaluated: auditTrail,
          decidedAtIso: nowIso,
        };
        allRoutingDecisions.push(snapshot);

        localWarehouseItems.push({
          orderItemId: line.orderItemId,
          masterProductId: line.masterProductId,
          skuName: line.skuName,
          qty: line.qty,
          supplierSku: null,
          unitCostCents: localUnitCost,
          unitRetailPriceCents: line.unitRetailPriceCents,
          taxCents: multiplyMoney(lineTaxPerUnit, line.qty),
          originalCurrency: 'MXN',
          exchangeRateUsed: null,
          codigoSat: null,
          routingSnapshot: snapshot,
        });
        continue;
      } else {
        auditTrail.push({
          sourceType: 'LOCAL_WAREHOUSE',
          supplierId: null,
          warehouseCode: 'TIENDA_LOCAL',
          landedCostCents: localUnitCost ?? toMoneyCents(0, 'MXN'),
          eligible: false,
          rejectionReason: localStock < line.qty ? `Stock local=${localStock} < ${line.qty}` : 'Sin costo local',
        });
      }

      // C) Evaluar candidatos de dropshipping
      if (!dropshipGlobalEnabled) {
        throw new KillSwitchActiveError('Dropshipping desactivado por kill-switch global');
      }

      const offers = await this.deps.catalogRepo.listOffersForProduct(line.masterProductId);
      const eligibleCandidates: CandidateOption[] = [];

      for (const offer of offers) {
        const profile = profileById.get(offer.supplierId);
        const supplierEnabled = await this.deps.killSwitch.isSupplierEnabled(offer.supplierId);
        const circuitOk = await this.deps.circuitBreaker.isCallAllowed(offer.supplierId);

        if (!profile || !profile.isActive || !supplierEnabled) {
          auditTrail.push({
            sourceType: 'DROPSHIP_SUPPLIER',
            supplierId: offer.supplierId,
            warehouseCode: offer.preferredWarehouseCode,
            landedCostCents: offer.supplierCostCents,
            eligible: false,
            rejectionReason: 'Proveedor inactivo o kill-switch activo',
          });
          continue;
        }
        if (!circuitOk) {
          auditTrail.push({
            sourceType: 'DROPSHIP_SUPPLIER',
            supplierId: offer.supplierId,
            warehouseCode: offer.preferredWarehouseCode,
            landedCostCents: offer.supplierCostCents,
            eligible: false,
            rejectionReason: 'Circuit breaker abierto',
          });
          continue;
        }
        if (!offer.isSellable || offer.publishableStock < line.qty) {
          auditTrail.push({
            sourceType: 'DROPSHIP_SUPPLIER',
            supplierId: offer.supplierId,
            warehouseCode: offer.preferredWarehouseCode,
            landedCostCents: offer.supplierCostCents,
            eligible: false,
            rejectionReason: `Stock publicable=${offer.publishableStock} < ${line.qty} o no vendible`,
          });
          continue;
        }
        if (line.unitRetailPriceCents < offer.floorPriceCents) {
          auditTrail.push({
            sourceType: 'DROPSHIP_SUPPLIER',
            supplierId: offer.supplierId,
            warehouseCode: offer.preferredWarehouseCode,
            landedCostCents: offer.supplierCostCents,
            eligible: false,
            rejectionReason: `Precio venta (${line.unitRetailPriceCents}) < piso (${offer.floorPriceCents})`,
          });
          continue;
        }

        const rmaRiskCost = applyBasisPoints(offer.supplierCostCents, profile.rmaRiskBps, 'ceil');
        const landedUnit = addMoney(offer.supplierCostCents, rmaRiskCost);

        auditTrail.push({
          sourceType: 'DROPSHIP_SUPPLIER',
          supplierId: offer.supplierId,
          warehouseCode: offer.preferredWarehouseCode,
          landedCostCents: addMoney(landedUnit, profile.estimatedShippingCents),
          eligible: true,
        });

        eligibleCandidates.push({
          sourceType: 'DROPSHIP_SUPPLIER',
          supplierId: offer.supplierId,
          supplierSku: offer.supplierSku,
          warehouseCode: offer.preferredWarehouseCode ?? '01A',
          unitCostCents: offer.supplierCostCents,
          estimatedOrderShippingCents: profile.estimatedShippingCents,
          landedUnitCostCents: landedUnit,
          slaScore: profile.slaScore,
          rmaRiskBps: profile.rmaRiskBps,
          currency: offer.originalCurrency,
          exchangeRateUsed: offer.exchangeRateUsed,
          codigoSat: offer.codigoSat,
          offer,
        });
      }

      if (eligibleCandidates.length === 0) {
        const hadMarginIssue = auditTrail.some((a) => a.rejectionReason?.includes('piso'));
        if (hadMarginIssue) {
          throw new MarginViolationError(
            `Ningún proveedor cumple el piso de margen para ${line.skuName}`,
            { masterProductId: line.masterProductId, auditTrail },
          );
        }
        throw new InsufficientStockError(
          `Sin stock local ni dropshipping suficiente para ${line.skuName}`,
          { masterProductId: line.masterProductId, auditTrail },
        );
      }

      dropshipCandidatesByLine.set(line.orderItemId, {
        line,
        candidates: eligibleCandidates,
        auditTrail,
      });
    }

    // D) Optimización combinada de fletes para ítems dropshipping (Error Mortal #5)
    // Si hay un proveedor capaz de consolidar múltiples líneas, evaluamos costo total (productos + flete único vs fletes divididos).
    const chosenDropshipByLine = this.optimizeDropshipConsolidation(
      dropshipCandidatesByLine,
      profileById,
    );

    const dropshipOrdersByBucket = new Map<
      string,
      {
        supplierId: string;
        warehouseCode: string;
        shippingCostCents: MoneyCents;
        items: PlannedFulfillmentItem[];
      }
    >();

    // Para ítems asignados a `ct-online`, optimizamos almacén único o split por almacén `01A..49A` (R-CT-04)
    const ctSelectedLines: Array<{
      line: OrderLineInput;
      candidate: CandidateOption;
      auditTrail: RoutingDecisionSnapshot['candidatesEvaluated'];
    }> = [];

    for (const [orderItemId, selection] of chosenDropshipByLine.entries()) {
      const lineBundle = dropshipCandidatesByLine.get(orderItemId);
      if (!lineBundle) continue;
      if (selection.supplierId === 'ct-online') {
        ctSelectedLines.push({
          line: lineBundle.line,
          candidate: selection,
          auditTrail: lineBundle.auditTrail,
        });
        continue;
      }

      const supplierId = selection.supplierId;
      if (!supplierId) continue;
      const wh = selection.warehouseCode ?? 'DEFAULT';
      const bucketKey = `${supplierId}:${wh}`;
      const existing = dropshipOrdersByBucket.get(bucketKey) ?? {
        supplierId,
        warehouseCode: wh,
        shippingCostCents: selection.estimatedOrderShippingCents,
        items: [],
      };

      const snapshot: RoutingDecisionSnapshot = {
        masterProductId: lineBundle.line.masterProductId,
        chosenSourceType: 'DROPSHIP_SUPPLIER',
        chosenSupplierId: selection.supplierId,
        chosenWarehouseCode: wh,
        landedCostCents: addMoney(selection.landedUnitCostCents, selection.estimatedOrderShippingCents),
        estimatedShippingShareCents: selection.estimatedOrderShippingCents,
        slaScore: selection.slaScore,
        rmaRiskBps: selection.rmaRiskBps,
        candidatesEvaluated: lineBundle.auditTrail,
        decidedAtIso: nowIso,
      };
      allRoutingDecisions.push(snapshot);

      const lineTaxPerUnit = applyBasisPoints(
        lineBundle.line.unitRetailPriceCents,
        lineBundle.line.taxBps,
        'half-even',
      );

      existing.items.push({
        orderItemId: lineBundle.line.orderItemId,
        masterProductId: lineBundle.line.masterProductId,
        skuName: lineBundle.line.skuName,
        qty: lineBundle.line.qty,
        supplierSku: selection.supplierSku,
        unitCostCents: selection.unitCostCents,
        unitRetailPriceCents: lineBundle.line.unitRetailPriceCents,
        taxCents: multiplyMoney(lineTaxPerUnit, lineBundle.line.qty),
        originalCurrency: selection.currency,
        exchangeRateUsed: selection.exchangeRateUsed,
        codigoSat: selection.codigoSat,
        routingSnapshot: snapshot,
      });

      dropshipOrdersByBucket.set(bucketKey, existing);
    }

    // Consolidación / split de almacenes CT (01A..49A) usando stock por almacén
    if (ctSelectedLines.length > 0) {
      const stockBySku = new Map<string, CtStockByWarehouseMap>();
      for (const entry of ctSelectedLines) {
        if (!entry.candidate.supplierSku) continue;
        const whMap: CtStockByWarehouseMap = {};
        for (const ws of entry.candidate.offer?.warehouseStocks ?? []) {
          whMap[ws.warehouseCode] = { existencia: ws.stock };
        }
        stockBySku.set(entry.candidate.supplierSku, whMap);
      }

      const maxBuffer = ctSelectedLines.reduce(
        (acc, e) => Math.max(acc, e.candidate.offer?.safetyBufferApplied ?? this.deps.config.defaultStockBuffer),
        this.deps.config.defaultStockBuffer,
      );

      const warehousePlans = selectOptimalCtWarehouseFromStocks({
        items: ctSelectedLines
          .filter((e): e is typeof e & { candidate: { supplierSku: string } } => Boolean(e.candidate.supplierSku))
          .map((e) => ({ codigoCt: e.candidate.supplierSku, qty: e.line.qty })),
        stockBySku,
        customerZip: shippingAddress.postalCode,
        safetyBuffer: maxBuffer,
        preferredWarehouse: this.deps.config.preferredCtWarehouse,
      });

      for (const plan of warehousePlans) {
        const bucketKey = `ct-online:${plan.almacen}`;
        const ctShipping = profileById.get('ct-online')?.estimatedShippingCents ?? toMoneyCents(18000, 'MXN');
        const bucket = dropshipOrdersByBucket.get(bucketKey) ?? {
          supplierId: 'ct-online',
          warehouseCode: plan.almacen,
          shippingCostCents: ctShipping,
          items: [],
        };

        for (const plannedSku of plan.items) {
          const entry = ctSelectedLines.find((e) => e.candidate.supplierSku === plannedSku.codigoCt);
          if (!entry) continue;
          const snapshot: RoutingDecisionSnapshot = {
            masterProductId: entry.line.masterProductId,
            chosenSourceType: 'DROPSHIP_SUPPLIER',
            chosenSupplierId: 'ct-online',
            chosenWarehouseCode: plan.almacen,
            landedCostCents: addMoney(entry.candidate.landedUnitCostCents, ctShipping),
            estimatedShippingShareCents: ctShipping,
            slaScore: entry.candidate.slaScore,
            rmaRiskBps: entry.candidate.rmaRiskBps,
            candidatesEvaluated: entry.auditTrail,
            decidedAtIso: nowIso,
          };
          allRoutingDecisions.push(snapshot);

          const lineTaxPerUnit = applyBasisPoints(entry.line.unitRetailPriceCents, entry.line.taxBps, 'half-even');
          bucket.items.push({
            orderItemId: entry.line.orderItemId,
            masterProductId: entry.line.masterProductId,
            skuName: entry.line.skuName,
            qty: plannedSku.qty,
            supplierSku: plannedSku.codigoCt,
            unitCostCents: entry.candidate.unitCostCents,
            unitRetailPriceCents: entry.line.unitRetailPriceCents,
            taxCents: multiplyMoney(lineTaxPerUnit, plannedSku.qty),
            originalCurrency: entry.candidate.currency,
            exchangeRateUsed: entry.candidate.exchangeRateUsed,
            codigoSat: entry.candidate.codigoSat,
            routingSnapshot: snapshot,
          });
        }
        dropshipOrdersByBucket.set(bucketKey, bucket);
      }
    }

    const fulfillmentOrders: PlannedFulfillmentOrder[] = [];

    if (localWarehouseItems.length > 0) {
      fulfillmentOrders.push({
        fulfillmentKey: `${orderId}:local_warehouse`,
        sourceType: 'LOCAL_WAREHOUSE',
        supplierId: null,
        warehouseCode: 'TIENDA_LOCAL',
        initialStatus: 'PICKING_LOCAL',
        shippingCostCents: toMoneyCents(12000, 'MXN'),
        items: localWarehouseItems,
      });
    }

    if (localWorkshopItems.length > 0) {
      fulfillmentOrders.push({
        fulfillmentKey: `${orderId}:local_workshop`,
        sourceType: 'LOCAL_WORKSHOP',
        supplierId: null,
        warehouseCode: 'TIENDA_LOCAL',
        initialStatus: 'WAITING_BUILD_BENCH',
        shippingCostCents: toMoneyCents(0, 'MXN'),
        items: localWorkshopItems,
      });
    }

    for (const [bucketKey, bucket] of dropshipOrdersByBucket.entries()) {
      fulfillmentOrders.push({
        fulfillmentKey: `${orderId}:${bucketKey}`,
        sourceType: 'DROPSHIP_SUPPLIER',
        supplierId: bucket.supplierId,
        warehouseCode: bucket.warehouseCode,
        initialStatus: 'QUEUED_FOR_SUPPLIER',
        shippingCostCents: bucket.shippingCostCents,
        items: bucket.items,
      });
    }

    const totalEstimatedShippingCents = fulfillmentOrders.reduce(
      (sum, fo) => addMoney(sum, fo.shippingCostCents),
      toMoneyCents(0, 'MXN'),
    );

    return {
      orderId,
      totalEstimatedShippingCents,
      fulfillmentOrders,
      routingDecisions: allRoutingDecisions,
      plannedAtIso: nowIso,
    };
  }

  private optimizeDropshipConsolidation(
    dropshipByLine: Map<
      string,
      { line: OrderLineInput; candidates: CandidateOption[]; auditTrail: RoutingDecisionSnapshot['candidatesEvaluated'] }
    >,
    profileById: Map<string, SupplierProfile>,
  ): Map<string, CandidateOption> {
    const selected = new Map<string, CandidateOption>();
    if (dropshipByLine.size === 0) return selected;

    // 1. Selección base por menor costo unitario + SLA
    for (const [orderItemId, bundle] of dropshipByLine.entries()) {
      const best = [...bundle.candidates].sort((a, b) => {
        if (a.landedUnitCostCents !== b.landedUnitCostCents) {
          return a.landedUnitCostCents - b.landedUnitCostCents;
        }
        return b.slaScore - a.slaScore;
      })[0];
      if (best) {
        selected.set(orderItemId, best);
      }
    }

    if (dropshipByLine.size === 1) return selected;

    // 2. Calcular costo total del plan fragmentado actual (productos + 1 envío por proveedor distinto)
    const computePlanTotalCost = (plan: Map<string, CandidateOption>): number => {
      let itemSum = 0;
      const distinctSuppliers = new Set<string>();
      for (const [orderItemId, cand] of plan.entries()) {
        const qty = dropshipByLine.get(orderItemId)?.line.qty ?? 1;
        itemSum += cand.landedUnitCostCents * qty;
        if (cand.supplierId) distinctSuppliers.add(cand.supplierId);
      }
      let shippingSum = 0;
      for (const supId of distinctSuppliers) {
        shippingSum += profileById.get(supId)?.estimatedShippingCents ?? 16000;
      }
      return itemSum + shippingSum;
    };

    let bestPlan = selected;
    let bestTotalCost = computePlanTotalCost(selected);

    // 3. Evaluar si consolidar todas las líneas en un único proveedor ahorra fletes totales
    const allSupplierIds = new Set<string>();
    for (const bundle of dropshipByLine.values()) {
      for (const c of bundle.candidates) {
        if (c.supplierId) allSupplierIds.add(c.supplierId);
      }
    }

    for (const candidateSupplierId of allSupplierIds) {
      const consolidated = new Map<string, CandidateOption>();
      let coversAll = true;
      for (const [orderItemId, bundle] of dropshipByLine.entries()) {
        const match = bundle.candidates.find((c) => c.supplierId === candidateSupplierId);
        if (!match) {
          coversAll = false;
          break;
        }
        consolidated.set(orderItemId, match);
      }
      if (coversAll) {
        const consolidatedCost = computePlanTotalCost(consolidated);
        if (consolidatedCost <= bestTotalCost) {
          bestTotalCost = consolidatedCost;
          bestPlan = consolidated;
        }
      }
    }

    return bestPlan;
  }
}
