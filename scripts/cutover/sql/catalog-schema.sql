-- Yagona katalog sxemasi (#282). FAQAT migrate_catalog.py ishga tushiradi
-- (01_schema qadami). Bot/API init kodi bu obyektlarni YARATMAYDI.
-- Nomlar sxemasiz yozilgan: search_path bo'yicha (prod — public; testlar —
-- vaqtinchalik sxema). Idempotent: qayta bajarilsa o'zgarish bo'lmaydi.

CREATE TABLE IF NOT EXISTS migration_review (
  id                  serial PRIMARY KEY,
  kind                text NOT NULL CHECK (kind IN ('RAW_MATERIAL', 'LEDGER_NAME')),
  name                text NOT NULL,
  source_ref          text NOT NULL,
  reason              text NOT NULL,
  candidates          jsonb NOT NULL DEFAULT '[]'::jsonb,
  rows_affected       integer NOT NULL DEFAULT 0,
  status              text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  resolved_product_id integer,
  resolved_by         text,
  resolved_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, name),
  CONSTRAINT migration_review_resolution_chk
    CHECK (status = 'OPEN' OR (resolved_product_id IS NOT NULL AND resolved_by IS NOT NULL))
);

-- ── products: tur, 3 ruxsat, profil ────────────────────────────────────────
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS product_kind                 text,
  ADD COLUMN IF NOT EXISTS can_be_sold                  boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS can_be_used_in_production    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS can_be_used_as_semi_finished boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS standard_text                text,
  ADD COLUMN IF NOT EXISTS technical_requirements       text,
  ADD COLUMN IF NOT EXISTS unit_weight_kg               numeric(14,6),
  ADD COLUMN IF NOT EXISTS norm_output_per_input        numeric(14,6),
  ADD COLUMN IF NOT EXISTS waste_pct                    numeric(6,3);

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_catalog_profile_chk'
                   AND conrelid = 'products'::regclass) THEN
    ALTER TABLE products ADD CONSTRAINT products_catalog_profile_chk CHECK (
      (product_kind IS NULL OR product_kind IN ('RAW_MATERIAL', 'SEMI_FINISHED', 'FINISHED_GOOD'))
      AND (unit_weight_kg IS NULL OR unit_weight_kg > 0)
      AND (norm_output_per_input IS NULL OR norm_output_per_input > 0)
      AND (waste_pct IS NULL OR (waste_pct >= 0 AND waste_pct < 100))
    );
  END IF;
END
$do$;

ALTER TABLE migration_review DROP CONSTRAINT IF EXISTS migration_review_resolved_product_fk;
ALTER TABLE migration_review ADD CONSTRAINT migration_review_resolved_product_fk
  FOREIGN KEY (resolved_product_id) REFERENCES products(id);

-- ── xomashyo → mahsulot bog'lanishi (faqat aniq yoki egasi tasdiqlagan) ────
CREATE TABLE IF NOT EXISTS raw_material_product_map (
  raw_material_id integer PRIMARY KEY,
  product_id      integer NOT NULL REFERENCES products(id),
  method          text NOT NULL CHECK (method IN ('EXACT', 'NEW_PRODUCT', 'OWNER_REVIEW')),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Ledgerdagi katalogda yo'q eski nomlar → egasi tanlagan product_id.
CREATE TABLE IF NOT EXISTS catalog_name_alias (
  name       text PRIMARY KEY,
  product_id integer NOT NULL REFERENCES products(id),
  source     text NOT NULL DEFAULT 'OWNER_REVIEW',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── ID-retsept ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS product_recipes (
  id                   serial PRIMARY KEY,
  product_id           integer NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  component_product_id integer NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  qty_per_unit         numeric(14,6) NOT NULL CHECK (qty_per_unit > 0),
  unit                 text NOT NULL CHECK (unit IN ('kg', 'dona', 'metr')),
  source               text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'migration')),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_recipes_not_self CHECK (product_id <> component_product_id),
  UNIQUE (product_id, component_product_id)
);

-- Retsept qismi (2026-12): outer = ustki (dona × miqdor), inner = ichki (umumiy kg − ustki),
-- single = bir xil xomashyo (miqdor × kiritilgan kg/dona). NULL = eski retsept (miqdor × asos).
ALTER TABLE product_recipes ADD COLUMN IF NOT EXISTS part text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_recipes_part_chk') THEN
    ALTER TABLE product_recipes ADD CONSTRAINT product_recipes_part_chk
      CHECK (part IS NULL OR part IN ('outer', 'inner', 'single'));
  END IF;
END $$;

-- Birlik komponentning ombor birligiga teng bo'lishi shart (aralash birlik yo'q).
CREATE OR REPLACE FUNCTION product_recipes_unit_guard() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE comp_unit text;
BEGIN
  SELECT lower(unit_type) INTO comp_unit FROM products WHERE id = NEW.component_product_id;
  IF comp_unit IS DISTINCT FROM lower(NEW.unit) THEN
    RAISE EXCEPTION 'RECIPE_UNIT_MISMATCH: komponent #% birligi %, retseptda %',
      NEW.component_product_id, comp_unit, NEW.unit USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS product_recipes_unit_guard ON product_recipes;
CREATE TRIGGER product_recipes_unit_guard BEFORE INSERT OR UPDATE ON product_recipes
  FOR EACH ROW EXECUTE FUNCTION product_recipes_unit_guard();

-- Komponent sifatida ishlatilayotgan mahsulot birligi o'zgarsa retseptlar buziladi.
CREATE OR REPLACE FUNCTION products_recipe_unit_lock() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF lower(NEW.unit_type) IS DISTINCT FROM lower(OLD.unit_type)
     AND EXISTS (SELECT 1 FROM product_recipes WHERE component_product_id = NEW.id) THEN
    RAISE EXCEPTION 'RECIPE_UNIT_MISMATCH: #% retseptlarda komponent, birligini o''zgartirib bo''lmaydi', NEW.id
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS products_recipe_unit_lock ON products;
CREATE TRIGGER products_recipe_unit_lock BEFORE UPDATE OF unit_type ON products
  FOR EACH ROW EXECUTE FUNCTION products_recipe_unit_lock();

-- ── Audit: profil, ruxsat va retsept o'zgarishlari o'sha tranzaksiyada ──────
-- Kim o'zgartirgani: SET LOCAL topmart.actor = '<foydalanuvchi>' (API), aks holda 'db'.
CREATE OR REPLACE FUNCTION products_catalog_audit() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE o jsonb; n jsonb;
BEGIN
  o := jsonb_build_object(
    'product_kind', OLD.product_kind, 'can_be_sold', OLD.can_be_sold,
    'can_be_used_in_production', OLD.can_be_used_in_production,
    'can_be_used_as_semi_finished', OLD.can_be_used_as_semi_finished,
    'standard_text', OLD.standard_text, 'technical_requirements', OLD.technical_requirements,
    'unit_weight_kg', OLD.unit_weight_kg, 'norm_output_per_input', OLD.norm_output_per_input,
    'waste_pct', OLD.waste_pct);
  n := jsonb_build_object(
    'product_kind', NEW.product_kind, 'can_be_sold', NEW.can_be_sold,
    'can_be_used_in_production', NEW.can_be_used_in_production,
    'can_be_used_as_semi_finished', NEW.can_be_used_as_semi_finished,
    'standard_text', NEW.standard_text, 'technical_requirements', NEW.technical_requirements,
    'unit_weight_kg', NEW.unit_weight_kg, 'norm_output_per_input', NEW.norm_output_per_input,
    'waste_pct', NEW.waste_pct);
  IF o IS DISTINCT FROM n THEN
    INSERT INTO audit_logs (table_name, action, record_id, changed_by, old_data, new_data)
    VALUES ('products', 'CATALOG_PROFILE_UPDATE', NEW.id::text,
            COALESCE(NULLIF(current_setting('topmart.actor', true), ''), 'db'),
            (SELECT jsonb_object_agg(k, o -> k) FROM jsonb_object_keys(o) k WHERE o -> k IS DISTINCT FROM n -> k),
            (SELECT jsonb_object_agg(k, n -> k) FROM jsonb_object_keys(n) k WHERE o -> k IS DISTINCT FROM n -> k));
  END IF;
  RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS products_catalog_audit ON products;
CREATE TRIGGER products_catalog_audit AFTER UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION products_catalog_audit();

CREATE OR REPLACE FUNCTION product_recipes_audit() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE actor text := COALESCE(NULLIF(current_setting('topmart.actor', true), ''), 'db');
BEGIN
  INSERT INTO audit_logs (table_name, action, record_id, changed_by, old_data, new_data)
  VALUES ('product_recipes', 'RECIPE_' || TG_OP,
          COALESCE(NEW.product_id, OLD.product_id)::text, actor,
          CASE WHEN TG_OP <> 'INSERT' THEN jsonb_build_object('id', OLD.id, 'component_product_id', OLD.component_product_id,
               'qty_per_unit', OLD.qty_per_unit, 'unit', OLD.unit, 'part', OLD.part) END,
          CASE WHEN TG_OP <> 'DELETE' THEN jsonb_build_object('id', NEW.id, 'component_product_id', NEW.component_product_id,
               'qty_per_unit', NEW.qty_per_unit, 'unit', NEW.unit, 'part', NEW.part) END);
  RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS product_recipes_audit ON product_recipes;
CREATE TRIGGER product_recipes_audit AFTER INSERT OR UPDATE OR DELETE ON product_recipes
  FOR EACH ROW EXECUTE FUNCTION product_recipes_audit();

