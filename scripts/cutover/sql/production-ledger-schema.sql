-- Yagona ishlab chiqarish ledgeri (#283). FAQAT migrate_catalog.py (07_production_ledger)
-- ishga tushiradi. Bot/API init kodi bu obyektlarni YARATMAYDI. Idempotent.
--
--  • har bir production_line uchun bitta bo'lim joyi (warehouses.kind='department');
--  • production_orders / production_order_issues;
--  • stock_movements.production_order_id + idempotency_key (UNIQUE);
--  • inventory/stock_movements yangi qatorlariga product_id avtomatik (nom yoki alias);
--  • eski mexanizmlarga yozish bloklanadi: raw_materials (INSERT/DELETE/current_stock),
--    product_materials, wip_movements — faqat topmart.cutover_writer=on sessiyasi ozod.

-- ── Bo'lim joylari ─────────────────────────────────────────────────────────
ALTER TABLE warehouses
  ADD COLUMN IF NOT EXISTS kind               text NOT NULL DEFAULT 'storage',
  ADD COLUMN IF NOT EXISTS production_line_id integer;

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'warehouses_kind_chk' AND conrelid = 'warehouses'::regclass) THEN
    ALTER TABLE warehouses ADD CONSTRAINT warehouses_kind_chk CHECK (
      kind IN ('storage', 'department')
      AND ((kind = 'department') = (production_line_id IS NOT NULL)));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'warehouses_production_line_fk' AND conrelid = 'warehouses'::regclass) THEN
    ALTER TABLE warehouses ADD CONSTRAINT warehouses_production_line_fk
      FOREIGN KEY (production_line_id) REFERENCES production_lines(id) ON DELETE RESTRICT;
  END IF;
END
$do$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_department_line
  ON warehouses (production_line_id) WHERE kind = 'department';

CREATE OR REPLACE FUNCTION ensure_department_warehouse(p_line_id integer) RETURNS integer
LANGUAGE plpgsql AS $fn$
DECLARE wid integer; lname text; wname text;
BEGIN
  SELECT id INTO wid FROM warehouses WHERE kind = 'department' AND production_line_id = p_line_id;
  IF wid IS NOT NULL THEN RETURN wid; END IF;
  SELECT name INTO lname FROM production_lines WHERE id = p_line_id;
  wname := 'Bo‘lim: ' || lname;
  IF EXISTS (SELECT 1 FROM warehouses WHERE name = wname) THEN
    wname := wname || ' #' || p_line_id;
  END IF;
  INSERT INTO warehouses (name, active, location_type, purpose, capacity_kg, kind, production_line_id)
  VALUES (wname, TRUE, 'department', 'production', NULL, 'department', p_line_id)
  RETURNING id INTO wid;
  RETURN wid;
END
$fn$;

SELECT ensure_department_warehouse(id) FROM production_lines ORDER BY id;

-- Yangi liniya ochilsa bo'lim joyi o'sha tranzaksiyada yaratiladi.
CREATE OR REPLACE FUNCTION production_lines_department_trg() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM ensure_department_warehouse(NEW.id);
  RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS production_lines_department ON production_lines;
CREATE TRIGGER production_lines_department AFTER INSERT ON production_lines
  FOR EACH ROW EXECUTE FUNCTION production_lines_department_trg();

-- ── Ishlab chiqarish topshirig'i ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS production_orders (
  id                      serial PRIMARY KEY,
  output_product_id       integer NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  component_product_id    integer NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  source_warehouse_id     integer NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  line_id                 integer REFERENCES production_lines(id) ON DELETE RESTRICT,
  department_warehouse_id integer REFERENCES warehouses(id) ON DELETE RESTRICT,
  status                  text NOT NULL CHECK (status IN ('DRAFT', 'CANCELLED', 'ISSUED', 'CLOSED')),
  stock_check             jsonb NOT NULL DEFAULT '[]'::jsonb,
  existing_stock_total    numeric(14,3) NOT NULL DEFAULT 0,
  override_reason_code    text CHECK (override_reason_code IN ('NEW_ORDER', 'NOT_ENOUGH', 'RESERVE', 'OTHER')),
  override_note           text,
  workers_snapshot        jsonb NOT NULL DEFAULT '[]'::jsonb,
  idempotency_key         text NOT NULL UNIQUE,
  created_by              text NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  issued_at               timestamptz,
  cancelled_at            timestamptz,
  CONSTRAINT production_orders_reason_chk CHECK (
    status <> 'ISSUED' OR existing_stock_total <= 0 OR override_reason_code IS NOT NULL),
  CONSTRAINT production_orders_other_note_chk CHECK (
    override_reason_code IS DISTINCT FROM 'OTHER' OR length(btrim(COALESCE(override_note, ''))) > 0),
  CONSTRAINT production_orders_issued_chk CHECK (
    status <> 'ISSUED' OR (line_id IS NOT NULL AND department_warehouse_id IS NOT NULL AND issued_at IS NOT NULL)),
  CONSTRAINT production_orders_cancelled_chk CHECK (status <> 'CANCELLED' OR cancelled_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_production_orders_created ON production_orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_production_orders_status ON production_orders (status);

ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS production_order_id integer,
  ADD COLUMN IF NOT EXISTS idempotency_key     text;
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_production_order_fk'
                   AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_production_order_fk
      FOREIGN KEY (production_order_id) REFERENCES production_orders(id) ON DELETE RESTRICT;
  END IF;
END
$do$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_idempotency_key
  ON stock_movements (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stock_movements_production_order
  ON stock_movements (production_order_id) WHERE production_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS production_order_issues (
  id                      serial PRIMARY KEY,
  production_order_id     integer NOT NULL REFERENCES production_orders(id) ON DELETE RESTRICT,
  component_product_id    integer NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  source_warehouse_id     integer NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  department_warehouse_id integer NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  weight_kg               numeric(14,3) NOT NULL DEFAULT 0 CHECK (weight_kg >= 0),
  bags                    integer NOT NULL DEFAULT 0 CHECK (bags >= 0),
  quantity                numeric(14,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  stock_movement_id       integer NOT NULL UNIQUE REFERENCES stock_movements(id) ON DELETE RESTRICT,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT production_order_issues_amount_chk CHECK (weight_kg > 0 OR quantity > 0)
);
CREATE INDEX IF NOT EXISTS idx_production_order_issues_order ON production_order_issues (production_order_id);

-- ── product_id: yangi ledger/partiya/etiketka qatorlari doim katalog ID si bilan ──
-- TG_ARGV[0] — nom ustuni; TG_ARGV[1] — 'strict' (katalogda yo'q nom rad etiladi) yoki 'fill'.
CREATE OR REPLACE FUNCTION ledger_fill_product_id() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE nm text;
BEGIN
  IF NEW.product_id IS NULL THEN
    nm := to_jsonb(NEW) ->> COALESCE(TG_ARGV[0], 'product');
    SELECT id INTO NEW.product_id FROM products WHERE name = nm;
    IF NEW.product_id IS NULL THEN
      SELECT product_id INTO NEW.product_id FROM catalog_name_alias WHERE name = nm;
    END IF;
    IF NEW.product_id IS NULL AND COALESCE(TG_ARGV[1], 'strict') = 'strict' THEN
      RAISE EXCEPTION 'CATALOG_PRODUCT_UNKNOWN: % katalogda yo''q (%)', nm, TG_TABLE_NAME
        USING ERRCODE = '23503';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
DO $do$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
      ('inventory', 'product', 'strict', 'INSERT OR UPDATE OF product, product_id'),
      ('stock_movements', 'product', 'strict', 'INSERT'),
      ('batches', 'product', 'strict', 'INSERT'),
      ('production_labels', 'product_name', 'strict', 'INSERT'),
      ('sales', 'product', 'fill', 'INSERT'),
      ('sale_items', 'product_name', 'fill', 'INSERT'),
      ('packer_product_assignments', 'product_name', 'fill', 'INSERT')) v(tbl, col, mode, evt)
  LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = t.tbl AND column_name = 'product_id')
       AND EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = t.tbl AND column_name = t.col) THEN
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t.tbl || '_fill_product_id', t.tbl);
      EXECUTE format('CREATE TRIGGER %I BEFORE %s ON %I FOR EACH ROW EXECUTE FUNCTION ledger_fill_product_id(%L, %L)',
                     t.tbl || '_fill_product_id', t.evt, t.tbl, t.col, t.mode);
    END IF;
  END LOOP;
END
$do$;

-- Partiya sessiyasining idempotentlik belgisi (bot create_batch_session): bitta
-- operation_key — bitta partiya; qayta yuborilsa avvalgi natija qaytariladi.
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_batch_session_operation_key
  ON audit_logs ((new_data ->> 'operation_key')) WHERE action = 'BATCH_SESSION';

-- ── Yagona o'qish manbasi: joy × product_id ────────────────────────────────
CREATE OR REPLACE VIEW stock_by_location AS
SELECT i.warehouse_id, w.name AS warehouse_name, w.location_type, w.kind AS warehouse_kind,
       i.product_id, p.name AS product_name, lower(COALESCE(p.unit_type, 'dona')) AS unit_type,
       SUM(i.quantity) AS quantity, SUM(COALESCE(i.weight_kg, 0)) AS weight_kg,
       -- #290: o'quvchilar `inventory` o'rniga shu ko'rinishdan o'qiydi — eski
       -- ustunlar (id, product_type, updated_at) ham shu yerda beriladi.
       MIN(i.id) AS id,
       COALESCE(CASE p.product_kind WHEN 'RAW_MATERIAL' THEN 'raw'
                                    WHEN 'SEMI_FINISHED' THEN 'pre-finished'
                                    WHEN 'FINISHED_GOOD' THEN 'finished' END,
                MAX(i.product_type), 'finished') AS product_type,
       MAX(i.updated_at) AS updated_at,
       p.product_kind
  FROM inventory i
  JOIN warehouses w ON w.id = i.warehouse_id
  JOIN products p ON p.id = i.product_id
 GROUP BY i.warehouse_id, w.name, w.location_type, w.kind, i.product_id, p.name, p.unit_type, p.product_kind
HAVING SUM(i.quantity) > 0 OR SUM(COALESCE(i.weight_kg, 0)) > 0;

-- ── Eski mexanizmlarga yozishni bloklash ───────────────────────────────────
CREATE OR REPLACE FUNCTION legacy_ledger_write_block() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF COALESCE(current_setting('topmart.cutover_writer', true), '') = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'LEGACY_LEDGER_WRITE_BLOCKED: % (%) — yagona ledger (inventory/stock_movements) ishlatiladi',
    TG_TABLE_NAME, TG_OP USING ERRCODE = '55000';
END
$fn$;
DROP TRIGGER IF EXISTS raw_materials_legacy_block ON raw_materials;
CREATE TRIGGER raw_materials_legacy_block BEFORE INSERT OR DELETE ON raw_materials
  FOR EACH ROW EXECUTE FUNCTION legacy_ledger_write_block();
DROP TRIGGER IF EXISTS raw_materials_stock_legacy_block ON raw_materials;
CREATE TRIGGER raw_materials_stock_legacy_block BEFORE UPDATE OF current_stock ON raw_materials
  FOR EACH ROW WHEN (OLD.current_stock IS DISTINCT FROM NEW.current_stock)
  EXECUTE FUNCTION legacy_ledger_write_block();
DROP TRIGGER IF EXISTS product_materials_legacy_block ON product_materials;
CREATE TRIGGER product_materials_legacy_block BEFORE INSERT OR UPDATE OR DELETE ON product_materials
  FOR EACH ROW EXECUTE FUNCTION legacy_ledger_write_block();
DROP TRIGGER IF EXISTS wip_movements_legacy_block ON wip_movements;
CREATE TRIGGER wip_movements_legacy_block BEFORE INSERT OR UPDATE OR DELETE ON wip_movements
  FOR EACH ROW EXECUTE FUNCTION legacy_ledger_write_block();
