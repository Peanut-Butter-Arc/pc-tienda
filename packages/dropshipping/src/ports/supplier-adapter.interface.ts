import type {
  RawSupplierProduct,
  LiveSupplierQuote,
  SupplierPurchaseCommand,
  SupplierPurchaseAck,
  SupplierTrackingUpdate,
  SupplierRmaCommand,
  SupplierRmaAck,
} from '../contracts/types.js';

/**
 * Contrato único para todos los proveedores mayoristas (CT Internacional, CVA, Ingram, MockSandbox).
 */
export interface SupplierAdapter {
  readonly supplierId: string;
  readonly displayName: string;
  readonly supportsCustomShippingGuides?: boolean | undefined;

  fetchCatalogDelta(cursor?: string): AsyncIterable<RawSupplierProduct>;

  fetchLiveQuote(
    items: Array<{ supplierSku: string; qty: number }>,
    destZip: string,
  ): Promise<LiveSupplierQuote[]>;

  placePurchaseOrder(cmd: SupplierPurchaseCommand): Promise<SupplierPurchaseAck>;

  fetchOrderTracking(supplierOrderId: string): Promise<SupplierTrackingUpdate>;

  requestSupplierRma(cmd: SupplierRmaCommand): Promise<SupplierRmaAck>;
}
