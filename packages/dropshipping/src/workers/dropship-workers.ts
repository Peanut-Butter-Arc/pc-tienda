import type {
  AddressDTO,
  CatalogSyncSummary,
  DispatchResult,
  DropshipCheckItem,
  LiveVerificationResult,
  OrderLineInput,
  SplitOrderPlanDTO,
  TrackingSyncStats,
} from '../contracts/types.js';
import type {
  DistributedCachePort,
  DropshipCatalogRepository,
  DropshippingBusinessConfig,
  FulfillmentRepository,
  HtmlSanitizerPort,
  KillSwitchPort,
  OutboxPublisherPort,
  PaymentRefundPort,
  RealtimeSignalPort,
  ScopedLoggerPort,
  UrlSecurityGuardPort,
} from '../ports/runtime-ports.js';
import type { ShippingCarrierAdapter } from '../ports/shipping-carrier.interface.js';
import type { SupplierAdapter } from '../ports/supplier-adapter.interface.js';
import { CatalogSyncService } from '../catalog/catalog-sync.service.js';
import { LiveCheckService } from '../routing/live-check.service.js';
import { SmartOrderRouter } from '../routing/smart-router.js';
import { DropshipCircuitBreaker } from '../fulfillment/circuit-breaker.js';
import { DropshipDispatcherService } from '../fulfillment/dispatcher.service.js';
import { TrackingSyncService } from '../fulfillment/tracking-sync.service.js';

export interface DropshippingModuleDependencies {
  adapters: SupplierAdapter[];
  shippingCarrier?: ShippingCarrierAdapter | undefined;
  catalogRepo: DropshipCatalogRepository;
  fulfillmentRepo: FulfillmentRepository;
  cache: DistributedCachePort;
  paymentRefund: PaymentRefundPort;
  outbox: OutboxPublisherPort;
  realtime: RealtimeSignalPort;
  killSwitch: KillSwitchPort;
  htmlSanitizer: HtmlSanitizerPort;
  urlGuard: UrlSecurityGuardPort;
  config: DropshippingBusinessConfig;
  logger?: ScopedLoggerPort | undefined;
}

export interface DropshippingModule {
  circuitBreaker: DropshipCircuitBreaker;
  catalogSyncService: CatalogSyncService;
  liveCheckService: LiveCheckService;
  smartRouter: SmartOrderRouter;
  dispatcherService: DropshipDispatcherService;
  trackingSyncService: TrackingSyncService;
  // Firmas exactas contractuales de Equipo 2 (Sección 4 del Paper Maestro)
  syncSupplierCatalogBatch: (supplierId: string, correlationId: string) => Promise<CatalogSyncSummary>;
  verifyLiveSupplierAvailability: (
    items: DropshipCheckItem[],
    destZip: string,
  ) => Promise<LiveVerificationResult>;
  planSplitFulfillmentOrders: (
    orderId: string,
    orderItems: OrderLineInput[],
    shippingAddress: AddressDTO,
  ) => Promise<SplitOrderPlanDTO>;
  dispatchFulfillmentOrderToSupplier: (
    fulfillmentOrderId: string,
    correlationId: string,
  ) => Promise<DispatchResult>;
  syncActiveShipmentsTracking: (batchLimit: number) => Promise<TrackingSyncStats>;
  // Handlers listos para montar en apps/workers (Equipo 6)
  workerHandlers: {
    onOrderPaidDispatch: (payload: { fulfillmentOrderIds: string[]; correlationId: string }) => Promise<DispatchResult[]>;
    onFulfillmentRetry: (payload: { fulfillmentOrderId: string; correlationId: string }) => Promise<DispatchResult>;
    onCatalogSyncCron: (payload: { supplierId: string; correlationId: string }) => Promise<CatalogSyncSummary>;
    onTrackingSyncCron: (payload: { batchLimit?: number | undefined }) => Promise<TrackingSyncStats>;
  };
}

/**
 * Ensambla todo el módulo `@pc-tienda/dropshipping` exponiendo las funciones exactas
 * requeridas por Equipos 1, 6 y 7.
 */
export function createDropshippingModule(deps: DropshippingModuleDependencies): DropshippingModule {
  const adapterMap = new Map(deps.adapters.map((a) => [a.supplierId, a]));

  const circuitBreaker = new DropshipCircuitBreaker(deps.cache, deps.outbox, deps.logger, {
    errorThresholdBps: deps.config.circuitErrorThresholdBps,
    windowMinutes: deps.config.circuitWindowMinutes,
    cooldownSeconds: deps.config.circuitCooldownSeconds,
  });

  const catalogSyncService = new CatalogSyncService({
    adapters: adapterMap,
    catalogRepo: deps.catalogRepo,
    realtime: deps.realtime,
    killSwitch: deps.killSwitch,
    htmlSanitizer: deps.htmlSanitizer,
    urlGuard: deps.urlGuard,
    config: deps.config,
    logger: deps.logger,
  });

  const liveCheckService = new LiveCheckService({
    adapters: adapterMap,
    catalogRepo: deps.catalogRepo,
    cache: deps.cache,
    circuitBreaker,
    killSwitch: deps.killSwitch,
    config: deps.config,
    logger: deps.logger,
  });

  const smartRouter = new SmartOrderRouter({
    catalogRepo: deps.catalogRepo,
    circuitBreaker,
    killSwitch: deps.killSwitch,
    config: deps.config,
  });

  const dispatcherService = new DropshipDispatcherService({
    adapters: adapterMap,
    shippingCarrier: deps.shippingCarrier,
    catalogRepo: deps.catalogRepo,
    fulfillmentRepo: deps.fulfillmentRepo,
    paymentRefund: deps.paymentRefund,
    outbox: deps.outbox,
    realtime: deps.realtime,
    circuitBreaker,
    killSwitch: deps.killSwitch,
    config: deps.config,
    logger: deps.logger,
  });

  const trackingSyncService = new TrackingSyncService({
    adapters: adapterMap,
    fulfillmentRepo: deps.fulfillmentRepo,
    outbox: deps.outbox,
    realtime: deps.realtime,
    logger: deps.logger,
  });

  const syncSupplierCatalogBatch = (supplierId: string, correlationId: string) =>
    catalogSyncService.syncSupplierCatalogBatch(supplierId, correlationId);

  const verifyLiveSupplierAvailability = (items: DropshipCheckItem[], destZip: string) =>
    liveCheckService.verifyLiveSupplierAvailability(items, destZip);

  const planSplitFulfillmentOrders = (
    orderId: string,
    orderItems: OrderLineInput[],
    shippingAddress: AddressDTO,
  ) => smartRouter.planSplitFulfillmentOrders(orderId, orderItems, shippingAddress);

  const dispatchFulfillmentOrderToSupplier = (fulfillmentOrderId: string, correlationId: string) =>
    dispatcherService.dispatchFulfillmentOrderToSupplier(fulfillmentOrderId, correlationId);

  const syncActiveShipmentsTracking = (batchLimit: number) =>
    trackingSyncService.syncActiveShipmentsTracking(batchLimit);

  return {
    circuitBreaker,
    catalogSyncService,
    liveCheckService,
    smartRouter,
    dispatcherService,
    trackingSyncService,
    syncSupplierCatalogBatch,
    verifyLiveSupplierAvailability,
    planSplitFulfillmentOrders,
    dispatchFulfillmentOrderToSupplier,
    syncActiveShipmentsTracking,
    workerHandlers: {
      onOrderPaidDispatch: async ({ fulfillmentOrderIds, correlationId }) => {
        const results: DispatchResult[] = [];
        for (const id of fulfillmentOrderIds) {
          results.push(await dispatchFulfillmentOrderToSupplier(id, correlationId));
        }
        return results;
      },
      onFulfillmentRetry: ({ fulfillmentOrderId, correlationId }) =>
        dispatchFulfillmentOrderToSupplier(fulfillmentOrderId, correlationId),
      onCatalogSyncCron: ({ supplierId, correlationId }) =>
        syncSupplierCatalogBatch(supplierId, correlationId),
      onTrackingSyncCron: ({ batchLimit }) =>
        syncActiveShipmentsTracking(batchLimit ?? 50),
    },
  };
}
