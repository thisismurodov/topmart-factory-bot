"""Yagona katalog migratsiyasi (#282) — bir martalik, idempotent.

  python3 migrate_catalog.py run     --dsn DSN [--backup-dir D] [--report-dir D]
  python3 migrate_catalog.py resolve --dsn DSN --kind RAW_MATERIAL|LEDGER_NAME --name N --product-id ID --by ISM
  python3 migrate_catalog.py status  --dsn DSN

Qadamlar (`migration_runs` jurnali; bajarilgan qadam qayta bajarilmaydi):
  00 backup (pg_dump, har gal migratsiya tugallanmagan bo'lsa, birinchi bo'lib)
  01_schema               katalog sxemasi (sql/catalog-schema.sql) + ledger product_id ustunlari
                          + can_be_sold := in_sales (hozirgi savdo xulqi saqlanadi; tur/qolgan ruxsatlarni egasi
                          belgilaydi) + in_sales↔can_be_sold ko'zgu triggeri — barchasi BITTA tranzaksiyada
  03_classify             raw_materials → products: faqat ANIQ moslik bog'lanadi; o'xshash/birlik farqi →
                          migration_review; katalogda o'xshashi umuman yo'q xomashyo → yangi RAW_MATERIAL mahsulot;
                          ledgerdagi katalogda yo'q nomlar → migration_review
  -- DARVOZA: migration_review da OPEN qator bo'lsa — to'xtash (exit 3), ro'yxat chiqariladi --
  02_full_reset           (ixtiyoriy, full_reset.py — #291) darvozada: sanalmagan qoldiq nolga, katalog
                          arxivi, OPEN elementlar aniq nomli identifikatorga yopiladi; 99 tasdig'i asosi —
                          reset tugagandagi snapshot
  04_owner_links          egasi hal qilgan review → raw_material_product_map / catalog_name_alias
  05_backfill_product_id  ledger jadvallariga product_id; bo'sh qolsa — xato, qadam bekor (exit 4)
  06_recipes              product_materials (nom) → product_recipes (ID); o'z-o'zini sarflovchi qatorlar o'tkaziladi
  07_production_ledger    bo'lim joylari (har liniyaga bitta), production_orders/_issues, idempotency_key,
                          product_id avto-to'ldirish, stock_by_location ko'rinishi va eski yozish yo'llarini
                          bloklovchi triggerlar (sql/production-ledger-schema.sql)
  99_complete             tasdiqlash hisoboti; ilova yangi sxemani faqat shu qadamdan keyin ishlatadi

Ikkinchi ishga tushirish (99_complete bor) bazaga HECH NARSA yozmaydi.
Xavfsizlik: loopback bo'lmagan host faqat `--production` + CUTOVER_GO_REFERENCE bilan
(egasining GO tasdig'i). Sessiya `topmart.cutover_writer=on` bilan belgilanadi.
"""
from __future__ import annotations

import argparse
import datetime as dt
import difflib
import json
import os
import subprocess
import sys
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse

import psycopg2
import psycopg2.extras

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from cutover_tools import norm  # noqa: E402

SCHEMA_SQL = HERE / "sql" / "catalog-schema.sql"
MIRROR_SQL = HERE / "sql" / "catalog-sellable-mirror.sql"
LEDGER_SQL = HERE / "sql" / "production-ledger-schema.sql"
DIST = os.environ.get("CATALOG_MIGRATION_DIST_SCHEMA", "distribution")

# (sxema, jadval, nom ustuni, product_id ustuni). "main" = search_path (prod: public).
# Bu ro'yxat cutover_tools.REQUIRED_PRODUCT_ID bilan bir xil bo'lishi shart (test tekshiradi).
LEDGER_COLUMNS = [
    ("main", "inventory", "product", "product_id"),
    ("main", "stock_movements", "product", "product_id"),
    ("main", "batches", "product", "product_id"),
    ("main", "sales", "product", "product_id"),
    ("main", "sale_items", "product_name", "product_id"),
    ("main", "wip_movements", "product", "product_id"),
    ("main", "wip_movements", "raw_material", "raw_material_product_id"),
    ("main", "product_materials", "product_name", "product_id"),
    ("main", "production_labels", "product_name", "product_id"),
    ("main", "packer_product_assignments", "product_name", "product_id"),
    ("dist", "vehicle_handoff_items", "product_name", "product_id"),
    ("dist", "vehicle_sale_allocations", "product_name", "product_id"),
    ("dist", "vehicle_stock_targets", "product_name", "product_id"),
    ("dist", "vehicle_return_items", "product_name", "product_id"),
    ("dist", "vehicle_replenishment_requests", "product_name", "product_id"),
    ("dist", "vehicle_reconciliation_items", "product_name", "product_id"),
]
# Xomashyo qatorlari: bu qatorlardagi nom XOMASHYO nomi — product_id faqat
# raw_material_product_map (aniq yoki egasi tasdiqlagan) orqali olinadi, nom bo'yicha emas.
# Aks holda xomashyo bilan bir xil nomdagi boshqa (masalan, dona) mahsulot ID si tushib qolardi.
RAW_ROW_FILTER = {
    ("main", "wip_movements", "raw_material"): "TRUE",
    ("main", "inventory", "product"): "t.product_type = 'raw'",
    ("main", "stock_movements", "product"): "t.product_type = 'raw'",
}
# Bu jadvallar bo'lmasa migratsiya boshlanmaydi (eng kam ledger).
REQUIRED_TABLES = ("products", "raw_materials", "product_materials", "inventory", "stock_movements", "audit_logs")
STEPS = ("01_schema", "03_classify", "04_owner_links",
         "05_backfill_product_id", "06_recipes", "07_production_ledger", "99_complete")


class Halt(Exception):
    def __init__(self, code: int, msg: str):
        super().__init__(msg)
        self.code = code


# ── ulanish ────────────────────────────────────────────────────────────────
def _assert_target(dsn: str, production: bool) -> None:
    host = urlparse(dsn).hostname
    if host in ("127.0.0.1", "localhost", "::1"):
        return
    if not production or not os.environ.get("CUTOVER_GO_REFERENCE", "").strip():
        raise Halt(2, f"XAVFSIZLIK: host={host!r} loopback emas. Prodda faqat egasining GO tasdig'idan keyin "
                      "`--production` va CUTOVER_GO_REFERENCE bilan ishga tushiriladi.")


def connect(dsn: str, production: bool = False):
    _assert_target(dsn, production)
    conn = psycopg2.connect(dsn)
    conn.autocommit = False
    with conn.cursor() as cur:
        cur.execute("SET topmart.cutover_writer = 'on'")
        cur.execute("SET topmart.actor = 'catalog-migration'")
        cur.execute("SET lock_timeout = '20s'")
    conn.commit()
    return conn


def q(conn, sql, args=None):
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(sql, args)
        return [dict(r) for r in cur.fetchall()] if cur.description else []


def x(conn, sql, args=None) -> int:
    with conn.cursor() as cur:
        cur.execute(sql, args)
        return cur.rowcount


def main_schema(conn) -> str:
    return q(conn, "SELECT current_schema() s")[0]["s"]


def schema_of(conn, key: str) -> str:
    return main_schema(conn) if key == "main" else DIST


def rel_exists(conn, schema: str, table: str) -> bool:
    return q(conn, "SELECT to_regclass(%s) IS NOT NULL ok", (f'"{schema}"."{table}"',))[0]["ok"]


def col_exists(conn, schema: str, table: str, col: str) -> bool:
    return bool(q(conn, """SELECT 1 FROM information_schema.columns
                            WHERE table_schema=%s AND table_name=%s AND column_name=%s""", (schema, table, col)))


def ident(schema: str, table: str) -> str:
    return f'"{schema}"."{table}"'


# ── jurnal ─────────────────────────────────────────────────────────────────
def journal(conn) -> dict[str, dict]:
    if not rel_exists(conn, main_schema(conn), "migration_runs"):
        return {}
    return {r["step"]: r for r in q(conn, "SELECT step, rows_affected, detail, finished_at FROM migration_runs")}


def ensure_journal(conn) -> None:
    x(conn, """CREATE TABLE IF NOT EXISTS migration_runs (
                 step          text PRIMARY KEY,
                 rows_affected bigint NOT NULL DEFAULT 0,
                 detail        jsonb,
                 finished_at   timestamptz NOT NULL DEFAULT now())""")


def mark(conn, step: str, rows: int, detail: dict) -> None:
    x(conn, "INSERT INTO migration_runs (step, rows_affected, detail) VALUES (%s,%s,%s::jsonb)",
      (step, rows, json.dumps(detail, default=str, ensure_ascii=False)))


# ── snapshot (oldin/keyin) ─────────────────────────────────────────────────
def snapshot(conn) -> dict:
    out: dict = {"tables": {}, "inventory": {}}
    seen = set()
    for key, t, *_ in LEDGER_COLUMNS + [("main", "products", "", ""), ("main", "raw_materials", "", "")]:
        s = schema_of(conn, key)
        if (s, t) in seen or not rel_exists(conn, s, t):
            continue
        seen.add((s, t))
        out["tables"][f"{key}.{t}"] = q(conn, f"SELECT count(*) n FROM {ident(s, t)}")[0]["n"]
    for r in q(conn, """SELECT warehouse_id, product, SUM(quantity) q, SUM(weight_kg) kg
                          FROM inventory GROUP BY 1,2 ORDER BY 1,2"""):
        out["inventory"][f'{r["warehouse_id"]}|{r["product"]}'] = [str(r["q"]), str(r["kg"])]
    return out


# ── qadamlar ───────────────────────────────────────────────────────────────
def step_schema(conn) -> tuple[int, dict]:
    with conn.cursor() as cur:
        cur.execute(SCHEMA_SQL.read_text())
    sold = x(conn, "UPDATE products SET can_be_sold = in_sales WHERE can_be_sold IS DISTINCT FROM in_sales")
    with conn.cursor() as cur:
        cur.execute(MIRROR_SQL.read_text())
    added = []
    for key, t, _, pid in LEDGER_COLUMNS:
        s = schema_of(conn, key)
        if not rel_exists(conn, s, t):
            continue
        if not col_exists(conn, s, t, pid):
            x(conn, f'ALTER TABLE {ident(s, t)} ADD COLUMN "{pid}" integer')
            added.append(f"{key}.{t}.{pid}")
        fk = f"{t}_{pid}_catalog_fk"[:63]
        if not q(conn, "SELECT 1 FROM pg_constraint WHERE conname=%s AND conrelid=%s::regclass", (fk, ident(s, t))):
            x(conn, f'ALTER TABLE {ident(s, t)} ADD CONSTRAINT "{fk}" FOREIGN KEY ("{pid}") '
                    f'REFERENCES "{main_schema(conn)}".products(id) ON DELETE RESTRICT')
        x(conn, f'CREATE INDEX IF NOT EXISTS "{f"idx_{t}_{pid}"[:63]}" ON {ident(s, t)} ("{pid}")')
    return len(added) + sold, {"product_id_columns_added": added, "can_be_sold_from_in_sales": sold}


def _cand(p) -> dict:
    return {"product_id": p["id"], "name": p["name"], "unit": p["unit_type"]}


def step_classify(conn) -> tuple[int, dict]:
    products = q(conn, "SELECT id, name, unit_type FROM products")
    raws = q(conn, "SELECT id, name, COALESCE(NULLIF(unit_type,''), unit) unit FROM raw_materials ORDER BY id")
    by_norm: dict[str, list[dict]] = {}
    for p in products:
        by_norm.setdefault(norm(p["name"]), []).append(p)
    exact_links, created, review = [], [], 0

    def add_review(kind, name, src, reason, cands, rows=0):
        nonlocal review
        review += x(conn, """INSERT INTO migration_review (kind, name, source_ref, reason, candidates, rows_affected)
                             VALUES (%s,%s,%s,%s,%s::jsonb,%s) ON CONFLICT (kind, name) DO NOTHING""",
                    (kind, name, src, reason, json.dumps(cands, ensure_ascii=False), rows))

    for r in raws:
        exact = [p for p in products if p["name"] == r["name"]]
        if exact:
            p = exact[0]
            if (p["unit_type"] or "").lower() == (r["unit"] or "").lower():
                x(conn, "INSERT INTO raw_material_product_map (raw_material_id, product_id, method) VALUES (%s,%s,'EXACT')",
                  (r["id"], p["id"]))
                exact_links.append(r["name"])
            else:
                add_review("RAW_MATERIAL", r["name"], f"raw_materials#{r['id']}",
                           f"nom bir xil, birlik farq qiladi: xomashyo {r['unit']}, mahsulot {p['unit_type']}",
                           [_cand(p)])
            continue
        n = norm(r["name"])
        if n in by_norm:
            add_review("RAW_MATERIAL", r["name"], f"raw_materials#{r['id']}",
                       "faqat yozilishi farq qiladi (apostrof/bo'shliq/registr)", [_cand(p) for p in by_norm[n]])
            continue
        close = difflib.get_close_matches(n, list(by_norm), n=3, cutoff=0.8)
        if close:
            add_review("RAW_MATERIAL", r["name"], f"raw_materials#{r['id']}",
                       "o'xshash nom — material/standart boshqa bo'lishi mumkin",
                       [_cand(p) for c in close for p in by_norm[c]])
            continue
        # Katalogda o'xshashi yo'q: yangi xomashyo mahsuloti (ruxsatlarni egasi belgilaydi).
        sku = f"RAW-{r['id']}"
        if q(conn, "SELECT 1 FROM products WHERE sku=%s", (sku,)):
            sku = f"RAW-{r['id']}-{dt.datetime.now():%y%m%d%H%M%S}"
        pid = q(conn, """INSERT INTO products (name, sku, unit_type, rate_type, in_sales, in_production, active, product_kind)
                         VALUES (%s,%s,%s,%s,FALSE,FALSE,TRUE,'RAW_MATERIAL') RETURNING id""",
                (r["name"], sku, r["unit"] or "kg", r["unit"] or "kg"))[0]["id"]
        x(conn, "INSERT INTO raw_material_product_map (raw_material_id, product_id, method) VALUES (%s,%s,'NEW_PRODUCT')",
          (r["id"], pid))
        created.append(r["name"])
        # by_norm ga QO'SHILMAYDI: xomashyolar faqat asl katalog bilan solishtiriladi,
        # aks holda yangi «… Ko'k» keyingi «… Qizil» ni «o'xshash» deb reviewga tushirardi.

    # Ledgerdagi katalogda yo'q nomlar.
    pnames = {p["name"] for p in q(conn, "SELECT name FROM products")}
    all_products = q(conn, "SELECT id, name, unit_type FROM products")
    by_norm = {}
    for p in all_products:
        by_norm.setdefault(norm(p["name"]), []).append(p)
    orphans: dict[str, dict] = {}
    for key, t, c, _ in LEDGER_COLUMNS:
        s = schema_of(conn, key)
        if not rel_exists(conn, s, t):
            continue
        for r in q(conn, f'SELECT "{c}" AS name, count(*) n FROM {ident(s, t)} WHERE "{c}" IS NOT NULL GROUP BY 1'):
            if r["name"] in pnames:
                continue
            o = orphans.setdefault(r["name"], {"rows": 0, "tables": []})
            o["rows"] += r["n"]
            o["tables"].append(f"{t}.{c}")
    for name, o in sorted(orphans.items()):
        n = norm(name)
        cands = by_norm.get(n) or [p for c in difflib.get_close_matches(n, list(by_norm), n=3, cutoff=0.8)
                                   for p in by_norm[c]]
        add_review("LEDGER_NAME", name, ", ".join(o["tables"]),
                   "ledgerda bor, katalogda aniq nomi yo'q", [_cand(p) for p in cands], o["rows"])
    return len(exact_links) + len(created) + review, {
        "exact_links": exact_links, "new_products": created,
        "review_items": review, "ledger_orphan_names": len(orphans)}


def unit_mismatches(conn) -> list[str]:
    """Xomashyo birligi bog'langan mahsulot birligidan farq qilsa — ro'yxat (konvertatsiya qilinmaydi)."""
    return [f'{r["raw"]} ({r["ru"]}) → #{r["pid"]} {r["pname"]} ({r["pu"]})' for r in q(conn, """
        SELECT r.name raw, lower(COALESCE(NULLIF(r.unit_type,''), r.unit)) ru, p.id pid, p.name pname, lower(p.unit_type) pu
          FROM raw_material_product_map m JOIN raw_materials r ON r.id = m.raw_material_id
          JOIN products p ON p.id = m.product_id
         WHERE lower(COALESCE(NULLIF(r.unit_type,''), r.unit)) IS DISTINCT FROM lower(p.unit_type)
         ORDER BY r.name""")]


def step_owner_links(conn) -> tuple[int, dict]:
    raw = x(conn, """INSERT INTO raw_material_product_map (raw_material_id, product_id, method)
                     SELECT r.id, mr.resolved_product_id, 'OWNER_REVIEW'
                       FROM migration_review mr JOIN raw_materials r ON r.name = mr.name
                      WHERE mr.kind='RAW_MATERIAL' AND mr.status='RESOLVED'
                     ON CONFLICT (raw_material_id) DO NOTHING""")
    bad = unit_mismatches(conn)
    if bad:
        raise Halt(4, "Xomashyo birligi tanlangan mahsulot birligiga mos emas (miqdor konvertatsiyasiz o'zgarib "
                      "ketardi) — qadam bekor qilindi. Bir xil birlikdagi mahsulotni tanlang: " + "; ".join(bad))
    alias = x(conn, """INSERT INTO catalog_name_alias (name, product_id)
                       SELECT name, resolved_product_id FROM migration_review
                        WHERE kind='LEDGER_NAME' AND status='RESOLVED'
                       ON CONFLICT (name) DO NOTHING""")
    return raw + alias, {"raw_links": raw, "name_aliases": alias}


def raw_identity_conflicts(conn) -> dict[str, int]:
    """Xomashyo qatorlarida product_id bog'langan xomashyo ID sidan farq qiladigan qatorlar soni."""
    out = {}
    for (key, t, c), flt in RAW_ROW_FILTER.items():
        pid = next(p for k, tb, cc, p in LEDGER_COLUMNS if (k, tb, cc) == (key, t, c))
        s = schema_of(conn, key)
        if not rel_exists(conn, s, t) or not col_exists(conn, s, t, pid):
            continue
        n = q(conn, f"""SELECT count(*) n FROM {ident(s, t)} t
                          JOIN raw_materials r ON r.name = t."{c}"
                          JOIN raw_material_product_map m ON m.raw_material_id = r.id
                         WHERE {flt} AND t."{pid}" IS DISTINCT FROM m.product_id""")[0]["n"]
        if n:
            out[f"{key}.{t}.{pid}"] = n
    return out


def step_backfill(conn) -> tuple[int, dict]:
    total, per, missing = 0, {}, {}
    for key, t, c, pid in LEDGER_COLUMNS:
        s = schema_of(conn, key)
        if not rel_exists(conn, s, t):
            continue
        n = 0
        flt = RAW_ROW_FILTER.get((key, t, c))
        if flt:
            # 1) xomashyo qatorlari — faqat tasdiqlangan xomashyo→mahsulot bog'lanishi orqali
            n += x(conn, f"""UPDATE {ident(s, t)} t SET "{pid}" = m.product_id
                               FROM raw_materials r JOIN raw_material_product_map m ON m.raw_material_id = r.id
                              WHERE r.name = t."{c}" AND {flt} AND t."{pid}" IS NULL""")
        # 2) qolganlari — aniq mahsulot nomi yoki egasi tasdiqlagan eski nom (alias)
        n += x(conn, f"""UPDATE {ident(s, t)} t SET "{pid}" = m.product_id
                           FROM (SELECT name, id AS product_id FROM products
                                 UNION ALL SELECT name, product_id FROM catalog_name_alias) m
                          WHERE m.name = t."{c}" AND t."{pid}" IS NULL""")
        per[f"{key}.{t}.{pid}"] = n
        total += n
        left = q(conn, f'SELECT count(*) n FROM {ident(s, t)} WHERE "{c}" IS NOT NULL AND "{pid}" IS NULL')[0]["n"]
        if left:
            missing[f"{key}.{t}.{pid}"] = left
    if missing:
        raise Halt(4, f"product_id bo'sh qolgan qatorlar bor — qadam bekor qilindi: {missing}")
    conflicts = raw_identity_conflicts(conn)
    if conflicts:
        raise Halt(4, f"Xomashyo qatorlari tasdiqlangan xomashyo ID siga mos emas — qadam bekor qilindi: {conflicts}")
    return total, {"filled": per}


def step_recipes(conn) -> tuple[int, dict]:
    # Chiqish mahsuloti 05_backfill to'ldirgan product_materials.product_id dan olinadi
    # (aniq nom YOKI egasi tasdiqlagan alias) — nom bo'yicha qayta qidirilmaydi.
    rows = q(conn, """SELECT pm.id, pm.product_name, pm.quantity_required, pm.product_id,
                             m.product_id component_id, c.unit_type component_unit, r.name raw_name,
                             COALESCE(NULLIF(r.unit_type,''), r.unit) raw_unit
                        FROM product_materials pm
                        JOIN raw_materials r ON r.id = pm.raw_material_id
                        LEFT JOIN raw_material_product_map m ON m.raw_material_id = pm.raw_material_id
                        LEFT JOIN products c ON c.id = m.product_id
                       ORDER BY pm.id""")
    inserted, skipped_self, problems = 0, [], []
    for r in rows:
        if r["product_id"] is None or r["component_id"] is None:
            problems.append(f"product_materials#{r['id']} {r['product_name']} ← {r['raw_name']}: ID topilmadi")
            continue
        if (r["raw_unit"] or "").lower() != (r["component_unit"] or "").lower():
            problems.append(f"product_materials#{r['id']} {r['product_name']} ← {r['raw_name']}: xomashyo birligi "
                            f"{r['raw_unit']}, komponent birligi {r['component_unit']} — miqdor konvertatsiyasiz o'tkazilmaydi")
            continue
        if r["product_id"] == r["component_id"]:
            skipped_self.append(f"#{r['id']} {r['product_name']}")
            continue
        inserted += x(conn, """INSERT INTO product_recipes (product_id, component_product_id, qty_per_unit, unit, source)
                               VALUES (%s,%s,%s,%s,'migration')""",
                      (r["product_id"], r["component_id"], r["quantity_required"], (r["component_unit"] or "").lower()))
    if problems:
        raise Halt(4, "Retseptni ID ga o'tkazib bo'lmadi: " + "; ".join(problems))
    return inserted, {"recipes": inserted, "skipped_self_consuming": skipped_self, "source_rows": len(rows)}


def step_production_ledger(conn) -> tuple[int, dict]:
    with conn.cursor() as cur:
        cur.execute(LEDGER_SQL.read_text())
    deps = q(conn, """SELECT w.id, w.name, w.production_line_id FROM warehouses w
                       WHERE w.kind='department' ORDER BY w.production_line_id""")
    lines = q(conn, "SELECT count(*) n FROM production_lines")[0]["n"]
    if len(deps) != lines:
        raise Halt(4, f"Bo'lim joylari soni ({len(deps)}) liniyalar soniga ({lines}) teng emas")
    # Bir joyda bitta product_id ga bir nechta nom-qator (alias) — yagona ledger ularni
    # avtomatik birlashtirmaydi; hisobotda ko'rsatiladi, yozuvchi bunday joyda rad etadi.
    dup = q(conn, """SELECT warehouse_id, product_id, array_agg(product ORDER BY product) names
                       FROM inventory WHERE product_id IS NOT NULL
                      GROUP BY 1,2 HAVING count(*) > 1 ORDER BY 1,2""")
    return len(deps), {"department_warehouses": deps, "inventory_alias_duplicates": dup}


STEP_FUNCS = {"01_schema": step_schema, "03_classify": step_classify,
              "04_owner_links": step_owner_links, "05_backfill_product_id": step_backfill, "06_recipes": step_recipes,
              "07_production_ledger": step_production_ledger}


# ── darvoza va hisobot ─────────────────────────────────────────────────────
def open_review(conn) -> list[dict]:
    return q(conn, """SELECT kind, name, source_ref, reason, candidates, rows_affected
                        FROM migration_review WHERE status='OPEN' ORDER BY kind, rows_affected DESC, name""")


def print_review(items: list[dict]) -> None:
    print(f"\nTO'XTADI: {len(items)} ta nom qo'lda tekshirilishi kerak (migration_review, status=OPEN).")
    print("Hal qilish: migrate_catalog.py resolve --kind K --name 'NOM' --product-id ID --by ISM\n")
    for it in items:
        c = "; ".join(f'#{p["product_id"]} {p["name"]} ({p["unit"]})' for p in it["candidates"]) or "nomzod yo'q"
        print(f'  [{it["kind"]}] {it["name"]} — {it["reason"]} ({it["rows_affected"]} qator; {it["source_ref"]}) → {c}')


def verify(before: dict, after: dict, conn, created_in_baseline: int = 0) -> dict:
    inv_changed = sorted(k for k in set(before["inventory"]) | set(after["inventory"])
                         if before["inventory"].get(k) != after["inventory"].get(k))
    rows_changed = {k: [before["tables"].get(k), after["tables"].get(k)] for k in after["tables"]
                    if k != "main.products" and before["tables"].get(k) != after["tables"].get(k)}
    created = q(conn, "SELECT count(*) n FROM raw_material_product_map WHERE method='NEW_PRODUCT'")[0]["n"]
    # Mahsulot o'chirilmaydi; egasi review paytida qo'lda yangi mahsulot ochishi mumkin.
    # Asos 02_full_reset snapshoti bo'lsa, o'shanda yaratilgan xomashyo mahsulotlari asosda allaqachon bor.
    products_ok = after["tables"]["main.products"] >= before["tables"]["main.products"] + created - created_in_baseline
    nulls = {}
    for key, t, c, pid in LEDGER_COLUMNS:
        s = schema_of(conn, key)
        if rel_exists(conn, s, t):
            n = q(conn, f'SELECT count(*) n FROM {ident(s, t)} WHERE "{c}" IS NOT NULL AND "{pid}" IS NULL')[0]["n"]
            if n:
                nulls[f"{t}.{pid}"] = n
    conflicts = raw_identity_conflicts(conn)
    units = unit_mismatches(conn)
    return {"inventory_changed": inv_changed, "row_counts_changed": rows_changed,
            "raw_identity_conflicts": conflicts, "raw_unit_mismatches": units,
            "products_before": before["tables"]["main.products"], "products_after": after["tables"]["main.products"],
            "new_products": created,
            "owner_added_products": after["tables"]["main.products"] - before["tables"]["main.products"] - created
                                    + created_in_baseline,
            "products_count_ok": products_ok, "product_id_nulls": nulls,
            "recipes": q(conn, "SELECT count(*) n FROM product_recipes")[0]["n"],
            "ok": not inv_changed and not rows_changed and products_ok and not nulls and not conflicts and not units}


def write_report(report_dir: Path, rep: dict) -> None:
    report_dir.mkdir(parents=True, exist_ok=True)
    (report_dir / "catalog-migration.json").write_text(json.dumps(rep, default=str, ensure_ascii=False, indent=1))
    v = rep["verification"]
    md = ["# Katalog migratsiyasi — tasdiqlash hisoboti", "",
          f"- Mahsulotlar: {v['products_before']} → {v['products_after']} (yangi xomashyo mahsuloti: {v['new_products']})",
          f"- Retseptlar (ID): {v['recipes']}",
          f"- Joy × mahsulot qoldig'i o'zgargan: {len(v['inventory_changed'])}",
          f"- Ledger qatorlar soni o'zgargan jadvallar: {v['row_counts_changed'] or 'yo‘q'}",
          f"- product_id bo'sh qatorlar: {v['product_id_nulls'] or 'yo‘q'}",
          f"- Xomashyo qatorlari ID farqi: {v['raw_identity_conflicts'] or 'yo‘q'}; birlik farqi: {v['raw_unit_mismatches'] or 'yo‘q'}",
          f"- Natija: **{'MOS' if v['ok'] else 'FARQ BOR'}**", "", "## Qadamlar", ""]
    for s, d in rep["steps"].items():
        md.append(f"- `{s}`: {json.dumps(d, default=str, ensure_ascii=False)}")
    (report_dir / "catalog-migration.md").write_text("\n".join(md) + "\n")


def backup(dsn: str, backup_dir: Path) -> Path:
    backup_dir.mkdir(parents=True, exist_ok=True)
    path = backup_dir / f"pre-catalog-{dt.datetime.now():%Y%m%d-%H%M%S}.dump"
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    dsn_no_opts = dsn.split("?")[0]
    subprocess.run(["pg_dump", "-Fc", "-f", str(path), dsn_no_opts], check=True, env=env)
    # Tekshiruv: arxiv o'qiladi va jadvallar ro'yxati bo'sh emas.
    toc = subprocess.run(["pg_restore", "-l", str(path)], check=True, capture_output=True, text=True, env=env).stdout
    if " TABLE DATA " not in toc:
        raise Halt(5, f"backup tekshiruvi o'tmadi: {path}")
    return path


def run(a) -> int:
    conn = connect(a.dsn, a.production)
    ms = main_schema(conn)
    missing = [t for t in REQUIRED_TABLES if not rel_exists(conn, ms, t)]
    if missing:
        raise Halt(2, f"Kerakli jadvallar yo'q ({ms}): {missing}")
    done = journal(conn)
    conn.rollback()
    if "99_complete" in done:
        print("Migratsiya allaqachon tugallangan (99_complete). Bazaga hech narsa yozilmadi.")
        return 0

    bpath = backup(a.dsn, Path(a.backup_dir)) if not a.no_backup else None
    print(f"Backup: {bpath or 'O‘TKAZILDI (--no-backup, faqat test)'}")
    before = snapshot(conn)
    conn.rollback()
    ensure_journal(conn)
    conn.commit()
    done = journal(conn)
    steps_detail = {k: {i: j for i, j in (v["detail"] or {}).items() if i not in ("snapshot_before", "snapshot_after_reset")}
                    for k, v in done.items()}

    for step in STEPS:
        if step in done:
            continue
        if step == "04_owner_links":
            items = open_review(conn)
            if items:
                conn.rollback()
                print_review(items)
                return 3
        if step == "99_complete":
            after = snapshot(conn)
            base, created_in_base = before_first(conn, before)
            rep = {"steps": steps_detail, "verification": verify(base, after, conn, created_in_base),
                   "backup": str(bpath) if bpath else None}
            if not rep["verification"]["ok"]:
                conn.rollback()
                write_report(Path(a.report_dir), rep)
                raise Halt(4, f"Tasdiqlash o'tmadi: {rep['verification']}")
            mark(conn, step, 0, {"verification": rep["verification"]})
            conn.commit()
            write_report(Path(a.report_dir), rep)
            print(f"TAYYOR. Hisobot: {a.report_dir}/catalog-migration.md")
            return 0
        try:
            rows, detail = STEP_FUNCS[step](conn)
            if step == "01_schema":
                detail["snapshot_before"] = before
            mark(conn, step, rows, detail)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        steps_detail[step] = {k: v for k, v in detail.items() if k != "snapshot_before"}
        print(f"  ✓ {step}: {rows}")
    return 0


def before_first(conn, current_before: dict) -> tuple[dict, int]:
    """Solishtirish asosi. Darvozada to'liq qayta boshlash (full_reset.py, 02_full_reset) bajarilgan
    bo'lsa — reset tugagandagi snapshot: reset qoldiq/katalog o'zgarishi (audit bilan) ataylab qilingan,
    migratsiyaning o'zi esa undan keyin hech narsani o'zgartirmasligi kerak. Aks holda birinchi
    ishga tushirishdagi (01_schema oldidan) snapshot. Ikkinchi qiymat — asosda allaqachon bor
    NEW_PRODUCT xomashyo mahsulotlari soni."""
    r = q(conn, """SELECT detail -> 'snapshot_after_reset' s, (detail ->> 'new_product_maps_at_reset')::int n
                     FROM migration_runs WHERE step='02_full_reset'""")
    if r and r[0]["s"]:
        return r[0]["s"], r[0]["n"] or 0
    r = q(conn, "SELECT detail -> 'snapshot_before' s FROM migration_runs WHERE step='01_schema'")
    return (r[0]["s"] if r and r[0]["s"] else current_before), 0


def resolve(a) -> int:
    conn = connect(a.dsn, a.production)
    if a.kind == "RAW_MATERIAL":
        r = q(conn, """SELECT lower(COALESCE(NULLIF(r.unit_type,''), r.unit)) ru, lower(p.unit_type) pu, p.name
                         FROM raw_materials r, products p WHERE r.name=%s AND p.id=%s""", (a.name, a.product_id))
        if r and r[0]["ru"] != r[0]["pu"]:
            print(f"RAD ETILDI: xomashyo birligi {r[0]['ru']}, #{a.product_id} {r[0]['name']} birligi {r[0]['pu']}. "
                  "Miqdorlar konvertatsiyasiz o'zgarib ketadi — bir xil birlikdagi mahsulotni tanlang yoki yarating.")
            return 1
    n = x(conn, """UPDATE migration_review SET status='RESOLVED', resolved_product_id=%s, resolved_by=%s, resolved_at=now()
                    WHERE kind=%s AND name=%s AND status='OPEN'
                      AND EXISTS (SELECT 1 FROM products WHERE id=%s)""",
          (a.product_id, a.by, a.kind, a.name, a.product_id))
    conn.commit()
    print("hal qilindi" if n else "topilmadi (nom/tur/product_id noto'g'ri yoki allaqachon hal qilingan)")
    return 0 if n else 1


def status(a) -> int:
    conn = connect(a.dsn, a.production)
    j = journal(conn)
    print(json.dumps({"steps_done": sorted(j)}, ensure_ascii=False))
    if rel_exists(conn, main_schema(conn), "migration_review"):
        items = open_review(conn)
        if items:
            print_review(items)
    return 0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["run", "resolve", "status"])
    ap.add_argument("--dsn", required=True)
    ap.add_argument("--production", action="store_true")
    ap.add_argument("--backup-dir", default=str(HERE.parent.parent / "backups" / "cutover-migration"))
    ap.add_argument("--report-dir", default=str(HERE.parent.parent / "docs" / "cutover"))
    ap.add_argument("--no-backup", action="store_true")
    ap.add_argument("--kind", choices=["RAW_MATERIAL", "LEDGER_NAME"])
    ap.add_argument("--name")
    ap.add_argument("--product-id", type=int)
    ap.add_argument("--by")
    a = ap.parse_args()
    if a.no_backup and urlparse(a.dsn).hostname not in ("127.0.0.1", "localhost", "::1"):
        sys.exit("--no-backup faqat lokal test bazasida ruxsat etiladi")
    try:
        sys.exit({"run": run, "resolve": resolve, "status": status}[a.cmd](a))
    except Halt as h:
        print(f"XATO: {h}", file=sys.stderr)
        sys.exit(h.code)


if __name__ == "__main__":
    main()
