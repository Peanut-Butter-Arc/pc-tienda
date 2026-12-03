-- 0002_core_catalog_and_inventory.sql
-- Suppliers (CT Internacional + backup), currency rates, runtime kill-switches,
-- master catalog (MPN/EAN/UPC decoupled from suppliers), and local inventory.

CREATE TABLE IF NOT EXISTS public.suppliers (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  code text NOT NULL UNIQUE CHECK (code IN ('LOCAL_TIENDA', 'CT_INTERNACIONAL', 'CVA_BACKUP')),
  name text NOT NULL,
  adapter_type text NOT NULL CHECK (adapter_type IN ('LOCAL', 'REST_API', 'SFTP_XML', 'MOCK')),
  is_enabled boolean NOT NULL DEFAULT true,
  encrypted_credentials jsonb,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.supplier_health (
  supplier_id uuid PRIMARY KEY REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  circuit_state text NOT NULL DEFAULT 'CLOSED' CHECK (circuit_state IN ('CLOSED', 'OPEN', 'HALF_OPEN')),
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  rejection_rate_bps integer NOT NULL DEFAULT 0 CHECK (rejection_rate_bps >= 0 AND rejection_rate_bps <= 10000),
  last_opened_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.system_currency_rates (
  base_currency text NOT NULL CHECK (base_currency IN ('USD', 'MXN')),
  quote_currency text NOT NULL CHECK (quote_currency IN ('USD', 'MXN')),
  rate_micros bigint NOT NULL CHECK (rate_micros > 0),
  spread_bps integer NOT NULL DEFAULT 150 CHECK (spread_bps >= 0 AND spread_bps <= 5000),
  source text NOT NULL DEFAULT 'CT_CONNECT',
  fetched_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (base_currency, quote_currency)
);

CREATE TABLE IF NOT EXISTS public.system_runtime_flags (
  flag_key text PRIMARY KEY,
  flag_value jsonb NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.master_products (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  slug text NOT NULL UNIQUE,
  mpn text NOT NULL,
  brand text NOT NULL,
  ean text,
  upc text,
  codigo_sat text NOT NULL DEFAULT '43211500',
  name text NOT NULL,
  category text NOT NULL CHECK (
    category IN (
      'CPU', 'MOTHERBOARD', 'RAM', 'GPU', 'STORAGE', 'PSU',
      'CASE', 'COOLER', 'MONITOR', 'LAPTOP', 'PERIPHERAL', 'SERVICE'
    )
  ),
  short_description text NOT NULL DEFAULT '',
  description_sanitized text NOT NULL DEFAULT '',
  retail_price_cents bigint NOT NULL DEFAULT 0 CHECK (retail_price_cents >= 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  dropship_available_qty integer NOT NULL DEFAULT 0 CHECK (dropship_available_qty >= 0),
  is_sellable boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  warranty_months integer NOT NULL DEFAULT 12 CHECK (warranty_months >= 0),
  weight_grams integer NOT NULL DEFAULT 0 CHECK (weight_grams >= 0),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_master_products_brand_mpn UNIQUE (brand, mpn)
);

CREATE INDEX IF NOT EXISTS idx_master_products_active_category
  ON public.master_products (category, created_at DESC)
  WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_master_products_ean ON public.master_products (ean) WHERE ean IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_master_products_upc ON public.master_products (upc) WHERE upc IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.pc_component_specs (
  master_product_id uuid PRIMARY KEY REFERENCES public.master_products(id) ON DELETE RESTRICT,
  component_type text NOT NULL,
  specs jsonb NOT NULL DEFAULT '{}'::jsonb,
  tdp_watts integer NOT NULL DEFAULT 0 CHECK (tdp_watts >= 0),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

-- Physical inventory in local store (R-DB-02)
CREATE TABLE IF NOT EXISTS public.local_inventory (
  master_product_id uuid PRIMARY KEY REFERENCES public.master_products(id) ON DELETE RESTRICT,
  stock_on_hand integer NOT NULL DEFAULT 0 CHECK (stock_on_hand >= 0),
  stock_reserved integer NOT NULL DEFAULT 0 CHECK (stock_reserved >= 0),
  reorder_point integer NOT NULL DEFAULT 2 CHECK (reorder_point >= 0),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT chk_reserved_le_on_hand CHECK (stock_reserved <= stock_on_hand)
);

-- Internal supplier costs & safety buffer (never exposed to public/anon) (R-DROP-01..03)
CREATE TABLE IF NOT EXISTS public.supplier_offers (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  master_product_id uuid NOT NULL REFERENCES public.master_products(id) ON DELETE RESTRICT,
  supplier_sku text NOT NULL,
  warehouse_code text NOT NULL DEFAULT '01A',
  cost_cents bigint NOT NULL CHECK (cost_cents >= 0),
  currency text NOT NULL CHECK (currency IN ('MXN', 'USD')),
  promo_cost_cents bigint CHECK (promo_cost_cents IS NULL OR promo_cost_cents >= 0),
  promo_starts_at timestamptz,
  promo_ends_at timestamptz,
  raw_stock integer NOT NULL DEFAULT 0 CHECK (raw_stock >= 0),
  safety_buffer integer NOT NULL DEFAULT 2 CHECK (safety_buffer >= 0),
  virtual_available_qty integer GENERATED ALWAYS AS (GREATEST(raw_stock - safety_buffer, 0)) STORED,
  floor_price_cents bigint NOT NULL DEFAULT 0 CHECK (floor_price_cents >= 0),
  retail_price_cents bigint NOT NULL DEFAULT 0 CHECK (retail_price_cents >= 0),
  is_sellable boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_supplier_offers_sku_wh UNIQUE (supplier_id, supplier_sku, warehouse_code),
  CONSTRAINT chk_offer_floor_sellable CHECK (NOT is_sellable OR retail_price_cents >= floor_price_cents)
);

CREATE INDEX IF NOT EXISTS idx_supplier_offers_master_sellable
  ON public.supplier_offers (master_product_id, is_sellable)
  WHERE is_sellable = true;
CREATE INDEX IF NOT EXISTS idx_supplier_offers_supplier_id
  ON public.supplier_offers (supplier_id);

CREATE TABLE IF NOT EXISTS public.catalog_sync_diffs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  master_product_id uuid NOT NULL REFERENCES public.master_products(id) ON DELETE RESTRICT,
  changed_fields jsonb NOT NULL,
  coalesced_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  processed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_catalog_sync_diffs_pending
  ON public.catalog_sync_diffs (coalesced_at)
  WHERE processed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_catalog_sync_diffs_supplier
  ON public.catalog_sync_diffs (supplier_id);
CREATE INDEX IF NOT EXISTS idx_catalog_sync_diffs_product
  ON public.catalog_sync_diffs (master_product_id);

CREATE TRIGGER trg_suppliers_updated_at
  BEFORE UPDATE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER trg_supplier_health_updated_at
  BEFORE UPDATE ON public.supplier_health
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER trg_master_products_updated_at
  BEFORE UPDATE ON public.master_products
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER trg_local_inventory_updated_at
  BEFORE UPDATE ON public.local_inventory
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER trg_supplier_offers_updated_at
  BEFORE UPDATE ON public.supplier_offers
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();
