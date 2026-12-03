-- 0011_observability_module8.sql
-- Module 8: Observability, Financial Triple-Match Reconciliation (R-PAY-07),
-- Supplier SLA Telemetry & Health Degradation, and Real-Time Operational Alerts.
-- Security posture: R-SEC-02 (RLS with app_metadata only, TO authenticated),
-- R-DB-06 (all FKs indexed), R-DB-07 (immutable append-only financial/audit artifacts),
-- SECURITY INVOKER + SET search_path = '' + zero SECURITY DEFINER in public.

-- 1. Extend public.supplier_health with Smart Router priority & SLA score
ALTER TABLE public.supplier_health
  ADD COLUMN IF NOT EXISTS priority_rank integer NOT NULL DEFAULT 10 CHECK (priority_rank >= 1 AND priority_rank <= 1000),
  ADD COLUMN IF NOT EXISTS sla_score integer NOT NULL DEFAULT 100 CHECK (sla_score >= 0 AND sla_score <= 100),
  ADD COLUMN IF NOT EXISTS p95_latency_ms integer NOT NULL DEFAULT 0 CHECK (p95_latency_ms >= 0),
  ADD COLUMN IF NOT EXISTS last_evaluated_at timestamptz;

-- 2. Gateway Settlements (Stripe / MercadoPago) for R-PAY-07 Triple Match
CREATE TABLE IF NOT EXISTS public.gateway_settlements (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  gateway text NOT NULL CHECK (gateway IN ('stripe', 'mercadopago')),
  settlement_ref text NOT NULL,
  order_id uuid REFERENCES public.orders(id) ON DELETE RESTRICT,
  payment_id uuid REFERENCES public.payments(id) ON DELETE RESTRICT,
  gateway_payment_id text,
  gross_cents bigint NOT NULL CHECK (gross_cents >= 0),
  fee_cents bigint NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  net_cents bigint NOT NULL CHECK (net_cents >= 0),
  refunded_cents bigint NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  settled_at timestamptz NOT NULL,
  settlement_date date NOT NULL,
  raw_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_gateway_settlement_ref UNIQUE (gateway, settlement_ref)
);

CREATE INDEX IF NOT EXISTS idx_gateway_settlements_date
  ON public.gateway_settlements (settlement_date, currency);
CREATE INDEX IF NOT EXISTS idx_gateway_settlements_order_id
  ON public.gateway_settlements (order_id)
  WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_gateway_settlements_payment_id
  ON public.gateway_settlements (payment_id)
  WHERE payment_id IS NOT NULL;

-- 3. Supplier Invoices / Charges for R-PAY-07 Triple Match
CREATE TABLE IF NOT EXISTS public.supplier_invoices (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  fulfillment_order_id uuid REFERENCES public.fulfillment_orders(id) ON DELETE RESTRICT,
  supplier_order_id text,
  invoice_folio text NOT NULL,
  cfdi_uuid text,
  billed_cents bigint NOT NULL CHECK (billed_cents >= 0),
  shipping_billed_cents bigint NOT NULL DEFAULT 0 CHECK (shipping_billed_cents >= 0),
  tax_cents bigint NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  billed_at timestamptz NOT NULL,
  invoice_date date NOT NULL,
  raw_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_supplier_invoice_folio UNIQUE (supplier_id, invoice_folio)
);

CREATE INDEX IF NOT EXISTS idx_supplier_invoices_date
  ON public.supplier_invoices (invoice_date, currency);
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_supplier_id
  ON public.supplier_invoices (supplier_id);
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_fo_id
  ON public.supplier_invoices (fulfillment_order_id)
  WHERE fulfillment_order_id IS NOT NULL;

-- 4. Daily Triple-Match Financial Reconciliation Reports (append-only, R-PAY-07 & R-DB-07)
CREATE TABLE IF NOT EXISTS public.financial_reconciliation_reports (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  target_date date NOT NULL,
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  status text NOT NULL CHECK (status IN ('MATCHED', 'DISCREPANCY_FOUND')),
  orders_paid_count integer NOT NULL CHECK (orders_paid_count >= 0),
  orders_paid_cents bigint NOT NULL CHECK (orders_paid_cents >= 0),
  gateway_settled_gross_cents bigint NOT NULL CHECK (gateway_settled_gross_cents >= 0),
  gateway_fees_cents bigint NOT NULL CHECK (gateway_fees_cents >= 0),
  gateway_settled_net_cents bigint NOT NULL CHECK (gateway_settled_net_cents >= 0),
  supplier_expected_cost_cents bigint NOT NULL CHECK (supplier_expected_cost_cents >= 0),
  supplier_invoiced_cents bigint NOT NULL CHECK (supplier_invoiced_cents >= 0),
  ledger_cash_debit_cents bigint NOT NULL CHECK (ledger_cash_debit_cents >= 0),
  ledger_revenue_credit_cents bigint NOT NULL CHECK (ledger_revenue_credit_cents >= 0),
  ledger_imbalance_cents bigint NOT NULL,
  discrepancy_cents bigint NOT NULL CHECK (discrepancy_cents >= 0),
  discrepancies jsonb NOT NULL DEFAULT '[]'::jsonb,
  alert_triggered boolean NOT NULL DEFAULT false,
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_fin_reconciliation_date_created
  ON public.financial_reconciliation_reports (target_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fin_reconciliation_status
  ON public.financial_reconciliation_reports (status, created_at DESC);

-- 5. Supplier SLA Metrics History (Módulo 8)
CREATE TABLE IF NOT EXISTS public.supplier_sla_metrics (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  total_dispatches integer NOT NULL CHECK (total_dispatches >= 0),
  accepted_dispatches integer NOT NULL CHECK (accepted_dispatches >= 0),
  stock_rejections integer NOT NULL CHECK (stock_rejections >= 0),
  http_5xx_or_timeouts integer NOT NULL CHECK (http_5xx_or_timeouts >= 0),
  rejection_rate_bps integer NOT NULL CHECK (rejection_rate_bps >= 0 AND rejection_rate_bps <= 10000),
  error_rate_bps integer NOT NULL CHECK (error_rate_bps >= 0 AND error_rate_bps <= 10000),
  p95_latency_ms integer NOT NULL DEFAULT 0 CHECK (p95_latency_ms >= 0),
  action_taken text NOT NULL CHECK (action_taken IN ('NONE', 'DEGRADED_PRIORITY', 'OPENED_CIRCUIT')),
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_supplier_sla_metrics_supplier_created
  ON public.supplier_sla_metrics (supplier_id, created_at DESC);

-- 6. Real-Time Observability Alerts Log (Slack/Discord/Email/P1, zero PII)
CREATE TABLE IF NOT EXISTS public.observability_alerts (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  severity text NOT NULL CHECK (severity IN ('P1', 'CRITICAL', 'WARNING', 'INFO')),
  category text NOT NULL CHECK (
    category IN ('RECONCILIATION_DISCREPANCY', 'SUPPLIER_HEALTH', 'DLQ', 'SECURITY', 'SYSTEM_SLA')
  ),
  title text NOT NULL,
  message text NOT NULL,
  channels_notified jsonb NOT NULL DEFAULT '[]'::jsonb,
  delivery_results jsonb NOT NULL DEFAULT '[]'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  correlation_id uuid NOT NULL,
  acknowledged_at timestamptz,
  acknowledged_by uuid,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_observability_alerts_severity_created
  ON public.observability_alerts (severity, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_observability_alerts_unacked
  ON public.observability_alerts (created_at DESC)
  WHERE acknowledged_at IS NULL;

-- 7. Enable RLS and lock down GRANTs (R-SEC-02)
ALTER TABLE public.gateway_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_reconciliation_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_sla_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.observability_alerts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.gateway_settlements,
  public.supplier_invoices,
  public.financial_reconciliation_reports,
  public.supplier_sla_metrics,
  public.observability_alerts
FROM PUBLIC, anon, authenticated;

GRANT ALL PRIVILEGES ON public.gateway_settlements,
  public.supplier_invoices,
  public.financial_reconciliation_reports,
  public.supplier_sla_metrics,
  public.observability_alerts
TO service_role;

GRANT SELECT ON public.gateway_settlements,
  public.supplier_invoices,
  public.financial_reconciliation_reports,
  public.supplier_sla_metrics,
  public.observability_alerts
TO authenticated;

GRANT UPDATE (acknowledged_at, acknowledged_by) ON public.observability_alerts TO authenticated;

CREATE POLICY "staff_read_gateway_settlements"
  ON public.gateway_settlements FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_read_supplier_invoices"
  ON public.supplier_invoices FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_read_reconciliation_reports"
  ON public.financial_reconciliation_reports FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_read_supplier_sla_metrics"
  ON public.supplier_sla_metrics FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_read_observability_alerts"
  ON public.observability_alerts FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_ack_observability_alerts"
  ON public.observability_alerts FOR UPDATE
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'))
  WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

-- 8. Immutability & anti-physical-DELETE guards (R-DB-07 / R-PAY-07)
CREATE TRIGGER trg_no_delete_gateway_settlements
  BEFORE DELETE ON public.gateway_settlements
  FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();

CREATE TRIGGER trg_no_delete_supplier_invoices
  BEFORE DELETE ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();

CREATE TRIGGER trg_append_only_financial_reconciliation_reports
  BEFORE UPDATE OR DELETE ON public.financial_reconciliation_reports
  FOR EACH ROW EXECUTE FUNCTION private.forbid_append_only_mutation();

CREATE TRIGGER trg_append_only_supplier_sla_metrics
  BEFORE UPDATE OR DELETE ON public.supplier_sla_metrics
  FOR EACH ROW EXECUTE FUNCTION private.forbid_append_only_mutation();

CREATE TRIGGER trg_no_delete_observability_alerts
  BEFORE DELETE ON public.observability_alerts
  FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
