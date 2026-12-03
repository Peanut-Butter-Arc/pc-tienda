-- 0001_extensions_and_types.sql
-- Base schemas, RFC 9562 UUIDv7 generator without external C extensions,
-- and shared updated_at trigger helper.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;

-- Pure PL/pgSQL RFC 9562 UUIDv7 (time-ordered) using core clock_timestamp() + gen_random_uuid().
-- Avoids B-tree index fragmentation on large tables without requiring non-core pg_uuidv7.
CREATE OR REPLACE FUNCTION private.uuid_generate_v7()
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SET search_path = ''
AS $$
DECLARE
  v_ts_ms bigint;
  v_ts_hex text;
  v_rand_hex text;
  v_variant_nibble text;
  v_combined text;
BEGIN
  v_ts_ms := pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.clock_timestamp()) * 1000)::bigint;
  v_ts_hex := pg_catalog.lpad(pg_catalog.to_hex(v_ts_ms), 12, '0');
  v_rand_hex := pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
  v_variant_nibble := pg_catalog.substr(
    '89ab',
    ((('x' || pg_catalog.substr(v_rand_hex, 17, 1))::bit(4)::int) & 3) + 1,
    1
  );

  v_combined := v_ts_hex
    || '7' || pg_catalog.substr(v_rand_hex, 14, 3)
    || v_variant_nibble || pg_catalog.substr(v_rand_hex, 18, 3)
    || pg_catalog.substr(v_rand_hex, 21, 12);

  RETURN (
    pg_catalog.substr(v_combined, 1, 8) || '-' ||
    pg_catalog.substr(v_combined, 9, 4) || '-' ||
    pg_catalog.substr(v_combined, 13, 4) || '-' ||
    pg_catalog.substr(v_combined, 17, 4) || '-' ||
    pg_catalog.substr(v_combined, 21, 12)
  )::uuid;
END;
$$;

REVOKE ALL ON FUNCTION private.uuid_generate_v7() FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.set_updated_at() FROM PUBLIC;
