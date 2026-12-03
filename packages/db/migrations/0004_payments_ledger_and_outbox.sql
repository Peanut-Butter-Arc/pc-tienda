-- 0004_payments_ledger_and_outbox.sql
-- Payments (Stripe + MercadoPago), idempotent webhook store, partial refunds,
-- append-only double-entry ledger, transactional outbox, and DLQ.

CREATE TABLE IF NOT EXISTS public.payments (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  gateway text NOT NULL CHECK (gateway IN ('stripe', 'mercadopago')),
  gateway_payment_id text UNIQUE,
  payment_method_kind text NOT NULL DEFAULT 'card' CHECK (payment_method_kind IN ('card', 'spei', 'oxxo')),
  capture_mode text NOT NULL CHECK (capture_mode IN ('automatic', 'manual')),
  status text NOT NULL DEFAULT 'created' CHECK (
    status IN (
      'created',
      'requires_action',
      'authorized',
      'captured',
      'partially_refunded',
      'refunded',
      'disputed'
    )
  ),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  captured_cents bigint NOT NULL DEFAULT 0 CHECK (captured_cents >= 0),
  refunded_cents bigint NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  attempt_number integer NOT NULL DEFAULT 1 CHECK (attempt_number > 0),
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT chk_refunded_le_captured CHECK (refunded_cents <= captured_cents)
);

CREATE INDEX IF NOT EXISTS idx_payments_order_id ON public.payments (order_id);
CREATE INDEX IF NOT EXISTS idx_payments_status_created ON public.payments (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.payment_webhook_events (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  provider text NOT NULL CHECK (provider IN ('stripe', 'mercadopago')),
  provider_event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_payment_webhook_provider_event UNIQUE (provider, provider_event_id)
);

CREATE TABLE IF NOT EXISTS public.refunds (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  payment_id uuid NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
  fulfillment_order_id uuid REFERENCES public.fulfillment_orders(id) ON DELETE RESTRICT,
  gateway_refund_id text UNIQUE,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  reason text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_refunds_payment_id ON public.refunds (payment_id);
CREATE INDEX IF NOT EXISTS idx_refunds_fo_id ON public.refunds (fulfillment_order_id) WHERE fulfillment_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.ledger_transactions (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  reference_type text NOT NULL,
  reference_id text NOT NULL,
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  correlation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_ledger_transactions_ref ON public.ledger_transactions (reference_type, reference_id);
CREATE INDEX IF NOT EXISTS idx_ledger_transactions_corr ON public.ledger_transactions (correlation_id);

CREATE TABLE IF NOT EXISTS public.ledger_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transaction_id uuid NOT NULL REFERENCES public.ledger_transactions(id) ON DELETE RESTRICT,
  account_code text NOT NULL CHECK (
    account_code IN (
      'CASH_CLEARING',
      'REVENUE_HARDWARE',
      'REVENUE_SERVICE',
      'COGS_SUPPLIER',
      'TAX_PAYABLE_IVA',
      'GATEWAY_FEES',
      'RMA_RESERVE',
      'REFUNDS_PAYABLE'
    )
  ),
  direction text NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_tx_id ON public.ledger_entries (transaction_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_account_created ON public.ledger_entries (account_code, created_at DESC);

CREATE TABLE IF NOT EXISTS public.outbox_events (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  topic text NOT NULL CHECK (
    topic IN (
      'ORDER_PAID_DISPATCH',
      'SUBORDER_FAILED_REFUND',
      'REPAIR_PART_REQUESTED',
      'INVOICE_REQUESTED'
    )
  ),
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  payload jsonb NOT NULL,
  correlation_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DISPATCHED', 'FAILED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  dispatched_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_outbox_events_pending_avail
  ON public.outbox_events (status, available_at)
  WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_outbox_events_aggregate ON public.outbox_events (aggregate_type, aggregate_id);

CREATE TABLE IF NOT EXISTS public.processed_queue_jobs (
  idempotency_key text PRIMARY KEY,
  topic text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE IF NOT EXISTS public.dead_letter_jobs (
  id uuid PRIMARY KEY DEFAULT private.uuid_generate_v7(),
  outbox_event_id uuid REFERENCES public.outbox_events(id) ON DELETE RESTRICT,
  topic text NOT NULL,
  payload jsonb NOT NULL,
  error_message text NOT NULL,
  attempts integer NOT NULL CHECK (attempts >= 0),
  replayed_at timestamptz,
  replayed_by uuid,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_dead_letter_jobs_outbox_id ON public.dead_letter_jobs (outbox_event_id) WHERE outbox_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dead_letter_jobs_unreplayed ON public.dead_letter_jobs (created_at DESC) WHERE replayed_at IS NULL;

CREATE TRIGGER trg_payments_updated_at
  BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION private.set_updated_at();
