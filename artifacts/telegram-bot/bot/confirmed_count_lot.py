"""Owner-confirmed per-piece weights for ONE counted lot, not catalog weights."""
from decimal import Decimal


WAREHOUSE_ID = 9
REFERENCE = "physical-count:C-03:2026-11-24:140150"
# Values apply to the inventory documented in REFERENCE only. New receipts
# are independent lots even when they share one of these SKUs.
UNIT_KG = {
    "10X10-STRUPA-RANGLI": Decimal("0.115"),
    "20-X-5-STRUPA": Decimal("0.230"),
    "NUXTA-ARQON-ORTA": Decimal("0.300"),
    "NUXTA-LENTA-KICHIK": Decimal("0.300"),
    "PERCHATKA-KOFE": Decimal("0.048"),
    "PERCHATKA-QORA-NUXTA": Decimal("0.025"),
    "PERCHATKA-SALAT": Decimal("0.040"),
    "REJA-IP-PP-115-GRAMM": Decimal("0.110"),
}


def applies(warehouse_id, sku):
    return warehouse_id == WAREHOUSE_ID and sku in UNIT_KG


def read_lot(cur, warehouse_id, product, sku):
    """Validate count provenance and get the post-count movement boundary."""
    if not applies(warehouse_id, sku):
        raise ValueError("Bu SKU yoki ombor uchun sanoq vazni tasdiqlanmagan.")
    cur.execute("""
        SELECT (a.new_data->>'physical_count')::numeric pieces,
               (a.new_data->>'quantity')::numeric inventory_qty,
               (a.new_data->>'weight_kg')::numeric kg,
               (SELECT max(m.id) FROM public.stock_movements m
                 WHERE m.reference=a.new_data->>'count_reference'
                   AND m.reason='physical_count_adjustment'
                   AND m.created_at=a.created_at
                   AND m.product=i.product
                   AND (m.from_warehouse_id=i.warehouse_id OR
                        m.to_warehouse_id=i.warehouse_id)) last_count_move
          FROM public.audit_logs a
          JOIN public.inventory i ON a.record_id=i.id::text
          JOIN public.products p ON p.name=i.product
          JOIN public.warehouses w ON w.id=i.warehouse_id
         WHERE a.table_name='inventory' AND a.action='UPDATE'
           AND a.changed_by='owner-confirmed-physical-count'
           AND a.new_data->>'count_reference'=%s AND a.new_data->>'sku'=p.sku
           AND p.sku=%s AND i.product=%s AND i.warehouse_id=%s AND w.name='C-03'
           AND a.new_data->>'product'=i.product
           AND a.new_data->>'warehouse_id'=i.warehouse_id::text
           AND a.new_data->>'sale_unit'='dona' AND p.unit_type='dona'
    """, (REFERENCE, sku, product, warehouse_id))
    rows = cur.fetchall()
    if len(rows) != 1:
        raise ValueError("Tasdiqlangan C-03 sanoq yozuvi aniq topilmadi.")
    r = rows[0]
    if (not r["last_count_move"] or not r["pieces"] or r["pieces"] <= 0
            or r["pieces"] != r["pieces"].to_integral_value()
            or r["pieces"] != r["inventory_qty"] or r["kg"] != r["pieces"] * UNIT_KG[sku]):
        raise ValueError("C-03 sanoq yozuvi tasdiqlangan dona vazniga mos emas.")
    return (r["pieces"], r["kg"]), r["last_count_move"]
