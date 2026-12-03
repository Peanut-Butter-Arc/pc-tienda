-- 0014_ct_catalog_real_only.sql
-- Metadatos reales del catálogo CT Internacional (imagen CDN y taxonomía CT).

ALTER TABLE public.master_products
  ADD COLUMN IF NOT EXISTS image_url text,
  ADD COLUMN IF NOT EXISTS ct_category text,
  ADD COLUMN IF NOT EXISTS ct_subcategory text;

CREATE INDEX IF NOT EXISTS idx_master_products_ct_subcategory
  ON public.master_products (ct_subcategory)
  WHERE ct_subcategory IS NOT NULL;
