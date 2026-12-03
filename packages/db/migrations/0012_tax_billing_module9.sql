-- 0012_tax_billing_module9.sql
-- Module 9: Dynamic Jurisdiction Tax Engine, Electronic Invoicing (CFDI 4.0 & US Sales Tax),
-- Customer Fiscal Profiles, and Immutable Documentary Retention Vault.
-- Security posture: R-SEC-02 (RLS with app_metadata only, TO authenticated, security_invoker view),
-- R-DB-06 (all FKs indexed), R-DB-07 (no physical DELETE, append-only archives & tax snapshots),
-- R-OPS-05 (forward-only idempotent migration).

-- 1. Customer Fiscal / Tax Profiles (CFDI 4.0 Receiver & US Tax Profiles)
CREATE TABLE IF NOT EXISTS public.customer_tax_profiles (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  customer_id uuid NOT NULL,
  country_code text NOT NULL DEFAULT 'MX' CHECK (country_code IN ('MX', 'US', 'OTHER')),
  tax_id text NOT NULL,
  legal_name text NOT NULL,
  tax_regime text NOT NULL DEFAULT '616',
  default_uso_cfdi text NOT NULL DEFAULT 'G01',
  fiscal_postal_code text NOT NULL,
  fiscal_state text NOT NULL DEFAULT '',
  fiscal_email text,
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_customer_tax_profiles_customer
  ON public.customer_tax_profiles (customer_id, is_active, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_tax_profiles_default
  ON public.customer_tax_profiles (customer_id)
  WHERE is_default = true AND is_active = true;

CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_tax_profiles_customer_tax_id
  ON public.customer_tax_profiles (customer_id, tax_id)
  WHERE is_active = true;

-- 2. Deterministic Tax Calculation Snapshots (append-only, R-ARCH-03 & R-REP-04)
CREATE TABLE IF NOT EXISTS public.tax_calculations (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  order_id uuid REFERENCES public.orders(id) ON DELETE RESTRICT,
  jurisdiction_country text NOT NULL,
  jurisdiction_state text NOT NULL,
  jurisdiction_postal_code text NOT NULL,
  tax_regime_code text NOT NULL,
  border_zone_applied boolean NOT NULL DEFAULT false,
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  price_includes_tax boolean NOT NULL DEFAULT true,
  subtotal_ex_tax_cents bigint NOT NULL CHECK (subtotal_ex_tax_cents >= 0),
  hardware_subtotal_ex_tax_cents bigint NOT NULL DEFAULT 0 CHECK (hardware_subtotal_ex_tax_cents >= 0),
  hardware_tax_cents bigint NOT NULL DEFAULT 0 CHECK (hardware_tax_cents >= 0),
  labor_subtotal_ex_tax_cents bigint NOT NULL DEFAULT 0 CHECK (labor_subtotal_ex_tax_cents >= 0),
  labor_tax_cents bigint NOT NULL DEFAULT 0 CHECK (labor_tax_cents >= 0),
  shipping_subtotal_ex_tax_cents bigint NOT NULL DEFAULT 0 CHECK (shipping_subtotal_ex_tax_cents >= 0),
  shipping_tax_cents bigint NOT NULL DEFAULT 0 CHECK (shipping_tax_cents >= 0),
  tax_total_cents bigint NOT NULL CHECK (tax_total_cents >= 0),
  grand_total_cents bigint NOT NULL CHECK (grand_total_cents >= 0),
  line_breakdown jsonb NOT NULL DEFAULT '[]'::jsonb,
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT chk_tax_calculations_sum CHECK (subtotal_ex_tax_cents + tax_total_cents = grand_total_cents)
);

CREATE INDEX IF NOT EXISTS idx_tax_calculations_order_id
  ON public.tax_calculations (order_id)
  WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tax_calculations_created
  ON public.tax_calculations (created_at DESC);

-- 3. Sequence for Sequential Fiscal Folios
CREATE SEQUENCE IF NOT EXISTS public.fiscal_invoice_folio_seq
  START WITH 1001
  INCREMENT BY 1
  NO MAXVALUE
  CACHE 1;

-- 4. Fiscal Electronic Invoices (CFDI 4.0 Ingreso/Egreso & US Sales Tax Receipt)
CREATE TABLE IF NOT EXISTS public.fiscal_invoices (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  payment_id uuid REFERENCES public.payments(id) ON DELETE RESTRICT,
  tax_calculation_id uuid REFERENCES public.tax_calculations(id) ON DELETE RESTRICT,
  tax_profile_id uuid REFERENCES public.customer_tax_profiles(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL,
  invoice_series text NOT NULL DEFAULT 'A',
  invoice_folio integer NOT NULL CHECK (invoice_folio > 0),
  document_type text NOT NULL CHECK (
    document_type IN ('CFDI_4_0_INGRESO', 'CFDI_4_0_EGRESO', 'US_SALES_TAX_RECEIPT', 'COMMERCIAL_EXPORT_INVOICE')
  ),
  status text NOT NULL DEFAULT 'STAMPED' CHECK (
    status IN ('PENDING_STAMP', 'STAMPED', 'CANCELLED', 'FAILED')
  ),
  fiscal_uuid text UNIQUE,
  pac_provider text NOT NULL DEFAULT 'mock_sandbox_pac',
  emitter_rfc text NOT NULL,
  emitter_name text NOT NULL,
  emitter_tax_regime text NOT NULL,
  emitter_postal_code text NOT NULL,
  receiver_tax_id text NOT NULL,
  receiver_name text NOT NULL,
  receiver_tax_regime text NOT NULL,
  receiver_postal_code text NOT NULL,
  uso_cfdi text NOT NULL DEFAULT 'G01',
  payment_form_sat text NOT NULL DEFAULT '04',
  payment_method_sat text NOT NULL DEFAULT 'PUE',
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  exchange_rate_micros bigint NOT NULL DEFAULT 1000000 CHECK (exchange_rate_micros > 0),
  subtotal_ex_tax_cents bigint NOT NULL CHECK (subtotal_ex_tax_cents >= 0),
  tax_total_cents bigint NOT NULL CHECK (tax_total_cents >= 0),
  grand_total_cents bigint NOT NULL CHECK (grand_total_cents >= 0),
  hardware_tax_cents bigint NOT NULL DEFAULT 0 CHECK (hardware_tax_cents >= 0),
  labor_tax_cents bigint NOT NULL DEFAULT 0 CHECK (labor_tax_cents >= 0),
  shipping_tax_cents bigint NOT NULL DEFAULT 0 CHECK (shipping_tax_cents >= 0),
  lines_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  supplier_cfdi_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  idempotency_key text NOT NULL UNIQUE,
  issued_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  retention_until timestamptz NOT NULL,
  cancelled_at timestamptz,
  cancellation_reason text,
  replacement_fiscal_uuid text,
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT chk_fiscal_invoices_totals CHECK (subtotal_ex_tax_cents + tax_total_cents = grand_total_cents),
  CONSTRAINT uq_fiscal_invoices_series_folio UNIQUE (invoice_series, invoice_folio)
);

CREATE INDEX IF NOT EXISTS idx_fiscal_invoices_order_id
  ON public.fiscal_invoices (order_id);
CREATE INDEX IF NOT EXISTS idx_fiscal_invoices_payment_id
  ON public.fiscal_invoices (payment_id)
  WHERE payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fiscal_invoices_tax_calc_id
  ON public.fiscal_invoices (tax_calculation_id)
  WHERE tax_calculation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fiscal_invoices_tax_profile_id
  ON public.fiscal_invoices (tax_profile_id)
  WHERE tax_profile_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fiscal_invoices_customer_issued
  ON public.fiscal_invoices (customer_id, issued_at DESC);

-- Guarantee at most 1 active stamped primary invoice per order (R-OPS-01 / CFDI anti-double-billing)
CREATE UNIQUE INDEX IF NOT EXISTS uq_fiscal_invoices_active_ingreso_order
  ON public.fiscal_invoices (order_id)
  WHERE document_type IN ('CFDI_4_0_INGRESO', 'US_SALES_TAX_RECEIPT', 'COMMERCIAL_EXPORT_INVOICE')
    AND status = 'STAMPED';

-- 5. Immutable Documentary Retention Vault (CFDI XML, Cadena Original, Timbre, SHA-256)
CREATE TABLE IF NOT EXISTS public.fiscal_document_archives (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  fiscal_invoice_id uuid NOT NULL REFERENCES public.fiscal_invoices(id) ON DELETE RESTRICT,
  artifact_kind text NOT NULL CHECK (
    artifact_kind IN ('CFDI_XML', 'CADENA_ORIGINAL', 'TIMBRE_JSON', 'PDF_DATA_JSON', 'CANCELLATION_ACK_XML')
  ),
  content_text text NOT NULL,
  sha256_hash text NOT NULL,
  sat_cert_number text,
  digital_seal text,
  retention_until timestamptz NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_fiscal_archives_invoice_kind UNIQUE (fiscal_invoice_id, artifact_kind)
);

CREATE INDEX IF NOT EXISTS idx_fiscal_archives_invoice_kind
  ON public.fiscal_document_archives (fiscal_invoice_id, artifact_kind);
CREATE INDEX IF NOT EXISTS idx_fiscal_archives_retention
  ON public.fiscal_document_archives (retention_until);

-- 6. Safe security_invoker view for order fiscal status (R-SEC-02)
CREATE OR REPLACE VIEW public.v_order_fiscal_summary
WITH (security_invoker = true) AS
SELECT
  fi.id AS invoice_id,
  fi.order_id,
  fi.customer_id,
  fi.document_type,
  fi.status,
  fi.fiscal_uuid,
  fi.invoice_series,
  fi.invoice_folio,
  fi.receiver_tax_id,
  fi.uso_cfdi,
  fi.subtotal_ex_tax_cents,
  fi.tax_total_cents,
  fi.grand_total_cents,
  fi.currency,
  fi.issued_at,
  fi.retention_until,
  fi.cancelled_at
FROM public.fiscal_invoices fi;

-- 7. Enable RLS and enforce least-privilege GRANTs (R-SEC-02)
ALTER TABLE public.customer_tax_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_calculations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_document_archives ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.customer_tax_profiles,
  public.tax_calculations,
  public.fiscal_invoices,
  public.fiscal_document_archives,
  public.v_order_fiscal_summary
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON SEQUENCE public.fiscal_invoice_folio_seq FROM PUBLIC, anon, authenticated;

GRANT ALL PRIVILEGES ON public.customer_tax_profiles,
  public.tax_calculations,
  public.fiscal_invoices,
  public.fiscal_document_archives,
  public.v_order_fiscal_summary
TO service_role;

GRANT USAGE, SELECT ON SEQUENCE public.fiscal_invoice_folio_seq TO service_role;

GRANT SELECT, INSERT, UPDATE ON public.customer_tax_profiles TO authenticated;
GRANT SELECT ON public.tax_calculations,
  public.fiscal_invoices,
  public.fiscal_document_archives,
  public.v_order_fiscal_summary
TO authenticated;

-- 8. RLS Policies (app_metadata ONLY, TO authenticated, wrapped auth.uid()/auth.jwt())

-- customer_tax_profiles
DROP POLICY IF EXISTS "customer_tax_profiles_select_owner_or_staff" ON public.customer_tax_profiles;
CREATE POLICY "customer_tax_profiles_select_owner_or_staff"
  ON public.customer_tax_profiles FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = customer_id
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
  );

DROP POLICY IF EXISTS "customer_tax_profiles_insert_owner" ON public.customer_tax_profiles;
CREATE POLICY "customer_tax_profiles_insert_owner"
  ON public.customer_tax_profiles FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT auth.uid()) = customer_id);

DROP POLICY IF EXISTS "customer_tax_profiles_update_owner" ON public.customer_tax_profiles;
CREATE POLICY "customer_tax_profiles_update_owner"
  ON public.customer_tax_profiles FOR UPDATE
  TO authenticated
  USING ((SELECT auth.uid()) = customer_id)
  WITH CHECK ((SELECT auth.uid()) = customer_id);

-- tax_calculations
DROP POLICY IF EXISTS "tax_calculations_select_owner_or_staff" ON public.tax_calculations;
CREATE POLICY "tax_calculations_select_owner_or_staff"
  ON public.tax_calculations FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = tax_calculations.order_id
        AND o.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
  );

-- fiscal_invoices
DROP POLICY IF EXISTS "fiscal_invoices_select_owner_or_staff" ON public.fiscal_invoices;
CREATE POLICY "fiscal_invoices_select_owner_or_staff"
  ON public.fiscal_invoices FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = customer_id
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
  );

-- fiscal_document_archives
DROP POLICY IF EXISTS "fiscal_document_archives_select_owner_or_staff" ON public.fiscal_document_archives;
CREATE POLICY "fiscal_document_archives_select_owner_or_staff"
  ON public.fiscal_document_archives FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.fiscal_invoices fi
      WHERE fi.id = fiscal_document_archives.fiscal_invoice_id
        AND fi.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
  );

-- 9. Triggers for updated_at, anti-physical-DELETE, and append-only immutability (R-DB-07)
DROP TRIGGER IF EXISTS trg_customer_tax_profiles_updated_at ON public.customer_tax_profiles;
CREATE TRIGGER trg_customer_tax_profiles_updated_at
  BEFORE UPDATE ON public.customer_tax_profiles
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

DROP TRIGGER IF EXISTS trg_fiscal_invoices_updated_at ON public.fiscal_invoices;
CREATE TRIGGER trg_fiscal_invoices_updated_at
  BEFORE UPDATE ON public.fiscal_invoices
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

DROP TRIGGER IF EXISTS trg_no_delete_customer_tax_profiles ON public.customer_tax_profiles;
CREATE TRIGGER trg_no_delete_customer_tax_profiles
  BEFORE DELETE ON public.customer_tax_profiles
  FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();

DROP TRIGGER IF EXISTS trg_append_only_tax_calculations ON public.tax_calculations;
CREATE TRIGGER trg_append_only_tax_calculations
  BEFORE UPDATE OR DELETE ON public.tax_calculations
  FOR EACH ROW EXECUTE FUNCTION private.forbid_append_only_mutation();

DROP TRIGGER IF EXISTS trg_no_delete_fiscal_invoices ON public.fiscal_invoices;
CREATE TRIGGER trg_no_delete_fiscal_invoices
  BEFORE DELETE ON public.fiscal_invoices
  FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();

DROP TRIGGER IF EXISTS trg_append_only_fiscal_document_archives ON public.fiscal_document_archives;
CREATE TRIGGER trg_append_only_fiscal_document_archives
  BEFORE UPDATE OR DELETE ON public.fiscal_document_archives
  FOR EACH ROW EXECUTE FUNCTION private.forbid_append_only_mutation();
