/**
 * BFF Client Facade (Equipo 1 — apps/web)
 *
 * Punto único de integración entre los Route Handlers / Server Components de Next.js
 * y el backend: en SANDBOX_MODE=true (por defecto si no hay DB) opera con SandboxStore,
 * y con SANDBOX_MODE=false delega 100% a LiveBackend sobre PostgreSQL/Supabase/Stripe/MercadoPago.
 */
import {
  assertAuthenticatedSession,
  assertSafeExternalUrl,
  assertStaffSessionWithMFA,
  createHybridAuditLogWriter,
  enforceRateLimit,
  evaluateOrderFraudRisk,
  hashIpAddress,
  resolveSessionFromRequest,
  resolveWebhookSecret,
  safeFetchExternalAsset,
  sanitizeExternalSupplierHtml,
  SESSION_COOKIE_NAME,
  signSessionToken,
  signWebhookPayload,
  verifyHmacWebhook,
  verifyHmacWebhookSafe,
  verifySessionToken,
  writeAuditLog,
  type SessionUser,
} from '@repo/security';
import { createScopedLogger } from '@repo/observability';
import { sandboxStore } from './sandbox/store';
import {
  liveBackend,
  probeCtConnectionFromEnv,
  syncCtCatalogFromEnv,
} from './live/live-backend';
import { getWebQueueModule } from './queue-runtime';
import { getWebObservabilityBaseModule } from './observability-runtime';
import { getWebTaxBillingBaseModule } from './tax-billing-runtime';

function isLiveBackendActive(): boolean {
  return process.env.SANDBOX_MODE === 'false';
}

export const bffClient = {
  catalog: {
    list: () => (isLiveBackendActive() ? liveBackend.catalog.list() : sandboxStore.listCatalog()),
    getBySlug: (slug: string) =>
      isLiveBackendActive()
        ? liveBackend.catalog.getBySlug(slug)
        : sandboxStore.getProductBySlug(slug),
  },
  pcBuilder: {
    validate: (componentIds: string[], includeAssembly = false) =>
      isLiveBackendActive()
        ? liveBackend.pcBuilder.validate(componentIds, includeAssembly)
        : sandboxStore.validatePcBuild(componentIds, includeAssembly),
  },
  checkout: {
    previewSplitPlan: (
      ...args: Parameters<typeof sandboxStore.previewSplitPlan>
    ) =>
      isLiveBackendActive()
        ? liveBackend.checkout.previewSplitPlan(...args)
        : sandboxStore.previewSplitPlan(...args),
    prepare: (...args: Parameters<typeof sandboxStore.prepareCheckout>) =>
      isLiveBackendActive()
        ? liveBackend.checkout.prepare(...args)
        : sandboxStore.prepareCheckout(...args),
    processVerifiedWebhook: (
      ...args: Parameters<typeof sandboxStore.processVerifiedPaymentWebhook>
    ) =>
      isLiveBackendActive()
        ? liveBackend.checkout.processVerifiedWebhook(args[0], args[1])
        : sandboxStore.processVerifiedPaymentWebhook(...args),
  },
  payments: {
    handleRawGatewayWebhook: (
      gateway: 'stripe' | 'mercadopago',
      rawBody: Buffer,
      headers: Record<string, string | string[] | undefined>,
    ) => liveBackend.payments.handleRawGatewayWebhook(gateway, rawBody, headers),
  },
  orders: {
    getWithFulfillments: (
      ...args: Parameters<typeof sandboxStore.getOrderWithFulfillments>
    ) =>
      isLiveBackendActive()
        ? liveBackend.orders.getWithFulfillments(...args)
        : sandboxStore.getOrderWithFulfillments(...args),
    listForCustomer: (userId: string) =>
      isLiveBackendActive()
        ? liveBackend.orders.listForCustomer(userId)
        : sandboxStore.listOrdersForCustomer(userId),
  },
  repair: {
    listTickets: (...args: Parameters<typeof sandboxStore.listRepairTickets>) =>
      isLiveBackendActive()
        ? liveBackend.repair.listTickets(...args)
        : sandboxStore.listRepairTickets(...args),
    getTicket: (...args: Parameters<typeof sandboxStore.getRepairTicket>) =>
      isLiveBackendActive()
        ? liveBackend.repair.getTicket(...args)
        : sandboxStore.getRepairTicket(...args),
    createAppointment: (...args: Parameters<typeof sandboxStore.createRepairAppointment>) =>
      isLiveBackendActive()
        ? liveBackend.repair.createAppointment(...args)
        : sandboxStore.createRepairAppointment(...args),
    approveQuote: (...args: Parameters<typeof sandboxStore.approveRepairQuote>) =>
      isLiveBackendActive()
        ? liveBackend.repair.approveQuote(...args)
        : sandboxStore.approveRepairQuote(...args),
    listRmaClaims: (...args: Parameters<typeof sandboxStore.listRmaClaims>) =>
      isLiveBackendActive()
        ? liveBackend.repair.listRmaClaims(...args)
        : sandboxStore.listRmaClaims(...args),
    openRmaClaim: (...args: Parameters<typeof sandboxStore.openRmaClaim>) =>
      isLiveBackendActive()
        ? liveBackend.repair.openRmaClaim(...args)
        : sandboxStore.openRmaClaim(...args),
  },
  admin: {
    listOrders: () =>
      isLiveBackendActive() ? liveBackend.admin.listOrders() : sandboxStore.listAdminOrders(),
    reviewFraudOrder: (...args: Parameters<typeof sandboxStore.reviewFraudOrder>) =>
      isLiveBackendActive()
        ? liveBackend.admin.reviewFraudOrder(...args)
        : sandboxStore.reviewFraudOrder(...args),
    advanceFulfillment: (...args: Parameters<typeof sandboxStore.advanceFulfillmentOrder>) =>
      isLiveBackendActive()
        ? liveBackend.admin.advanceFulfillment(...args)
        : sandboxStore.advanceFulfillmentOrder(...args),
    replayDlq: (...args: Parameters<typeof sandboxStore.replayDlqJob>) =>
      isLiveBackendActive()
        ? liveBackend.admin.replayDlq(...args)
        : sandboxStore.replayDlqJob(...args),
    checkInRepairDevice: (
      input: Parameters<typeof sandboxStore.checkInRepairDevice>[0] & {
        uploadedMedia?: Array<{ label: string; storagePath: string; sha256Hash: string }>;
      },
      staff: SessionUser,
      correlationId: string,
    ) =>
      isLiveBackendActive()
        ? liveBackend.admin.checkInRepairDevice(input, staff, correlationId)
        : sandboxStore.checkInRepairDevice(input, staff, correlationId),
    createRepairQuote: (...args: Parameters<typeof sandboxStore.createRepairQuote>) =>
      isLiveBackendActive()
        ? liveBackend.admin.createRepairQuote(...args)
        : sandboxStore.createRepairQuote(...args),
    advanceRepairTicket: (...args: Parameters<typeof sandboxStore.advanceRepairTicket>) =>
      isLiveBackendActive()
        ? liveBackend.admin.advanceRepairTicket(...args)
        : sandboxStore.advanceRepairTicket(...args),
    recordRepairQaStressTest: (
      ...args: Parameters<typeof sandboxStore.recordRepairQaStressTest>
    ) =>
      isLiveBackendActive()
        ? liveBackend.admin.recordRepairQaStressTest(...args)
        : sandboxStore.recordRepairQaStressTest(...args),
    settleRepairPayment: (...args: Parameters<typeof sandboxStore.settleRepairPayment>) =>
      isLiveBackendActive()
        ? liveBackend.admin.settleRepairPayment(...args)
        : sandboxStore.settleRepairPayment(...args),
    deliverRepairDevice: (...args: Parameters<typeof sandboxStore.deliverRepairDevice>) =>
      isLiveBackendActive()
        ? liveBackend.admin.deliverRepairDevice(...args)
        : sandboxStore.deliverRepairDevice(...args),
    registerDispatchedSerials: (
      ...args: Parameters<typeof sandboxStore.registerDispatchedSerials>
    ) =>
      isLiveBackendActive()
        ? liveBackend.admin.registerDispatchedSerials(...args)
        : sandboxStore.registerDispatchedSerials(...args),
    advanceRmaClaim: (...args: Parameters<typeof sandboxStore.advanceRmaClaim>) =>
      isLiveBackendActive()
        ? liveBackend.admin.advanceRmaClaim(...args)
        : sandboxStore.advanceRmaClaim(...args),
    listWorkshopFulfillmentItems: () =>
      isLiveBackendActive()
        ? liveBackend.admin.listWorkshopFulfillmentItems()
        : sandboxStore.listWorkshopFulfillmentItems(),
    getRepairOtpDebug: (ticketId: string) =>
      isLiveBackendActive()
        ? liveBackend.admin.getRepairOtpDebug(ticketId)
        : sandboxStore.getRepairOtpDebugForStaff(ticketId),
    listSuppliersAndFlags: () =>
      isLiveBackendActive()
        ? liveBackend.admin.listSuppliersAndFlags()
        : sandboxStore.listSuppliersAndFlags(),
    updateSupplierOrRuntimeFlags: (
      ...args: Parameters<typeof sandboxStore.updateSupplierOrRuntimeFlags>
    ) =>
      isLiveBackendActive()
        ? liveBackend.admin.updateSupplierOrRuntimeFlags(...args)
        : sandboxStore.updateSupplierOrRuntimeFlags(...args),
    adjustLocalStock: (...args: Parameters<typeof sandboxStore.adjustLocalStock>) =>
      isLiveBackendActive()
        ? liveBackend.admin.adjustLocalStock(...args)
        : sandboxStore.adjustLocalStock(...args),
    probeCtConnection: (options?: {
      sampleSku?: string | undefined;
      warehouseCode?: string | undefined;
    }) => probeCtConnectionFromEnv(options),
    syncCtCatalog: () => syncCtCatalogFromEnv(),
  },
  security: {
    SESSION_COOKIE_NAME,
    signSessionToken,
    verifySessionToken,
    resolveSessionFromRequest,
    requireAuthenticatedUser: assertAuthenticatedSession,
    requireStaffWithMFA: assertStaffSessionWithMFA,
    enforceRateLimit,
    signWebhookPayload,
    verifyHmacWebhook: verifyHmacWebhookSafe,
    verifyHmacWebhookStrict: verifyHmacWebhook,
    getWebhookSecret: resolveWebhookSecret,
    evaluateOrderFraudRisk,
    sanitizeExternalSupplierHtml,
    assertSafeExternalUrl,
    safeFetchExternalAsset,
    writeAuditLog,
    createHybridAuditLogWriter,
    hashIpAddress,
  },
  queue: {
    getModule: () =>
      isLiveBackendActive() ? liveBackend.queue.getModule() : getWebQueueModule(),
    relayPendingOutboxEvents: (batchSize = 25) =>
      isLiveBackendActive()
        ? liveBackend.queue.relayPendingOutboxEvents(batchSize)
        : getWebQueueModule().relayPendingOutboxEvents(batchSize),
    replayDeadLetterJob: (dlqId: string, adminActorId: string, correlationId?: string) =>
      isLiveBackendActive()
        ? liveBackend.queue.replayDeadLetterJob(dlqId, adminActorId, correlationId)
        : getWebQueueModule().replayDeadLetterJob(dlqId, adminActorId, { correlationId }),
    getKillSwitchSnapshot: () =>
      isLiveBackendActive()
        ? liveBackend.queue.getKillSwitchSnapshot()
        : getWebQueueModule().killSwitch.getSnapshot(),
  },
  observability: {
    getModule: () =>
      isLiveBackendActive()
        ? liveBackend.observability.getModule()
        : getWebObservabilityBaseModule(),
    createScopedLogger,
    getSnapshot: () =>
      isLiveBackendActive()
        ? liveBackend.observability.getSnapshot()
        : sandboxStore.getObservabilitySnapshot(),
    runDailyReconciliation: (
      ...args: Parameters<typeof sandboxStore.runDailyReconciliation>
    ) =>
      isLiveBackendActive()
        ? liveBackend.observability.runDailyReconciliation(...args)
        : sandboxStore.runDailyReconciliation(...args),
    evaluateSupplierHealth: (
      ...args: Parameters<typeof sandboxStore.evaluateSupplierHealth>
    ) =>
      isLiveBackendActive()
        ? liveBackend.observability.evaluateSupplierHealth(...args)
        : sandboxStore.evaluateSupplierHealth(...args),
    acknowledgeAlert: (...args: Parameters<typeof sandboxStore.acknowledgeObservabilityAlert>) =>
      isLiveBackendActive()
        ? liveBackend.observability.acknowledgeAlert(...args)
        : sandboxStore.acknowledgeObservabilityAlert(...args),
    emitTestRedactedLog: (...args: Parameters<typeof sandboxStore.emitTestRedactedLog>) =>
      isLiveBackendActive()
        ? liveBackend.observability.emitTestRedactedLog(...args)
        : sandboxStore.emitTestRedactedLog(...args),
  },
  taxBilling: {
    getModule: () =>
      isLiveBackendActive()
        ? liveBackend.taxBilling.getModule()
        : getWebTaxBillingBaseModule(),
    calculateTaxes: (...args: Parameters<typeof sandboxStore.calculateTaxes>) =>
      isLiveBackendActive()
        ? liveBackend.taxBilling.calculateTaxes(...args)
        : sandboxStore.calculateTaxes(...args),
    listCustomerProfiles: (
      ...args: Parameters<typeof sandboxStore.listCustomerTaxProfiles>
    ) =>
      isLiveBackendActive()
        ? liveBackend.taxBilling.listCustomerProfiles(...args)
        : sandboxStore.listCustomerTaxProfiles(...args),
    upsertCustomerProfile: (
      ...args: Parameters<typeof sandboxStore.upsertCustomerTaxProfile>
    ) =>
      isLiveBackendActive()
        ? liveBackend.taxBilling.upsertCustomerProfile(...args)
        : sandboxStore.upsertCustomerTaxProfile(...args),
    listOrderInvoices: (orderId: string, actor: SessionUser | null) =>
      isLiveBackendActive()
        ? liveBackend.taxBilling.listOrderInvoices(orderId, actor)
        : sandboxStore.listOrderInvoices(orderId, actor),
    emitOrderInvoice: (...args: Parameters<typeof sandboxStore.emitOrderInvoice>) =>
      isLiveBackendActive()
        ? liveBackend.taxBilling.emitOrderInvoice(...args)
        : sandboxStore.emitOrderInvoice(...args),
    cancelOrderInvoice: (...args: Parameters<typeof sandboxStore.cancelOrderInvoice>) =>
      isLiveBackendActive()
        ? liveBackend.taxBilling.cancelOrderInvoice(...args)
        : sandboxStore.cancelOrderInvoice(...args),
    getAdminSnapshot: () =>
      isLiveBackendActive()
        ? liveBackend.taxBilling.getAdminSnapshot()
        : sandboxStore.getTaxBillingSnapshot(),
  },
};

export type { SessionUser };
