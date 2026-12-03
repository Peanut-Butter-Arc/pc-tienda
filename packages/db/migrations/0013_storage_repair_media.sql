-- 0013_storage_repair_media.sql
-- Configures private Supabase Storage bucket `repair-intake-media` and strict RLS policies
-- (R-REP-01 & R-SEC-02: only staff reads/uploads intake photos; customers read photos of own tickets).

DO $$
BEGIN
  IF pg_catalog.to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'repair-intake-media',
      'repair-intake-media',
      false,
      10485760,
      ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
    )
    ON CONFLICT (id) DO UPDATE
    SET public = false,
        file_size_limit = 10485760,
        allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']::text[];

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'storage'
        AND tablename = 'objects'
        AND policyname = 'repair_media_staff_insert'
    ) THEN
      EXECUTE $pol$
        CREATE POLICY "repair_media_staff_insert"
          ON storage.objects FOR INSERT
          TO authenticated
          WITH CHECK (
            bucket_id = 'repair-intake-media'
            AND COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
          )
      $pol$;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'storage'
        AND tablename = 'objects'
        AND policyname = 'repair_media_staff_update'
    ) THEN
      EXECUTE $pol$
        CREATE POLICY "repair_media_staff_update"
          ON storage.objects FOR UPDATE
          TO authenticated
          USING (
            bucket_id = 'repair-intake-media'
            AND COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
          )
          WITH CHECK (
            bucket_id = 'repair-intake-media'
            AND COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
          )
      $pol$;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'storage'
        AND tablename = 'objects'
        AND policyname = 'repair_media_select_owner_or_staff'
    ) THEN
      EXECUTE $pol$
        CREATE POLICY "repair_media_select_owner_or_staff"
          ON storage.objects FOR SELECT
          TO authenticated
          USING (
            bucket_id = 'repair-intake-media'
            AND (
              COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role'), '') IN ('admin', 'technician', 'ops')
              OR EXISTS (
                SELECT 1
                FROM public.repair_intake_media rim
                JOIN public.repair_tickets rt ON rt.id = rim.repair_ticket_id
                WHERE rim.storage_path = storage.objects.name
                  AND rt.customer_id = (SELECT auth.uid())
              )
            )
          )
      $pol$;
    END IF;
  END IF;
END $$;
