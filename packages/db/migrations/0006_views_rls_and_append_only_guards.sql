-- 0006_views_rls_and_append_only_guards.sql
-- Enforces R-SEC-02 (RLS everywhere, app_metadata only, TO authenticated/anon, WITH CHECK on UPDATE,
-- security_invoker views), R-DB-07 (no physical DELETE on financial/operational records),
-- and least-privilege explicit GRANTs (post Oct 30, 2026 Data API behavior).

-- 1. Safe public view with security_invoker = true (zero PII, zero supplier costs)
CREATE OR REPLACE VIEW public.v_public_catalog_availability
WITH (security_invoker = true) AS
SELECT
  mp.id,
  mp.slug,
  mp.mpn,
  mp.brand,
  mp.name,
  mp.category,
  mp.short_description,
  mp.retail_price_cents,
  mp.currency,
  GREATEST(COALESCE(li.stock_on_hand - li.stock_reserved, 0), 0) AS local_available_qty,
  mp.dropship_available_qty,
  mp.is_sellable,
  CASE
    WHEN COALESCE(li.stock_on_hand - li.stock_reserved, 0) > 2 THEN 'IN_STOCK_LOCAL'
    WHEN COALESCE(li.stock_on_hand - li.stock_reserved, 0) > 0 THEN 'LOW_STOCK'
    WHEN mp.dropship_available_qty > 0 AND mp.is_sellable THEN 'IN_STOCK_DROPSHIP'
    ELSE 'OUT_OF_STOCK'
  END AS availability_status
FROM public.master_products mp
LEFT JOIN public.local_inventory li ON li.master_product_id = mp.id
WHERE mp.is_active = true;

-- 2. Enable RLS on ALL public tables
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_health ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_currency_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_runtime_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.master_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pc_component_specs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.local_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_sync_diffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fulfillment_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fulfillment_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_purchase_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipment_trackings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_serial_numbers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.processed_queue_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dead_letter_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_intake_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_quote_otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_quote_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rma_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- 3. Explicit least-privilege GRANTs (Data API safety + Oct 2026 Supabase defaults)
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- Public catalog read-only grants
GRANT SELECT ON public.master_products TO anon, authenticated;
GRANT SELECT ON public.pc_component_specs TO anon, authenticated;
GRANT SELECT ON public.local_inventory TO anon, authenticated;
GRANT SELECT ON public.v_public_catalog_availability TO anon, authenticated;

-- Authenticated operational read/write grants (row access still bounded by RLS)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.carts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cart_items TO authenticated;
GRANT SELECT ON public.orders, public.inventory_reservations, public.fulfillment_orders,
  public.fulfillment_items, public.shipment_trackings, public.item_serial_numbers,
  public.payments, public.refunds, public.repair_tickets, public.repair_intake_media,
  public.repair_quotes, public.repair_quote_lines, public.rma_cases TO authenticated;
GRANT INSERT, UPDATE ON public.repair_tickets, public.repair_intake_media,
  public.repair_quotes, public.repair_quote_lines, public.rma_cases TO authenticated;
GRANT SELECT ON public.suppliers, public.supplier_health, public.system_currency_rates,
  public.system_runtime_flags, public.supplier_offers, public.catalog_sync_diffs,
  public.supplier_purchase_attempts, public.payment_webhook_events,
  public.ledger_transactions, public.ledger_entries, public.outbox_events,
  public.dead_letter_jobs, public.audit_logs TO authenticated;
GRANT UPDATE ON public.system_runtime_flags TO authenticated;

-- 4. RLS Policies (ONLY app_metadata, NEVER user_metadata, NEVER auth.role(), wrap auth.uid()/auth.jwt() in SELECT)

-- Public active catalog (anon + authenticated)
CREATE POLICY "public_read_active_master_products"
  ON public.master_products FOR SELECT
  TO anon, authenticated
  USING (
    is_active = true
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
  );

CREATE POLICY "staff_write_master_products"
  ON public.master_products FOR ALL
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'))
  WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "public_read_pc_specs"
  ON public.pc_component_specs FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.master_products mp
      WHERE mp.id = pc_component_specs.master_product_id AND mp.is_active = true
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
  );

CREATE POLICY "public_read_local_inventory"
  ON public.local_inventory FOR SELECT
  TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.master_products mp
      WHERE mp.id = local_inventory.master_product_id AND mp.is_active = true
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops', 'warehouse')
  );

-- Internal supplier & financial ops tables (admin/ops only)
CREATE POLICY "staff_read_suppliers"
  ON public.suppliers FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_read_supplier_health"
  ON public.supplier_health FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_read_currency_rates"
  ON public.system_currency_rates FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_manage_runtime_flags"
  ON public.system_runtime_flags FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_update_runtime_flags"
  ON public.system_runtime_flags FOR UPDATE
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'))
  WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_read_supplier_offers"
  ON public.supplier_offers FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "staff_read_catalog_sync_diffs"
  ON public.catalog_sync_diffs FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

-- Carts (strict ownership)
CREATE POLICY "customer_manage_own_carts"
  ON public.carts FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = customer_id)
  WITH CHECK ((SELECT auth.uid()) = customer_id);

CREATE POLICY "customer_manage_own_cart_items"
  ON public.cart_items FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.carts c
      WHERE c.id = cart_items.cart_id AND c.customer_id = (SELECT auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.carts c
      WHERE c.id = cart_items.cart_id AND c.customer_id = (SELECT auth.uid())
    )
  );

-- Orders & sub-orders (customer reads own, staff reads/manages)
CREATE POLICY "orders_select_owner_or_staff"
  ON public.orders FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = customer_id
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops', 'warehouse')
  );

CREATE POLICY "reservations_select_owner_or_staff"
  ON public.inventory_reservations FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = inventory_reservations.order_id AND o.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
  );

CREATE POLICY "fulfillment_orders_select_owner_or_staff"
  ON public.fulfillment_orders FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = fulfillment_orders.order_id AND o.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops', 'warehouse', 'technician')
  );

CREATE POLICY "fulfillment_items_select_owner_or_staff"
  ON public.fulfillment_items FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.fulfillment_orders fo
      JOIN public.orders o ON o.id = fo.order_id
      WHERE fo.id = fulfillment_items.fulfillment_order_id
        AND o.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops', 'warehouse')
  );

CREATE POLICY "supplier_attempts_select_staff"
  ON public.supplier_purchase_attempts FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "shipment_trackings_select_owner_or_staff"
  ON public.shipment_trackings FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.fulfillment_orders fo
      JOIN public.orders o ON o.id = fo.order_id
      WHERE fo.id = shipment_trackings.fulfillment_order_id
        AND o.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops', 'warehouse')
  );

CREATE POLICY "serials_select_owner_or_staff"
  ON public.item_serial_numbers FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.fulfillment_items fi
      JOIN public.fulfillment_orders fo ON fo.id = fi.fulfillment_order_id
      JOIN public.orders o ON o.id = fo.order_id
      WHERE fi.id = item_serial_numbers.fulfillment_item_id
        AND o.customer_id = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1
      FROM public.repair_tickets rt
      WHERE rt.id = item_serial_numbers.repair_ticket_id
        AND rt.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops', 'warehouse', 'technician')
  );

-- Payments, Ledger, Outbox, Audit
CREATE POLICY "payments_select_owner_or_staff"
  ON public.payments FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = payments.order_id AND o.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
  );

CREATE POLICY "refunds_select_owner_or_staff"
  ON public.refunds FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.payments p
      JOIN public.orders o ON o.id = p.order_id
      WHERE p.id = refunds.payment_id AND o.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
  );

CREATE POLICY "webhooks_select_staff_only"
  ON public.payment_webhook_events FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "ledger_tx_select_staff_only"
  ON public.ledger_transactions FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "ledger_entries_select_staff_only"
  ON public.ledger_entries FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "outbox_select_staff_only"
  ON public.outbox_events FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "dlq_select_staff_only"
  ON public.dead_letter_jobs FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops'));

CREATE POLICY "audit_logs_select_admin_only"
  ON public.audit_logs FOR SELECT
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') = 'admin');

-- Repair tickets, media, quotes, RMA (R-SEC-02 exact pattern)
CREATE POLICY "repair_tickets_select_owner_or_staff"
  ON public.repair_tickets FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = customer_id
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
  );

CREATE POLICY "repair_tickets_insert_owner_or_staff"
  ON public.repair_tickets FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = customer_id
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
  );

CREATE POLICY "repair_tickets_update_staff_only"
  ON public.repair_tickets FOR UPDATE
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops'))
  WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops'));

CREATE POLICY "repair_intake_media_select_owner_or_staff"
  ON public.repair_intake_media FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.repair_tickets rt
      WHERE rt.id = repair_intake_media.repair_ticket_id
        AND rt.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
  );

CREATE POLICY "repair_intake_media_insert_staff_only"
  ON public.repair_intake_media FOR INSERT
  TO authenticated
  WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops'));

CREATE POLICY "repair_quotes_select_owner_or_staff"
  ON public.repair_quotes FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.repair_tickets rt
      WHERE rt.id = repair_quotes.repair_ticket_id
        AND rt.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
  );

CREATE POLICY "repair_quotes_write_staff_only"
  ON public.repair_quotes FOR INSERT
  TO authenticated
  WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops'));

CREATE POLICY "repair_quotes_update_staff_only"
  ON public.repair_quotes FOR UPDATE
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops'))
  WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops'));

CREATE POLICY "repair_quote_lines_select_owner_or_staff"
  ON public.repair_quote_lines FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.repair_quotes rq
      JOIN public.repair_tickets rt ON rt.id = rq.repair_ticket_id
      WHERE rq.id = repair_quote_lines.repair_quote_id
        AND rt.customer_id = (SELECT auth.uid())
    )
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
  );

CREATE POLICY "repair_quote_lines_insert_staff_only"
  ON public.repair_quote_lines FOR INSERT
  TO authenticated
  WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops'));

-- repair_quote_otp_challenges intentionally has NO policy for anon/authenticated (service_role only)

CREATE POLICY "rma_cases_select_owner_or_staff"
  ON public.rma_cases FOR SELECT
  TO authenticated
  USING (
    (SELECT auth.uid()) = customer_id
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
  );

CREATE POLICY "rma_cases_insert_owner_or_staff"
  ON public.rma_cases FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = customer_id
    OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
  );

CREATE POLICY "rma_cases_update_staff_only"
  ON public.rma_cases FOR UPDATE
  TO authenticated
  USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops'))
  WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops'));

-- 5. Physical protection against DELETE & mutation on append-only tables (R-DB-07, R-PAY-04, R-SEC-08)
CREATE OR REPLACE FUNCTION private.forbid_physical_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Physical DELETE is forbidden on % (R-DB-07); use soft status transitions instead.', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION private.forbid_append_only_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION '% on append-only table % is forbidden (R-PAY-04/R-SEC-08).', TG_OP, TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION private.forbid_physical_delete() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.forbid_append_only_mutation() FROM PUBLIC;

CREATE TRIGGER trg_no_delete_orders BEFORE DELETE ON public.orders FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
CREATE TRIGGER trg_no_delete_fulfillment_orders BEFORE DELETE ON public.fulfillment_orders FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
CREATE TRIGGER trg_no_delete_fulfillment_items BEFORE DELETE ON public.fulfillment_items FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
CREATE TRIGGER trg_no_delete_inventory_reservations BEFORE DELETE ON public.inventory_reservations FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
CREATE TRIGGER trg_no_delete_payments BEFORE DELETE ON public.payments FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
CREATE TRIGGER trg_no_delete_refunds BEFORE DELETE ON public.refunds FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
CREATE TRIGGER trg_no_delete_repair_tickets BEFORE DELETE ON public.repair_tickets FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();
CREATE TRIGGER trg_no_delete_item_serials BEFORE DELETE ON public.item_serial_numbers FOR EACH ROW EXECUTE FUNCTION private.forbid_physical_delete();

CREATE TRIGGER trg_append_only_ledger_entries BEFORE UPDATE OR DELETE ON public.ledger_entries FOR EACH ROW EXECUTE FUNCTION private.forbid_append_only_mutation();
CREATE TRIGGER trg_append_only_ledger_transactions BEFORE UPDATE OR DELETE ON public.ledger_transactions FOR EACH ROW EXECUTE FUNCTION private.forbid_append_only_mutation();
CREATE TRIGGER trg_append_only_audit_logs BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION private.forbid_append_only_mutation();
CREATE TRIGGER trg_append_only_payment_webhooks BEFORE UPDATE OR DELETE ON public.payment_webhook_events FOR EACH ROW EXECUTE FUNCTION private.forbid_append_only_mutation();
