-- 0003_orders_fulfillment_and_reservations.sql
-- Carts, parent orders, atomic inventory reservations with TTL,
-- split fulfillment sub-orders (with integer supplier_numeric_ref for CT-Connect),
-- idempotent supplier purchase attempts, tracking, and serial traceability.

CREATE TABLE IF NOT EXISTS public.carts (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  customer_id uuid NOT NULL,
  is_pc_build boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CONVERTED', 'ABANDONED')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_carts_customer_status ON public.carts (customer_id, status);

CREATE TABLE IF NOT EXISTS public.cart_items (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  cart_id uuid NOT NULL REFERENCES public.carts(id) ON DELETE CASCADE,
  master_product_id uuid NOT NULL REFERENCES public.master_products(id) ON DELETE RESTRICT,
  qty integer NOT NULL CHECK (qty > 0 AND qty <= 100),
  build_group_id uuid,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_cart_items_cart_product UNIQUE (cart_id, master_product_id)
);

CREATE INDEX IF NOT EXISTS idx_cart_items_cart_id ON public.cart_items (cart_id);
CREATE INDEX IF NOT EXISTS idx_cart_items_product_id ON public.cart_items (master_product_id);

CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  order_number text NOT NULL UNIQUE DEFAULT ('ORD-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 10))),
  customer_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT_CART' CHECK (
    status IN (
      'DRAFT_CART',
      'RESERVED_PENDING_PAYMENT',
      'PAYMENT_ACTION_REQUIRED',
      'EXPIRED_RELEASED',
      'PAID_VERIFYING_FRAUD',
      'MANUAL_FRAUD_REVIEW',
      'FULFILLMENT_IN_PROGRESS',
      'PARTIALLY_FULFILLED',
      'PARTIALLY_REFUNDED',
      'COMPLETED',
      'CANCELLED_REFUNDED'
    )
  ),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  subtotal_cents bigint NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  shipping_cents bigint NOT NULL DEFAULT 0 CHECK (shipping_cents >= 0),
  tax_cents bigint NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  total_cents bigint NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  fraud_risk_score integer NOT NULL DEFAULT 0 CHECK (fraud_risk_score >= 0 AND fraud_risk_score <= 100),
  fraud_risk_level text NOT NULL DEFAULT 'LOW' CHECK (fraud_risk_level IN ('LOW', 'MEDIUM', 'HIGH')),
  fraud_triggered_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  shipping_address jsonb NOT NULL,
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_orders_customer_created ON public.orders (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status_created ON public.orders (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.inventory_reservations (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  master_product_id uuid NOT NULL REFERENCES public.master_products(id) ON DELETE RESTRICT,
  source_type text NOT NULL CHECK (source_type IN ('LOCAL', 'DROPSHIP')),
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  qty integer NOT NULL CHECK (qty > 0),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'COMMITTED', 'EXPIRED', 'RELEASED')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_inventory_reservations_order_id
  ON public.inventory_reservations (order_id);
CREATE INDEX IF NOT EXISTS idx_inventory_reservations_active_expires
  ON public.inventory_reservations (status, expires_at)
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_inventory_reservations_product_source
  ON public.inventory_reservations (master_product_id, source_type)
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_inventory_reservations_supplier_id
  ON public.inventory_reservations (supplier_id)
  WHERE supplier_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.fulfillment_orders (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  supplier_numeric_ref bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  fulfillment_type text NOT NULL CHECK (fulfillment_type IN ('LOCAL_WAREHOUSE', 'DROPSHIP_SUPPLIER', 'LOCAL_ASSEMBLY')),
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  warehouse_code text NOT NULL DEFAULT 'LOCAL',
  supplier_order_id text,
  linked_repair_ticket_id uuid,
  status text NOT NULL DEFAULT 'PENDING_ROUTING' CHECK (
    status IN (
      'PENDING_ROUTING',
      'QUEUED_FOR_SUPPLIER',
      'PICKING_LOCAL',
      'WAITING_BUILD_BENCH',
      'SUPPLIER_ACCEPTED',
      'SUPPLIER_FAILED_RETRY',
      'REROUTING_BACKUP_SUPPLIER',
      'FAILED_REQUIRES_REFUND',
      'READY_FOR_PICKUP_OR_COURIER',
      'IN_TRANSIT',
      'DELIVERED',
      'RMA_OPENED'
    )
  ),
  routing_decision_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  shipping_cents bigint NOT NULL DEFAULT 0 CHECK (shipping_cents >= 0),
  cost_total_cents bigint NOT NULL DEFAULT 0 CHECK (cost_total_cents >= 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_fulfillment_orders_order_id ON public.fulfillment_orders (order_id);
CREATE INDEX IF NOT EXISTS idx_fulfillment_orders_status_created ON public.fulfillment_orders (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fulfillment_orders_supplier_id ON public.fulfillment_orders (supplier_id) WHERE supplier_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fulfillment_orders_repair_ticket ON public.fulfillment_orders (linked_repair_ticket_id) WHERE linked_repair_ticket_id IS NOT NULL;

-- Immutable snapshot of agreed supplier cost & retail price at purchase time (R-DROP-07)
CREATE TABLE IF NOT EXISTS public.fulfillment_items (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  fulfillment_order_id uuid NOT NULL REFERENCES public.fulfillment_orders(id) ON DELETE RESTRICT,
  master_product_id uuid NOT NULL REFERENCES public.master_products(id) ON DELETE RESTRICT,
  supplier_sku_snapshot text,
  qty integer NOT NULL CHECK (qty > 0),
  unit_retail_cents bigint NOT NULL CHECK (unit_retail_cents >= 0),
  snapshot_unit_cost_cents bigint NOT NULL CHECK (snapshot_unit_cost_cents >= 0),
  snapshot_currency text NOT NULL DEFAULT 'MXN' CHECK (snapshot_currency IN ('MXN', 'USD')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_fulfillment_items_order_id ON public.fulfillment_items (fulfillment_order_id);
CREATE INDEX IF NOT EXISTS idx_fulfillment_items_product_id ON public.fulfillment_items (master_product_id);

CREATE TABLE IF NOT EXISTS public.supplier_purchase_attempts (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  fulfillment_order_id uuid NOT NULL REFERENCES public.fulfillment_orders(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  status text NOT NULL CHECK (status IN ('STARTED', 'SUCCEEDED', 'FAILED_RETRYABLE', 'FAILED_FINAL')),
  request_payload jsonb,
  response_payload jsonb,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_supplier_purchase_attempts_fo_id
  ON public.supplier_purchase_attempts (fulfillment_order_id, attempt_number);

CREATE TABLE IF NOT EXISTS public.shipment_trackings (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  fulfillment_order_id uuid NOT NULL REFERENCES public.fulfillment_orders(id) ON DELETE RESTRICT,
  carrier text NOT NULL,
  tracking_number text NOT NULL,
  label_status text NOT NULL DEFAULT 'CREATED',
  tracking_events jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_synced_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_shipment_tracking_carrier_num UNIQUE (carrier, tracking_number)
);

CREATE INDEX IF NOT EXISTS idx_shipment_trackings_fo_id ON public.shipment_trackings (fulfillment_order_id);

CREATE TABLE IF NOT EXISTS public.item_serial_numbers (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  fulfillment_item_id uuid REFERENCES public.fulfillment_items(id) ON DELETE RESTRICT,
  repair_ticket_id uuid,
  master_product_id uuid NOT NULL REFERENCES public.master_products(id) ON DELETE RESTRICT,
  serial_number text NOT NULL,
  invoice_folio text,
  recorded_by uuid,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_item_serial_product_serial UNIQUE (master_product_id, serial_number)
);

CREATE INDEX IF NOT EXISTS idx_item_serial_numbers_fo_item ON public.item_serial_numbers (fulfillment_item_id) WHERE fulfillment_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_item_serial_numbers_repair ON public.item_serial_numbers (repair_ticket_id) WHERE repair_ticket_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_item_serial_numbers_serial ON public.item_serial_numbers (serial_number);

CREATE TRIGGER trg_carts_updated_at
  BEFORE UPDATE ON public.carts
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER trg_inventory_reservations_updated_at
  BEFORE UPDATE ON public.inventory_reservations
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER trg_fulfillment_orders_updated_at
  BEFORE UPDATE ON public.fulfillment_orders
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();
