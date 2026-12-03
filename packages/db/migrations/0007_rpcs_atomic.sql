-- 0007_rpcs_atomic.sql
-- Critical atomic PL/pgSQL RPCs:
-- 1) record_balanced_ledger_tx (R-PAY-04)
-- 2) reserve_inventory_atomic (R-DB-01, deadlock-free ascending lock ordering)
-- 3) commit_payment_and_emit_outbox (R-PAY-02, R-ARCH-05)
-- 4) release_expired_reservations (SKIP LOCKED batch release)
--
-- Security posture: SECURITY INVOKER + SET search_path = '' + REVOKE EXECUTE from anon/authenticated;
-- strictly executable by service_role / server workers only.

CREATE OR REPLACE FUNCTION public.record_balanced_ledger_tx(
  p_reference_type text,
  p_reference_id text,
  p_currency text,
  p_correlation_id uuid,
  p_entries jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tx_id uuid;
  v_debit_sum bigint := 0;
  v_credit_sum bigint := 0;
  v_entry jsonb;
  v_direction text;
  v_account_code text;
  v_amount bigint;
BEGIN
  IF p_currency NOT IN ('MXN', 'USD') THEN
    RAISE EXCEPTION 'INVALID_CURRENCY: %', p_currency USING ERRCODE = '22023';
  END IF;

  IF p_entries IS NULL OR pg_catalog.jsonb_typeof(p_entries) <> 'array' OR pg_catalog.jsonb_array_length(p_entries) < 2 THEN
    RAISE EXCEPTION 'UNBALANCED_LEDGER_TX: at least 2 entries are required' USING ERRCODE = '22023';
  END IF;

  FOR v_entry IN SELECT value FROM pg_catalog.jsonb_array_elements(p_entries)
  LOOP
    v_direction := v_entry ->> 'direction';
    v_account_code := v_entry ->> 'accountCode';
    v_amount := (v_entry ->> 'amountCents')::bigint;

    IF v_amount IS NULL OR v_amount <= 0 THEN
      RAISE EXCEPTION 'INVALID_LEDGER_AMOUNT: must be positive integer cents' USING ERRCODE = '22023';
    END IF;

    IF v_direction = 'DEBIT' THEN
      v_debit_sum := v_debit_sum + v_amount;
    ELSIF v_direction = 'CREDIT' THEN
      v_credit_sum := v_credit_sum + v_amount;
    ELSE
      RAISE EXCEPTION 'INVALID_LEDGER_DIRECTION: %', v_direction USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF v_debit_sum <= 0 OR v_debit_sum <> v_credit_sum THEN
    RAISE EXCEPTION 'UNBALANCED_LEDGER_TX: debit (%) != credit (%)', v_debit_sum, v_credit_sum
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.ledger_transactions (reference_type, reference_id, currency, correlation_id)
  VALUES (p_reference_type, p_reference_id, p_currency, p_correlation_id)
  RETURNING id INTO v_tx_id;

  INSERT INTO public.ledger_entries (transaction_id, account_code, direction, amount_cents, currency)
  SELECT
    v_tx_id,
    e ->> 'accountCode',
    e ->> 'direction',
    (e ->> 'amountCents')::bigint,
    p_currency
  FROM pg_catalog.jsonb_array_elements(p_entries) AS e;

  RETURN v_tx_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_inventory_atomic(
  p_order_id uuid,
  p_items jsonb,
  p_ttl_minutes integer DEFAULT 15
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_expires_at timestamptz;
  v_item record;
  v_available integer;
  v_active_dropship integer;
  v_offer_id uuid;
  v_reservations jsonb := '[]'::jsonb;
  v_res_id uuid;
BEGIN
  IF p_ttl_minutes IS NULL OR p_ttl_minutes < 1 OR p_ttl_minutes > 120 THEN
    RAISE EXCEPTION 'INVALID_TTL_MINUTES: %', p_ttl_minutes USING ERRCODE = '22023';
  END IF;

  IF p_items IS NULL OR pg_catalog.jsonb_typeof(p_items) <> 'array' OR pg_catalog.jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'EMPTY_RESERVATION_ITEMS' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: %', p_order_id USING ERRCODE = 'P0002';
  END IF;

  IF v_order.status NOT IN ('DRAFT_CART', 'RESERVED_PENDING_PAYMENT') THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION: cannot reserve order in status %', v_order.status
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.inventory_reservations
    WHERE order_id = p_order_id AND status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'RESERVATION_ALREADY_ACTIVE: order % already holds active reservations', p_order_id
      USING ERRCODE = '23505';
  END IF;

  v_expires_at := pg_catalog.now() + pg_catalog.make_interval(mins => p_ttl_minutes);

  -- Aggregate duplicate product lines and acquire row locks strictly in ascending master_product_id order
  -- to eliminate AB-BA deadlocks across concurrent checkouts (R-DB-01).
  FOR v_item IN
    SELECT
      (elem ->> 'master_product_id')::uuid AS master_product_id,
      COALESCE(elem ->> 'source_type', 'LOCAL') AS source_type,
      NULLIF(elem ->> 'supplier_id', '')::uuid AS supplier_id,
      SUM((elem ->> 'qty')::integer)::integer AS qty
    FROM pg_catalog.jsonb_array_elements(p_items) AS elem
    GROUP BY 1, 2, 3
    ORDER BY 1 ASC, 2 ASC, 3 ASC NULLS FIRST
  LOOP
    IF v_item.qty IS NULL OR v_item.qty <= 0 THEN
      RAISE EXCEPTION 'INVALID_ITEM_QTY: product %', v_item.master_product_id USING ERRCODE = '22023';
    END IF;

    IF v_item.source_type = 'LOCAL' THEN
      SELECT (stock_on_hand - stock_reserved)
      INTO v_available
      FROM public.local_inventory
      WHERE master_product_id = v_item.master_product_id
      FOR UPDATE;

      IF NOT FOUND OR v_available < v_item.qty THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: product % local available % requested %',
          v_item.master_product_id, COALESCE(v_available, 0), v_item.qty
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE public.local_inventory
      SET stock_reserved = stock_reserved + v_item.qty,
          updated_at = pg_catalog.now()
      WHERE master_product_id = v_item.master_product_id;

    ELSIF v_item.source_type = 'DROPSHIP' THEN
      SELECT id, virtual_available_qty
      INTO v_offer_id, v_available
      FROM public.supplier_offers
      WHERE master_product_id = v_item.master_product_id
        AND (v_item.supplier_id IS NULL OR supplier_id = v_item.supplier_id)
        AND is_sellable = true
      ORDER BY virtual_available_qty DESC, id ASC
      LIMIT 1
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: no sellable dropship offer for product %',
          v_item.master_product_id USING ERRCODE = 'P0001';
      END IF;

      SELECT COALESCE(SUM(qty), 0)::integer
      INTO v_active_dropship
      FROM public.inventory_reservations
      WHERE master_product_id = v_item.master_product_id
        AND source_type = 'DROPSHIP'
        AND status = 'ACTIVE'
        AND expires_at > pg_catalog.now();

      IF (v_available - v_active_dropship) < v_item.qty THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: product % dropship available % requested %',
          v_item.master_product_id, GREATEST(v_available - v_active_dropship, 0), v_item.qty
          USING ERRCODE = 'P0001';
      END IF;
    ELSE
      RAISE EXCEPTION 'INVALID_SOURCE_TYPE: %', v_item.source_type USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.inventory_reservations (
      order_id,
      master_product_id,
      source_type,
      supplier_id,
      qty,
      status,
      expires_at
    )
    VALUES (
      p_order_id,
      v_item.master_product_id,
      v_item.source_type,
      v_item.supplier_id,
      v_item.qty,
      'ACTIVE',
      v_expires_at
    )
    RETURNING id INTO v_res_id;

    v_reservations := v_reservations || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'reservation_id', v_res_id,
        'master_product_id', v_item.master_product_id,
        'source_type', v_item.source_type,
        'qty', v_item.qty,
        'expires_at', v_expires_at
      )
    );
  END LOOP;

  UPDATE public.orders
  SET status = 'RESERVED_PENDING_PAYMENT',
      updated_at = pg_catalog.now()
  WHERE id = p_order_id;

  RETURN pg_catalog.jsonb_build_object(
    'order_id', p_order_id,
    'expires_at', v_expires_at,
    'reservations', v_reservations
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.commit_payment_and_emit_outbox(
  p_provider text,
  p_provider_event_id text,
  p_order_id uuid,
  p_amount_cents bigint,
  p_currency text,
  p_raw_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_webhook_id uuid;
  v_order public.orders%ROWTYPE;
  v_res record;
  v_ledger_tx_id uuid;
  v_outbox_id uuid;
  v_event_type text;
BEGIN
  v_event_type := COALESCE(p_raw_payload ->> 'type', 'payment_intent.succeeded');

  -- Idempotency barrier (R-PAY-02)
  INSERT INTO public.payment_webhook_events (provider, provider_event_id, event_type, payload)
  VALUES (p_provider, p_provider_event_id, v_event_type, COALESCE(p_raw_payload, '{}'::jsonb))
  ON CONFLICT (provider, provider_event_id) DO NOTHING
  RETURNING id INTO v_webhook_id;

  IF v_webhook_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'already_processed', true,
      'order_id', p_order_id
    );
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: %', p_order_id USING ERRCODE = 'P0002';
  END IF;

  IF v_order.status NOT IN ('RESERVED_PENDING_PAYMENT', 'PAYMENT_ACTION_REQUIRED') THEN
    RAISE EXCEPTION 'INVALID_STATE_TRANSITION: order % is in status %', p_order_id, v_order.status
      USING ERRCODE = 'P0001';
  END IF;

  IF v_order.total_cents <> p_amount_cents OR v_order.currency <> p_currency THEN
    RAISE EXCEPTION 'PAYMENT_AMOUNT_MISMATCH: expected % %, got % %',
      v_order.total_cents, v_order.currency, p_amount_cents, p_currency
      USING ERRCODE = 'P0001';
  END IF;

  -- Commit active reservations and deduct physical stock in deterministic ascending order
  FOR v_res IN
    SELECT id, master_product_id, source_type, qty
    FROM public.inventory_reservations
    WHERE order_id = p_order_id AND status = 'ACTIVE'
    ORDER BY master_product_id ASC, id ASC
    FOR UPDATE
  LOOP
    IF v_res.source_type = 'LOCAL' THEN
      UPDATE public.local_inventory
      SET stock_on_hand = stock_on_hand - v_res.qty,
          stock_reserved = stock_reserved - v_res.qty,
          updated_at = pg_catalog.now()
      WHERE master_product_id = v_res.master_product_id;
    END IF;

    UPDATE public.inventory_reservations
    SET status = 'COMMITTED',
        updated_at = pg_catalog.now()
    WHERE id = v_res.id;
  END LOOP;

  UPDATE public.orders
  SET status = 'PAID_VERIFYING_FRAUD',
      updated_at = pg_catalog.now()
  WHERE id = p_order_id;

  UPDATE public.payments
  SET status = 'captured',
      captured_cents = p_amount_cents,
      updated_at = pg_catalog.now()
  WHERE order_id = p_order_id
    AND status IN ('created', 'requires_action', 'authorized');

  v_ledger_tx_id := public.record_balanced_ledger_tx(
    'ORDER_PAYMENT_CAPTURE',
    p_order_id::text,
    p_currency,
    v_order.correlation_id,
    pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('accountCode', 'CASH_CLEARING', 'direction', 'DEBIT', 'amountCents', p_amount_cents),
      pg_catalog.jsonb_build_object('accountCode', 'REVENUE_HARDWARE', 'direction', 'CREDIT', 'amountCents', p_amount_cents)
    )
  );

  INSERT INTO public.outbox_events (
    topic,
    aggregate_type,
    aggregate_id,
    payload,
    correlation_id
  )
  VALUES (
    'ORDER_PAID_DISPATCH',
    'order',
    p_order_id,
    pg_catalog.jsonb_build_object(
      'topic', 'ORDER_PAID_DISPATCH',
      'orderId', p_order_id::text,
      'correlationId', v_order.correlation_id::text
    ),
    v_order.correlation_id
  )
  RETURNING id INTO v_outbox_id;

  RETURN pg_catalog.jsonb_build_object(
    'already_processed', false,
    'order_id', p_order_id,
    'ledger_transaction_id', v_ledger_tx_id,
    'outbox_event_id', v_outbox_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.release_expired_reservations(
  p_batch_limit integer DEFAULT 100
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_released_count integer := 0;
  v_res record;
BEGIN
  IF p_batch_limit IS NULL OR p_batch_limit < 1 OR p_batch_limit > 1000 THEN
    RAISE EXCEPTION 'INVALID_BATCH_LIMIT: %', p_batch_limit USING ERRCODE = '22023';
  END IF;

  FOR v_res IN
    SELECT id, order_id, master_product_id, source_type, qty
    FROM public.inventory_reservations
    WHERE status = 'ACTIVE' AND expires_at < pg_catalog.now()
    ORDER BY master_product_id ASC, id ASC
    LIMIT p_batch_limit
    FOR UPDATE SKIP LOCKED
  LOOP
    IF v_res.source_type = 'LOCAL' THEN
      UPDATE public.local_inventory
      SET stock_reserved = GREATEST(stock_reserved - v_res.qty, 0),
          updated_at = pg_catalog.now()
      WHERE master_product_id = v_res.master_product_id;
    END IF;

    UPDATE public.inventory_reservations
    SET status = 'EXPIRED',
        updated_at = pg_catalog.now()
    WHERE id = v_res.id;

    UPDATE public.orders
    SET status = 'EXPIRED_RELEASED',
        updated_at = pg_catalog.now()
    WHERE id = v_res.order_id
      AND status IN ('RESERVED_PENDING_PAYMENT', 'PAYMENT_ACTION_REQUIRED')
      AND NOT EXISTS (
        SELECT 1 FROM public.inventory_reservations ir
        WHERE ir.order_id = v_res.order_id AND ir.status = 'ACTIVE'
      );

    v_released_count := v_released_count + 1;
  END LOOP;

  RETURN v_released_count;
END;
$$;

-- Lock down RPC execution strictly to service_role (never executable directly by anon/authenticated)
REVOKE ALL ON FUNCTION public.record_balanced_ledger_tx(text, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_inventory_atomic(uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commit_payment_and_emit_outbox(text, text, uuid, bigint, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_expired_reservations(integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.record_balanced_ledger_tx(text, text, text, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_inventory_atomic(uuid, jsonb, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.commit_payment_and_emit_outbox(text, text, uuid, bigint, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_expired_reservations(integer) TO service_role;
