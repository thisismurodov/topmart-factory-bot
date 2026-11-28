-- migrate_catalog.py 01_schema: can_be_sold := in_sales dan KEYIN, o'sha tranzaksiyada.
-- ── Savdo ruxsati: can_be_sold — yagona manba; eski in_sales uning nusxasi ──
-- Eski yozuvchilar (products PATCH, distribution bog'lash) in_sales ni o'zgartirsa,
-- can_be_sold ham shu qatorda yangilanadi va aksincha — ikki manba farqlanmaydi.
CREATE OR REPLACE FUNCTION products_sellable_mirror() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.can_be_sold := COALESCE(NEW.can_be_sold, false) OR COALESCE(NEW.in_sales, false);
  ELSIF NEW.can_be_sold IS DISTINCT FROM OLD.can_be_sold THEN
    NULL;  -- can_be_sold ustun turadi
  ELSIF NEW.in_sales IS DISTINCT FROM OLD.in_sales THEN
    NEW.can_be_sold := NEW.in_sales;
  END IF;
  NEW.in_sales := NEW.can_be_sold;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS products_sellable_mirror ON products;
CREATE TRIGGER products_sellable_mirror BEFORE INSERT OR UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION products_sellable_mirror();
