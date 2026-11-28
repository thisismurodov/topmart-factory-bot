"""full_reset.py va daily_count.py uchun umumiy yordamchilar (#291).

Xavfsizlik: ulanish migrate_catalog.connect orqali — loopback bo'lmagan host faqat
`--production` + CUTOVER_GO_REFERENCE bilan; sessiya `topmart.cutover_writer=on`.
"""
from __future__ import annotations

import json
from decimal import Decimal

from migrate_catalog import DIST, q, x, rel_exists, col_exists  # noqa: F401

PROTECTED_WAREHOUSE_NAMES = ("C-03",)      # Top Mart joyi — tegilmaydi
PROTECTED_LOCATION_TYPES = ("vehicle",)    # DM-001 pilot — tegilmaydi
COUNT_REASON = "physical_count_adjustment"
RESET_REASON = "physical_count_reset"


def dumps(o) -> str:
    return json.dumps(o, default=lambda v: str(v) if isinstance(v, Decimal) else str(v), ensure_ascii=False)


def audit(conn, table: str, action: str, record_id, by: str, old, new, ts) -> None:
    x(conn, """INSERT INTO audit_logs (table_name, action, record_id, changed_by, old_data, new_data, created_at)
               VALUES (%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s)""",
      (table, action, None if record_id is None else str(record_id), by,
       None if old is None else dumps(old), None if new is None else dumps(new), ts))


def dist_has(conn, table: str) -> bool:
    return rel_exists(conn, DIST, table)


def sku_taken(conn, sku: str) -> bool:
    if q(conn, "SELECT 1 FROM products WHERE sku=%s", (sku,)):
        return True
    # Distribution bot mahsuloti bilan tasodifiy SKU mosligi uni noto'g'ri mahsulotga ulab qo'yardi.
    return dist_has(conn, "mahsulotlar") and bool(
        q(conn, f'SELECT 1 FROM "{DIST}".mahsulotlar WHERE sku=%s', (sku,)))


def unique_sku(conn, product_id: int) -> str:
    base = f"SN-{product_id:05d}"
    sku, i = base, 1
    while sku_taken(conn, sku):
        i += 1
        sku = f"{base}-{i}"
    return sku


def create_product(conn, name: str, unit: str, *, active: bool, kind: str | None, by: str, ts, why: dict) -> dict:
    """Yangi katalog identifikatori: yagona ID + yagona SKU. Savdo/ishlab chiqarish ruxsatlari yopiq —
    profil va ruxsatlarni egasi dashboardda belgilaydi."""
    pid = q(conn, "SELECT nextval(pg_get_serial_sequence('products','id')) id")[0]["id"]
    sku = unique_sku(conn, pid)
    cols = ["id", "name", "sku", "unit_type", "rate_type", "rate", "default_sale_price", "weight",
            "in_sales", "in_production", "active"]
    vals = [pid, name, sku, unit, unit, 0, 0, 1, False, False, active]
    if kind and col_exists(conn, q(conn, "SELECT current_schema() s")[0]["s"], "products", "product_kind"):
        cols.append("product_kind")
        vals.append(kind)
    x(conn, f"INSERT INTO products ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(vals))})", vals)
    row = {"id": pid, "name": name, "sku": sku, "unit_type": unit, "active": active, "product_kind": kind}
    audit(conn, "products", "INSERT", pid, by, None, {**row, **why}, ts)
    return row


def ensure_sku(conn, product: dict, by: str, ts, why: dict) -> str:
    """Bo'sh SKU li mahsulotga yagona SKU beradi (mavjud SKU o'zgarmaydi)."""
    if (product.get("sku") or "").strip():
        return product["sku"]
    sku = unique_sku(conn, product["id"])
    x(conn, "UPDATE products SET sku=%s WHERE id=%s AND sku=''", (sku, product["id"]))
    audit(conn, "products", "UPDATE", product["id"], by, {"sku": ""}, {"sku": sku, **why}, ts)
    product["sku"] = sku
    return sku
