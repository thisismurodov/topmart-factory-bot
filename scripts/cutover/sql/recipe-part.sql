-- Retsept qismi ustuni — prodda bir marta, owner GO dan keyin (additiv, eski qatorlar NULL).
-- Takror ishga tushirish xavfsiz. Cutover skriptini QAYTA ishga tushirmang — faqat shu fayl.
BEGIN;
ALTER TABLE product_recipes ADD COLUMN IF NOT EXISTS part text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'product_recipes_part_chk') THEN
    ALTER TABLE product_recipes ADD CONSTRAINT product_recipes_part_chk
      CHECK (part IS NULL OR part IN ('outer', 'inner', 'single'));
  END IF;
END $$;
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
COMMIT;
