-- 0010_repair_rma_module7.sql
-- Module 7: Workshop intake evidence, versioned repair quotes, isolated single-use OTP challenges,
-- serial number traceability, RMA claims lifecycle, PC assembly bench, and atomic PL/pgSQL RPCs.
-- Security posture: R-SEC-02 (RLS with app_metadata only), R-DB-07 (forbid physical DELETE),
-- SECURITY INVOKER + SET search_path = '' + service_role execute only.

-- 1. Expand public.repair_tickets for full Module 7 lifecycle + CUSTOM_PC_BUILD
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname, pg_catalog.pg_get_constraintdef(oid) AS def
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.repair_tickets'::regclass
      AND contype = 'c'
  LOOP
    IF v_con.def LIKE '%device_type%' THEN
      EXECUTE pg_catalog.format('ALTER TABLE public.repair_tickets DROP CONSTRAINT %I', v_con.conname);
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.repair_tickets
  ADD COLUMN IF NOT EXISTS captured_serials jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS linked_fulfillment_order_id uuid REFERENCES public.fulfillment_orders(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS approved_quote_id uuid REFERENCES public.repair_quotes(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS approved_quote_version integer,
  ADD COLUMN IF NOT EXISTS payment_settled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS delivery_signature_hash text,
  ADD COLUMN IF NOT EXISTS qa_result jsonb,
  ADD COLUMN IF NOT EXISTS timeline jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'chk_repair_tickets_device_type'
      AND conrelid = 'public.repair_tickets'::regclass
  ) THEN
    ALTER TABLE public.repair_tickets
      ADD CONSTRAINT chk_repair_tickets_device_type CHECK (
        device_type IN ('DESKTOP_PC', 'LAPTOP', 'GPU_COMPONENT', 'WORKSTATION', 'CUSTOM_PC_BUILD')
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_repair_tickets_linked_fo
  ON public.repair_tickets (linked_fulfillment_order_id)
  WHERE linked_fulfillment_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_repair_tickets_approved_quote
  ON public.repair_tickets (approved_quote_id)
  WHERE approved_quote_id IS NOT NULL;

-- 2. Expand public.repair_quotes & public.repair_quote_lines for strict R-REP-04 breakdown
ALTER TABLE public.repair_quotes
  ADD COLUMN IF NOT EXISTS parts_local_subtotal_cents bigint NOT NULL DEFAULT 0 CHECK (parts_local_subtotal_cents >= 0),
  ADD COLUMN IF NOT EXISTS parts_dropship_subtotal_cents bigint NOT NULL DEFAULT 0 CHECK (parts_dropship_subtotal_cents >= 0);

ALTER TABLE public.repair_quote_lines
  ADD COLUMN IF NOT EXISTS supplier_sku text;

-- 3. Expand public.item_serial_numbers for LOCAL, DROPSHIP and WORKSHOP_INSTALLED serials (R-REP-03)
ALTER TABLE public.item_serial_numbers
  ALTER COLUMN master_product_id DROP NOT NULL;

ALTER TABLE public.item_serial_numbers
  ADD COLUMN IF NOT EXISTS source_type text NOT NULL DEFAULT 'LOCAL',
  ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS supplier_order_id text,
  ADD COLUMN IF NOT EXISTS supplier_sku text,
  ADD COLUMN IF NOT EXISTS warranty_expires_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'chk_item_serial_numbers_source_type'
      AND conrelid = 'public.item_serial_numbers'::regclass
  ) THEN
    ALTER TABLE public.item_serial_numbers
      ADD CONSTRAINT chk_item_serial_numbers_source_type CHECK (
        source_type IN ('LOCAL', 'DROPSHIP', 'WORKSHOP_INSTALLED')
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_item_serial_numbers_serial_number
  ON public.item_serial_numbers (serial_number);

CREATE INDEX IF NOT EXISTS idx_item_serial_numbers_supplier_id
  ON public.item_serial_numbers (supplier_id)
  WHERE supplier_id IS NOT NULL;

-- 4. Expand public.rma_cases for full resolution channels & states
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname, pg_catalog.pg_get_constraintdef(oid) AS def
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.rma_cases'::regclass
      AND contype = 'c'
  LOOP
    IF v_con.def LIKE '%status%' THEN
      EXECUTE pg_catalog.format('ALTER TABLE public.rma_cases DROP CONSTRAINT %I', v_con.conname);
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.rma_cases
  ADD COLUMN IF NOT EXISTS resolution_channel text NOT NULL DEFAULT 'LOCAL_WORKSHOP',
  ADD COLUMN IF NOT EXISTS return_carrier text,
  ADD COLUMN IF NOT EXISTS return_tracking_number text,
  ADD COLUMN IF NOT EXISTS instructions text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'chk_rma_cases_status'
      AND conrelid = 'public.rma_cases'::regclass
  ) THEN
    ALTER TABLE public.rma_cases
      ADD CONSTRAINT chk_rma_cases_status CHECK (
        status IN (
          'OPENED',
          'VALIDATING_SERIAL',
          'RETURN_LABEL_ISSUED',
          'IN_INSPECTION',
          'RESOLVED_REPLACEMENT',
          'RESOLVED_REFUND',
          'REJECTED'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'chk_rma_cases_resolution_channel'
      AND conrelid = 'public.rma_cases'::regclass
  ) THEN
    ALTER TABLE public.rma_cases
      ADD CONSTRAINT chk_rma_cases_resolution_channel CHECK (
        resolution_channel IN ('DROPSHIP_SUPPLIER', 'LOCAL_WORKSHOP')
      );
  END IF;
END $$;

-- 5. Workshop PC Build Assembly Bench table (WAITING_BUILD_BENCH -> READY_FOR_PICKUP_OR_COURIER)
CREATE TABLE IF NOT EXISTS public.workshop_assembly_jobs (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  fulfillment_order_id uuid NOT NULL UNIQUE REFERENCES public.fulfillment_orders(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  assigned_technician_id uuid,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (
    status IN ('QUEUED', 'ASSEMBLING', 'QA_STRESS_TESTING', 'READY_FOR_PICKUP_OR_COURIER', 'CANCELLED')
  ),
  component_product_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  estimated_peak_wattage integer NOT NULL DEFAULT 0 CHECK (estimated_peak_wattage >= 0),
  recommended_psu_wattage integer NOT NULL DEFAULT 0 CHECK (recommended_psu_wattage >= 0),
  qa_result jsonb,
  assembled_serials jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_workshop_assembly_jobs_status
  ON public.workshop_assembly_jobs (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workshop_assembly_jobs_order_id
  ON public.workshop_assembly_jobs (order_id);

CREATE TRIGGER trg_workshop_assembly_jobs_updated_at
  BEFORE UPDATE ON public.workshop_assembly_jobs
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();

ALTER TABLE public.workshop_assembly_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.workshop_assembly_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON public.workshop_assembly_jobs TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.workshop_assembly_jobs TO authenticated;

CREATE POLICY "workshop_assembly_select_owner_or_staff"
  ON public.workshop_assembly_jobs FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = workshop_assembly_jobs.order_id
        AND o.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'warehouse', 'ops')
  );

CREATE POLICY "workshop_assembly_insert_staff_only"
  ON public.workshop_assembly_jobs FOR INSERT
  TO authenticated
  WITH CHECK (
    COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'warehouse', 'ops')
  );

CREATE POLICY "workshop_assembly_update_staff_only"
  ON public.workshop_assembly_jobs FOR UPDATE
  TO authenticated
  USING (
    COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'warehouse', 'ops')
  )
  WITH CHECK (
    COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'warehouse', 'ops')
  );

-- 6. Physical DELETE guards for Module 7 operational/warranty records (R-DB-07)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_no_delete_repair_quotes'
      AND tgrelid = 'public.repair_quotes'::regclass
  ) THEN
    CREATE TRIGGER trg_no_delete_repair_quotes
      BEFORE DELETE ON public.repair_quotes
      FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_no_delete_repair_quote_lines'
      AND tgrelid = 'public.repair_quote_lines'::regclass
  ) THEN
    CREATE TRIGGER trg_no_delete_repair_quote_lines
      BEFORE DELETE ON public.repair_quote_lines
      FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_no_delete_rma_cases'
      AND tgrelid = 'public.rma_cases'::regclass
  ) THEN
    CREATE TRIGGER trg_no_delete_rma_cases
      BEFORE DELETE ON public.rma_cases
      FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_no_delete_workshop_assembly_jobs'
      AND tgrelid = 'public.workshop_assembly_jobs'::regclass
  ) THEN
    CREATE TRIGGER trg_no_delete_workshop_assembly_jobs
      BEFORE DELETE ON public.workshop_assembly_jobs
      FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
  END IF;
END $$;

-- 7. Atomic PL/pgSQL RPCs for versioned quotes & single-use OTP consumption (R-REP-02 / Error Mortal #10)
CREATE OR REPLACE FUNCTION public.create_repair_quote_versioned(
  p_ticket_id uuid,
  p_quote_id uuid,
  p_technician_id uuid,
  p_currency text,
  p_parts_local_subtotal_cents bigint,
  p_parts_dropship_subtotal_cents bigint,
  p_labor_subtotal_cents bigint,
  p_tax_total_cents bigint,
  p_total_cents bigint,
  p_lines jsonb,
  p_otp_hash text,
  p_otp_expires_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_ticket public.repair_tickets%ROWTYPE;
  v_next_version integer;
  v_line jsonb;
  v_parts_total bigint;
BEGIN
  IF p_lines IS NULL OR pg_catalog.jsonb_typeof(p_lines) <> 'array' OR pg_catalog.jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'EMPTY_REPAIR_QUOTE' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_ticket
  FROM public.repair_tickets
  WHERE id = p_ticket_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'REPAIR_TICKET_NOT_FOUND: %', p_ticket_id USING ERRCODE = 'P0002';
  END IF;

  IF v_ticket.payment_settled THEN
    RAISE EXCEPTION 'QUOTE_LOCKED_AFTER_PAYMENT: ticket % already settled', p_ticket_id
      USING ERRCODE = 'P0001';
  END IF;

  IF v_ticket.status NOT IN ('DIAGNOSING', 'QUOTED_AWAITING_APPROVAL', 'WAITING_PARTS', 'REPAIR_IN_PROGRESS') THEN
    RAISE EXCEPTION 'INVALID_REPAIR_STATE_TRANSITION: cannot quote from status %', v_ticket.status
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.repair_quotes
  SET status = 'SUPERSEDED'
  WHERE repair_ticket_id = p_ticket_id
    AND status = 'PENDING_APPROVAL';

  SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_version
  FROM public.repair_quotes
  WHERE repair_ticket_id = p_ticket_id;

  v_parts_total := p_parts_local_subtotal_cents + p_parts_dropship_subtotal_cents;

  INSERT INTO public.repair_quotes (
    id,
    repair_ticket_id,
    version,
    status,
    parts_subtotal_cents,
    parts_local_subtotal_cents,
    parts_dropship_subtotal_cents,
    labor_subtotal_cents,
    tax_total_cents,
    total_cents,
    currency,
    created_by
  )
  VALUES (
    p_quote_id,
    p_ticket_id,
    v_next_version,
    'PENDING_APPROVAL',
    v_parts_total,
    p_parts_local_subtotal_cents,
    p_parts_dropship_subtotal_cents,
    p_labor_subtotal_cents,
    p_tax_total_cents,
    p_total_cents,
    p_currency,
    p_technician_id
  );

  FOR v_line IN SELECT value FROM pg_catalog.jsonb_array_elements(p_lines)
  LOOP
    INSERT INTO public.repair_quote_lines (
      id,
      repair_quote_id,
      line_type,
      master_product_id,
      supplier_sku,
      description,
      qty,
      unit_cents,
      tax_bps,
      warranty_days
    )
    VALUES (
      COALESCE(NULLIF(v_line ->> 'id', '')::uuid, private.uuid_generate_v7()),
      p_quote_id,
      v_line ->> 'lineType',
      NULLIF(v_line ->> 'productId', '')::uuid,
      NULLIF(v_line ->> 'supplierSku', ''),
      v_line ->> 'description',
      (v_line ->> 'quantity')::integer,
      (v_line ->> 'unitPriceCents')::bigint,
      COALESCE((v_line ->> 'taxBps')::integer, 1600),
      (v_line ->> 'warrantyDays')::integer
    );
  END LOOP;

  INSERT INTO public.repair_quote_otp_challenges (
    repair_quote_id,
    approval_otp_hash,
    expires_at
  )
  VALUES (
    p_quote_id,
    p_otp_hash,
    p_otp_expires_at
  )
  ON CONFLICT (repair_quote_id) DO UPDATE
  SET approval_otp_hash = EXCLUDED.approval_otp_hash,
      expires_at = EXCLUDED.expires_at,
      consumed_at = NULL;

  UPDATE public.repair_tickets
  SET status = 'QUOTED_AWAITING_APPROVAL',
      updated_at = pg_catalog.now()
  WHERE id = p_ticket_id;

  RETURN pg_catalog.jsonb_build_object(
    'quote_id', p_quote_id,
    'version', v_next_version,
    'status', 'QUOTED_AWAITING_APPROVAL'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_and_consume_repair_quote_otp(
  p_ticket_id uuid,
  p_quote_id uuid,
  p_provided_otp_hash text,
  p_decision text,
  p_requires_dropship boolean DEFAULT false,
  p_linked_fulfillment_order_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_ticket public.repair_tickets%ROWTYPE;
  v_quote public.repair_quotes%ROWTYPE;
  v_challenge public.repair_quote_otp_challenges%ROWTYPE;
  v_next_status text;
  v_now timestamptz := pg_catalog.now();
BEGIN
  IF p_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'INVALID_DECISION: %', p_decision USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_ticket
  FROM public.repair_tickets
  WHERE id = p_ticket_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'REPAIR_TICKET_NOT_FOUND: %', p_ticket_id USING ERRCODE = 'P0002';
  END IF;

  IF v_ticket.payment_settled THEN
    RAISE EXCEPTION 'QUOTE_LOCKED_AFTER_PAYMENT: ticket % already settled', p_ticket_id
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_quote
  FROM public.repair_quotes
  WHERE id = p_quote_id AND repair_ticket_id = p_ticket_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'REPAIR_QUOTE_NOT_FOUND: %', p_quote_id USING ERRCODE = 'P0002';
  END IF;

  IF v_quote.status <> 'PENDING_APPROVAL' THEN
    RAISE EXCEPTION 'QUOTE_NOT_PENDING: quote % is in status %', p_quote_id, v_quote.status
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_challenge
  FROM public.repair_quote_otp_challenges
  WHERE repair_quote_id = p_quote_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_OTP: no active OTP challenge for quote %', p_quote_id
      USING ERRCODE = 'P0001';
  END IF;

  IF v_challenge.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'INVALID_OTP: OTP already consumed (anti-replay)' USING ERRCODE = 'P0001';
  END IF;

  IF v_now > v_challenge.expires_at THEN
    RAISE EXCEPTION 'INVALID_OTP: OTP expired' USING ERRCODE = 'P0001';
  END IF;

  IF v_challenge.approval_otp_hash <> p_provided_otp_hash THEN
    RAISE EXCEPTION 'INVALID_OTP: mismatch' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.repair_quote_otp_challenges
  SET consumed_at = v_now
  WHERE repair_quote_id = p_quote_id;

  IF p_decision = 'REJECT' THEN
    v_next_status := 'CANCELLED_RETURN_UNREPAIRED';
    UPDATE public.repair_quotes
    SET status = 'REJECTED'
    WHERE id = p_quote_id;

    UPDATE public.repair_tickets
    SET status = v_next_status,
        updated_at = v_now
    WHERE id = p_ticket_id;

    RETURN pg_catalog.jsonb_build_object(
      'ticket_id', p_ticket_id,
      'quote_id', p_quote_id,
      'quote_version', v_quote.version,
      'decision', 'REJECT',
      'new_ticket_status', v_next_status,
      'linked_fulfillment_order_id', NULL,
      'approved_at', NULL
    );
  END IF;

  IF p_requires_dropship THEN
    v_next_status := 'WAITING_PARTS';
  ELSE
    v_next_status := 'REPAIR_IN_PROGRESS';
  END IF;

  UPDATE public.repair_quotes
  SET status = 'APPROVED',
      approved_at = v_now
  WHERE id = p_quote_id;

  UPDATE public.repair_tickets
  SET status = v_next_status,
      approved_quote_id = p_quote_id,
      approved_quote_version = v_quote.version,
      linked_fulfillment_order_id = COALESCE(p_linked_fulfillment_order_id, linked_fulfillment_order_id),
      updated_at = v_now
  WHERE id = p_ticket_id;

  RETURN pg_catalog.jsonb_build_object(
    'ticket_id', p_ticket_id,
    'quote_id', p_quote_id,
    'quote_version', v_quote.version,
    'decision', 'APPROVE',
    'new_ticket_status', v_next_status,
    'linked_fulfillment_order_id', COALESCE(p_linked_fulfillment_order_id, v_ticket.linked_fulfillment_order_id),
    'approved_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_repair_quote_versioned(uuid, uuid, uuid, text, bigint, bigint, bigint, bigint, bigint, jsonb, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_and_consume_repair_quote_otp(uuid, uuid, text, text, boolean, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_repair_quote_versioned(uuid, uuid, uuid, text, bigint, bigint, bigint, bigint, bigint, jsonb, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_and_consume_repair_quote_otp(uuid, uuid, text, text, boolean, uuid) TO service_role;
