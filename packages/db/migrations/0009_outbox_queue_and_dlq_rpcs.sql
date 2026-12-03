-- 0009_outbox_queue_and_dlq_rpcs.sql
-- Module 6: Unified Outbox topics, durable queue lease/idempotency columns,
-- DLQ status & alert metadata, runtime kill-switch seed, and atomic PL/pgSQL RPCs.
-- Security posture: SECURITY INVOKER + SET search_path = '' + service_role execute only.

-- 1. Expand public.outbox_events constraints and add lease/error tracking
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname, pg_catalog.pg_get_constraintdef(oid) AS def
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.outbox_events'::regclass
      AND contype = 'c'
  LOOP
    IF v_con.def LIKE '%topic%' OR v_con.def LIKE '%status%' THEN
      EXECUTE pg_catalog.format('ALTER TABLE public.outbox_events DROP CONSTRAINT %I', v_con.conname);
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.outbox_events
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz;

ALTER TABLE public.outbox_events
  ADD CONSTRAINT chk_outbox_events_topic CHECK (
    topic IN (
      'ORDER_PAID_DISPATCH',
      'FULFILLMENT_RETRY_DISPATCH',
      'FULFILLMENT_DISPATCHED',
      'SUBORDER_FAILED_REFUND',
      'REPAIR_PART_REQUESTED',
      'REPAIR_PARTS_ARRIVED',
      'INVOICE_REQUESTED',
      'CATALOG_AVAILABILITY_CHANGED',
      'SHIPMENT_TRACKING_UPDATED',
      'SUPPLIER_CIRCUIT_OPENED'
    )
  );

ALTER TABLE public.outbox_events
  ADD CONSTRAINT chk_outbox_events_status CHECK (
    status IN ('PENDING', 'PROCESSING', 'DISPATCHED', 'FAILED')
  );

CREATE INDEX IF NOT EXISTS idx_outbox_events_claimable
  ON public.outbox_events (available_at, created_at)
  WHERE status IN ('PENDING', 'PROCESSING');

-- 2. Enhance public.processed_queue_jobs for concurrent lease + completion idempotency
ALTER TABLE public.processed_queue_jobs
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'COMPLETED',
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS correlation_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'chk_processed_queue_jobs_status'
      AND conrelid = 'public.processed_queue_jobs'::regclass
  ) THEN
    ALTER TABLE public.processed_queue_jobs
      ADD CONSTRAINT chk_processed_queue_jobs_status CHECK (status IN ('IN_PROGRESS', 'COMPLETED'));
  END IF;
END $$;

-- 3. Enhance public.dead_letter_jobs with status, correlation, source queue, and alert timestamp
ALTER TABLE public.dead_letter_jobs
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS correlation_id uuid,
  ADD COLUMN IF NOT EXISTS source_queue text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'PENDING_REPLAY',
  ADD COLUMN IF NOT EXISTS alert_sent_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'chk_dead_letter_jobs_status'
      AND conrelid = 'public.dead_letter_jobs'::regclass
  ) THEN
    ALTER TABLE public.dead_letter_jobs
      ADD CONSTRAINT chk_dead_letter_jobs_status CHECK (status IN ('PENDING_REPLAY', 'REPLAYED'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_dead_letter_jobs_status_created
  ON public.dead_letter_jobs (status, created_at DESC);

-- 4. Seed baseline runtime kill-switch flag safely
INSERT INTO public.system_runtime_flags (flag_key, flag_value)
VALUES ('dropshipping.enabled', '{"enabled": true}'::jsonb)
ON CONFLICT (flag_key) DO NOTHING;

-- 5. Atomic Outbox claim RPC (FOR UPDATE SKIP LOCKED)
CREATE OR REPLACE FUNCTION public.claim_pending_outbox_events(
  p_batch_size integer DEFAULT 50,
  p_lease_seconds integer DEFAULT 30
)
RETURNS SETOF public.outbox_events
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 500 THEN
    RAISE EXCEPTION 'INVALID_OUTBOX_BATCH_SIZE: %', p_batch_size USING ERRCODE = '22023';
  END IF;

  IF p_lease_seconds IS NULL OR p_lease_seconds < 5 OR p_lease_seconds > 600 THEN
    RAISE EXCEPTION 'INVALID_OUTBOX_LEASE_SECONDS: %', p_lease_seconds USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH claimed AS (
    SELECT oe.id
    FROM public.outbox_events oe
    WHERE (oe.status = 'PENDING' AND oe.available_at <= pg_catalog.now())
       OR (oe.status = 'PROCESSING' AND oe.locked_until IS NOT NULL AND oe.locked_until <= pg_catalog.now())
    ORDER BY oe.created_at ASC
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.outbox_events target
  SET status = 'PROCESSING',
      locked_until = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
      attempts = target.attempts + 1
  FROM claimed
  WHERE target.id = claimed.id
  RETURNING target.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_outbox_event_dispatched(
  p_outbox_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.outbox_events
  SET status = 'DISPATCHED',
      dispatched_at = pg_catalog.now(),
      locked_until = NULL,
      last_error = NULL
  WHERE id = p_outbox_id
    AND status IN ('PENDING', 'PROCESSING');

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_outbox_event_retry_or_failed(
  p_outbox_id uuid,
  p_error_message text,
  p_retry_delay_seconds integer DEFAULT 60,
  p_max_attempts integer DEFAULT 5
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_attempts integer;
  v_next_status text;
BEGIN
  SELECT attempts INTO v_attempts
  FROM public.outbox_events
  WHERE id = p_outbox_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'OUTBOX_EVENT_NOT_FOUND: %', p_outbox_id USING ERRCODE = 'P0002';
  END IF;

  IF v_attempts >= p_max_attempts THEN
    v_next_status := 'FAILED';
    UPDATE public.outbox_events
    SET status = 'FAILED',
        locked_until = NULL,
        last_error = p_error_message
    WHERE id = p_outbox_id;
  ELSE
    v_next_status := 'PENDING';
    UPDATE public.outbox_events
    SET status = 'PENDING',
        locked_until = NULL,
        available_at = pg_catalog.now() + pg_catalog.make_interval(secs => GREATEST(1, p_retry_delay_seconds)),
        last_error = p_error_message
    WHERE id = p_outbox_id;
  END IF;

  RETURN v_next_status;
END;
$$;

-- 6. Atomic Consumer Idempotency & In-Flight Lease RPCs (R-OPS-01)
CREATE OR REPLACE FUNCTION public.claim_queue_job_execution(
  p_idempotency_key text,
  p_topic text,
  p_correlation_id uuid DEFAULT NULL,
  p_lease_seconds integer DEFAULT 120
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_inserted_key text;
  v_existing public.processed_queue_jobs%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NULL OR pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) = 0 THEN
    RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.processed_queue_jobs (
    idempotency_key,
    topic,
    status,
    locked_until,
    correlation_id,
    processed_at
  )
  VALUES (
    p_idempotency_key,
    p_topic,
    'IN_PROGRESS',
    pg_catalog.now() + pg_catalog.make_interval(secs => GREATEST(5, p_lease_seconds)),
    p_correlation_id,
    pg_catalog.now()
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING idempotency_key INTO v_inserted_key;

  IF v_inserted_key IS NOT NULL THEN
    RETURN 'ACQUIRED';
  END IF;

  SELECT * INTO v_existing
  FROM public.processed_queue_jobs
  WHERE idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'IN_PROGRESS';
  END IF;

  IF v_existing.status = 'COMPLETED' THEN
    RETURN 'ALREADY_PROCESSED';
  END IF;

  IF v_existing.status = 'IN_PROGRESS'
     AND v_existing.locked_until IS NOT NULL
     AND v_existing.locked_until <= pg_catalog.now() THEN
    UPDATE public.processed_queue_jobs
    SET topic = p_topic,
        locked_until = pg_catalog.now() + pg_catalog.make_interval(secs => GREATEST(5, p_lease_seconds)),
        correlation_id = COALESCE(p_correlation_id, correlation_id),
        processed_at = pg_catalog.now()
    WHERE idempotency_key = p_idempotency_key;
    RETURN 'ACQUIRED';
  END IF;

  RETURN 'IN_PROGRESS';
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_queue_job_execution(
  p_idempotency_key text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.processed_queue_jobs
  SET status = 'COMPLETED',
      locked_until = NULL,
      processed_at = pg_catalog.now()
  WHERE idempotency_key = p_idempotency_key;

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_queue_job_claim(
  p_idempotency_key text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.processed_queue_jobs
  WHERE idempotency_key = p_idempotency_key
    AND status = 'IN_PROGRESS';

  RETURN FOUND;
END;
$$;

-- 7. DLQ Transition and Replay RPCs (R-OPS-02 & R-SEC-08)
CREATE OR REPLACE FUNCTION public.move_job_to_dlq(
  p_outbox_event_id uuid,
  p_topic text,
  p_payload jsonb,
  p_error_message text,
  p_attempts integer,
  p_idempotency_key text DEFAULT NULL,
  p_correlation_id uuid DEFAULT NULL,
  p_source_queue text DEFAULT NULL,
  p_alert_sent_at timestamptz DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_dlq_id uuid;
BEGIN
  INSERT INTO public.dead_letter_jobs (
    outbox_event_id,
    topic,
    payload,
    error_message,
    attempts,
    idempotency_key,
    correlation_id,
    source_queue,
    status,
    alert_sent_at
  )
  VALUES (
    p_outbox_event_id,
    p_topic,
    COALESCE(p_payload, '{}'::jsonb),
    p_error_message,
    GREATEST(0, p_attempts),
    p_idempotency_key,
    p_correlation_id,
    p_source_queue,
    'PENDING_REPLAY',
    p_alert_sent_at
  )
  RETURNING id INTO v_dlq_id;

  IF p_outbox_event_id IS NOT NULL THEN
    UPDATE public.outbox_events
    SET status = 'FAILED',
        locked_until = NULL,
        last_error = p_error_message
    WHERE id = p_outbox_event_id;
  END IF;

  IF p_correlation_id IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      actor_id,
      actor_role,
      action,
      entity_type,
      entity_id,
      after_state,
      correlation_id
    )
    VALUES (
      NULL,
      'system',
      'DLQ_JOB_CREATED',
      'dead_letter_job',
      v_dlq_id::text,
      pg_catalog.jsonb_build_object(
        'topic', p_topic,
        'attempts', p_attempts,
        'errorMessage', p_error_message,
        'sourceQueue', p_source_queue
      ),
      p_correlation_id
    );
  END IF;

  RETURN v_dlq_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.replay_dead_letter_job(
  p_dlq_id uuid,
  p_admin_actor_id uuid,
  p_correlation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_dlq public.dead_letter_jobs%ROWTYPE;
BEGIN
  SELECT * INTO v_dlq
  FROM public.dead_letter_jobs
  WHERE id = p_dlq_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DLQ_JOB_NOT_FOUND: %', p_dlq_id USING ERRCODE = 'P0002';
  END IF;

  IF v_dlq.replayed_at IS NOT NULL OR v_dlq.status = 'REPLAYED' THEN
    RAISE EXCEPTION 'DLQ_JOB_ALREADY_REPLAYED: %', p_dlq_id USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.dead_letter_jobs
  SET status = 'REPLAYED',
      replayed_at = pg_catalog.now(),
      replayed_by = p_admin_actor_id
  WHERE id = p_dlq_id
  RETURNING * INTO v_dlq;

  INSERT INTO public.audit_logs (
    actor_id,
    actor_role,
    action,
    entity_type,
    entity_id,
    before_state,
    after_state,
    correlation_id
  )
  VALUES (
    p_admin_actor_id,
    'admin',
    'DLQ_JOB_REPLAYED',
    'dead_letter_job',
    p_dlq_id::text,
    pg_catalog.jsonb_build_object('status', 'PENDING_REPLAY', 'attempts', v_dlq.attempts),
    pg_catalog.jsonb_build_object('status', 'REPLAYED', 'replayed_by', p_admin_actor_id),
    p_correlation_id
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', v_dlq.id,
    'outboxEventId', v_dlq.outbox_event_id,
    'topic', v_dlq.topic,
    'payload', v_dlq.payload,
    'errorMessage', v_dlq.error_message,
    'attempts', v_dlq.attempts,
    'idempotencyKey', v_dlq.idempotency_key,
    'correlationId', v_dlq.correlation_id,
    'sourceQueue', v_dlq.source_queue,
    'status', v_dlq.status,
    'alertSentAt', v_dlq.alert_sent_at,
    'replayedAt', v_dlq.replayed_at,
    'replayedBy', v_dlq.replayed_by,
    'createdAt', v_dlq.created_at
  );
END;
$$;

-- 8. Restrict all new RPCs exclusively to service_role
REVOKE ALL ON FUNCTION public.claim_pending_outbox_events(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_outbox_event_dispatched(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_outbox_event_retry_or_failed(uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_queue_job_execution(text, text, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_queue_job_execution(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_queue_job_claim(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.move_job_to_dlq(uuid, text, jsonb, text, integer, text, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.replay_dead_letter_job(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_pending_outbox_events(integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_outbox_event_dispatched(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_outbox_event_retry_or_failed(uuid, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_queue_job_execution(text, text, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_queue_job_execution(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_queue_job_claim(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.move_job_to_dlq(uuid, text, jsonb, text, integer, text, uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.replay_dead_letter_job(uuid, uuid, uuid) TO service_role;
