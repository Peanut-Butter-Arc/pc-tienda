-- 0008_realtime_rls.sql
-- Zero-PII private Realtime channel authorization on realtime.messages (R-DB-04).
-- Channels follow scope:id:entity:
--   - public:catalog (read-only public availability broadcasts)
--   - order:<order_uuid>:status (private, owner or admin/ops)
--   - repair:<ticket_uuid>:status (private, owner or admin/technician/ops)

DO $$
BEGIN
  IF pg_catalog.to_regclass('realtime.messages') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'realtime'
        AND c.relname = 'messages'
        AND NOT c.relrowsecurity
    ) THEN
      ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'realtime'
        AND tablename = 'messages'
        AND policyname = 'realtime_public_catalog_broadcast_read'
    ) THEN
      EXECUTE $pol$
        CREATE POLICY "realtime_public_catalog_broadcast_read"
          ON realtime.messages FOR SELECT
          TO anon, authenticated
          USING (
            realtime.messages.extension IN ('broadcast')
            AND (SELECT realtime.topic()) = 'public:catalog'
          )
      $pol$;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'realtime'
        AND tablename = 'messages'
        AND policyname = 'realtime_private_order_channel_read'
    ) THEN
      EXECUTE $pol$
        CREATE POLICY "realtime_private_order_channel_read"
          ON realtime.messages FOR SELECT
          TO authenticated
          USING (
            realtime.messages.extension IN ('broadcast')
            AND (SELECT realtime.topic()) LIKE 'order:%:status'
            AND (
              EXISTS (
                SELECT 1 FROM public.orders o
                WHERE ('order:' || o.id::text || ':status') = (SELECT realtime.topic())
                  AND o.customer_id = (SELECT auth.uid())
              )
              OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'ops')
            )
          )
      $pol$;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'realtime'
        AND tablename = 'messages'
        AND policyname = 'realtime_private_repair_channel_read'
    ) THEN
      EXECUTE $pol$
        CREATE POLICY "realtime_private_repair_channel_read"
          ON realtime.messages FOR SELECT
          TO authenticated
          USING (
            realtime.messages.extension IN ('broadcast')
            AND (SELECT realtime.topic()) LIKE 'repair:%:status'
            AND (
              EXISTS (
                SELECT 1 FROM public.repair_tickets rt
                WHERE ('repair:' || rt.id::text || ':status') = (SELECT realtime.topic())
                  AND rt.customer_id = (SELECT auth.uid())
              )
              OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
            )
          )
      $pol$;
    END IF;
  END IF;
END $$;
