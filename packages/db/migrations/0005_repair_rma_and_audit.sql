-- 0005_repair_rma_and_audit.sql
-- Repair workshop tickets, intake photos, versioned quotes (with isolated OTP challenges),
-- RMA claims, and immutable forensic audit log.

CREATE TABLE IF NOT EXISTS public.repair_tickets (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  tracking_code text NOT NULL UNIQUE,
  customer_id uuid NOT NULL,
  assigned_technician_id uuid,
  device_type text NOT NULL CHECK (device_type IN ('DESKTOP_PC', 'LAPTOP', 'GPU_COMPONENT', 'WORKSTATION')),
  device_brand_model text NOT NULL,
  reported_issue text NOT NULL,
  intake_checklist jsonb NOT NULL DEFAULT '[]'::jsonb,
  qa_notes text,
  status text NOT NULL DEFAULT 'INTAKE_DRAFT' CHECK (
    status IN (
      'INTAKE_DRAFT',
      'CHECKED_IN',
      'DIAGNOSING',
      'QUOTED_AWAITING_APPROVAL',
      'WAITING_PARTS',
      'REPAIR_IN_PROGRESS',
      'QA_STRESS_TESTING',
      'READY_FOR_PAYMENT_AND_PICKUP',
      'DELIVERED_UNDER_WARRANTY',
      'CANCELLED_RETURN_UNREPAIRED'
    )
  ),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_repair_tickets_customer_created ON public.repair_tickets (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_repair_tickets_status_created ON public.repair_tickets (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_repair_tickets_technician ON public.repair_tickets (assigned_technician_id) WHERE assigned_technician_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.repair_intake_media (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  repair_ticket_id uuid NOT NULL REFERENCES public.repair_tickets(id) ON DELETE RESTRICT,
  label text NOT NULL DEFAULT 'intake_photo',
  storage_path text NOT NULL,
  sha256_hash text NOT NULL,
  captured_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_repair_intake_media_ticket ON public.repair_intake_media (repair_ticket_id);

CREATE TABLE IF NOT EXISTS public.repair_quotes (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  repair_ticket_id uuid NOT NULL REFERENCES public.repair_tickets(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  status text NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (
    status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SUPERSEDED')
  ),
  parts_subtotal_cents bigint NOT NULL DEFAULT 0 CHECK (parts_subtotal_cents >= 0),
  labor_subtotal_cents bigint NOT NULL DEFAULT 0 CHECK (labor_subtotal_cents >= 0),
  tax_total_cents bigint NOT NULL DEFAULT 0 CHECK (tax_total_cents >= 0),
  total_cents bigint NOT NULL CHECK (total_cents >= 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  approved_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_repair_quotes_ticket_version UNIQUE (repair_ticket_id, version)
);

CREATE INDEX IF NOT EXISTS idx_repair_quotes_ticket_id ON public.repair_quotes (repair_ticket_id);

-- Isolated OTP hashes so customers querying repair_quotes via RLS never read approval_otp_hash
CREATE TABLE IF NOT EXISTS public.repair_quote_otp_challenges (
  repair_quote_id uuid PRIMARY KEY REFERENCES public.repair_quotes(id) ON DELETE CASCADE,
  approval_otp_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.repair_quote_lines (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  repair_quote_id uuid NOT NULL REFERENCES public.repair_quotes(id) ON DELETE RESTRICT,
  line_type text NOT NULL CHECK (line_type IN ('PART_LOCAL', 'PART_DROPSHIP', 'LABOR')),
  master_product_id uuid REFERENCES public.master_products(id) ON DELETE RESTRICT,
  description text NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  unit_cents bigint NOT NULL CHECK (unit_cents >= 0),
  tax_bps integer NOT NULL DEFAULT 1600 CHECK (tax_bps >= 0 AND tax_bps <= 5000),
  warranty_days integer NOT NULL DEFAULT 90 CHECK (warranty_days >= 0)
);

CREATE INDEX IF NOT EXISTS idx_repair_quote_lines_quote_id ON public.repair_quote_lines (repair_quote_id);
CREATE INDEX IF NOT EXISTS idx_repair_quote_lines_product_id ON public.repair_quote_lines (master_product_id) WHERE master_product_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.rma_cases (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  fulfillment_item_id uuid REFERENCES public.fulfillment_items(id) ON DELETE RESTRICT,
  repair_ticket_id uuid REFERENCES public.repair_tickets(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL,
  serial_number text NOT NULL,
  claim_scope text NOT NULL CHECK (claim_scope IN ('SUPPLIER_DOA', 'MANUFACTURER_WARRANTY', 'WORKSHOP_LABOR_WARRANTY')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'OPENED' CHECK (
    status IN ('OPENED', 'VALIDATING_SERIAL', 'RETURN_LABEL_ISSUED', 'RESOLVED_REPLACEMENT', 'REJECTED')
  ),
  supplier_rma_id text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT chk_rma_has_origin CHECK (fulfillment_item_id IS NOT NULL OR repair_ticket_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_rma_cases_customer ON public.rma_cases (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rma_cases_fo_item ON public.rma_cases (fulfillment_item_id) WHERE fulfillment_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rma_cases_repair ON public.rma_cases (repair_ticket_id) WHERE repair_ticket_id IS NOT NULL;

-- Link foreign keys that point to repair_tickets
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_fulfillment_orders_repair_ticket'
      AND conrelid = 'public.fulfillment_orders'::regclass
  ) THEN
    ALTER TABLE public.fulfillment_orders
      ADD CONSTRAINT fk_fulfillment_orders_repair_ticket
      FOREIGN KEY (linked_repair_ticket_id) REFERENCES public.repair_tickets(id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_item_serial_numbers_repair_ticket'
      AND conrelid = 'public.item_serial_numbers'::regclass
  ) THEN
    ALTER TABLE public.item_serial_numbers
      ADD CONSTRAINT fk_item_serial_numbers_repair_ticket
      FOREIGN KEY (repair_ticket_id) REFERENCES public.repair_tickets(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- Append-only forensic audit log (R-SEC-08)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid,
  actor_role text,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before_state jsonb,
  after_state jsonb,
  ip_hash text,
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON public.audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs (actor_id, created_at DESC) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_audit_logs_corr ON public.audit_logs (correlation_id);

CREATE TRIGGER trg_repair_tickets_updated_at
  BEFORE UPDATE ON public.repair_tickets
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

CREATE TRIGGER trg_rma_cases_updated_at
  BEFORE UPDATE ON public.rma_cases
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();
