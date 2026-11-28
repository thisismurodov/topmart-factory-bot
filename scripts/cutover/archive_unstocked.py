"""Qoldig'i hech qayerda yo'q faol mahsulotlarni arxivlash (egasining qarori, 2026-11-28).

  python3 archive_unstocked.py --dsn DSN [--commit]
  (prod: --production + CUTOVER_GO_REFERENCE; egasining tasdig'idan keyingina)

Egasi: «faqat C-03 da va mashina omborida bor mahsulotlarni saqlab qol, qolganini arxivla».
Qoldig'i bor mahsulotlar (C-03, DM-001, sanalgan konteynerlar, bo'limlar) tegilmaydi.

BITTA tranzaksiyada (quruq rejimda oxirida ROLLBACK):
  1. products: active=FALSE, in_sales=FALSE (o'chirilmaydi, tarix saqlanadi) + audit;
  2. distribution.mahsulotlar: SKU orqali bog'langan qator faol=0 (agentlar ro'yxatidan chiqadi) + audit;
  3. DM-001 maqsadli qoldiqlari (vehicle_stock_targets): ochiq qatorlar kechagi sana bilan yopiladi + audit;
  4. shu mahsulotlar bo'yicha 'pending' to'ldirish so'rovlari bekor qilinadi + audit.
Takroriy ishga tushirish: to'plam bo'sh bo'lsa hech narsa yozmaydi.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from migrate_catalog import Halt, connect, q, x  # noqa: E402
from reset_common import audit, dumps  # noqa: E402

BY = "owner-archive-unstocked-20261128"
REASON = "egasi: qoldig'i yo'q — arxiv (faqat qoldig'i bor mahsulotlar saqlanadi)"


def run(conn) -> dict:
    ts = q(conn, "SELECT now() ts")[0]["ts"]
    prods = q(conn, """
        SELECT p.id, p.name, p.sku, p.in_sales, p.in_production FROM products p
         WHERE p.active
           AND NOT EXISTS (SELECT 1 FROM inventory i WHERE i.product_id=p.id
                            AND (i.quantity<>0 OR COALESCE(i.weight_kg,0)<>0))
           AND NOT EXISTS (SELECT 1 FROM stock_by_location s WHERE s.product_id=p.id
                            AND (s.quantity<>0 OR COALESCE(s.weight_kg,0)<>0))
         ORDER BY p.name FOR UPDATE""")
    ids = [p["id"] for p in prods]
    rep = {"products": [p["name"] for p in prods], "dist_deactivated": [], "targets_closed": [], "requests_cancelled": []}
    if not ids:
        return rep
    why = {"reason": REASON}
    for p in prods:
        x(conn, "UPDATE products SET active=FALSE, in_sales=FALSE WHERE id=%s", (p["id"],))
        audit(conn, "products", "UPDATE", p["id"], BY, {"active": True, "in_sales": p["in_sales"]},
              {"active": False, "in_sales": False, **why}, ts)
    skus = [p["sku"] for p in prods if (p["sku"] or "").strip()]
    for m in q(conn, "SELECT id, nomi, sku FROM distribution.mahsulotlar WHERE sku = ANY(%s) AND faol=1 FOR UPDATE", (skus,)):
        x(conn, "UPDATE distribution.mahsulotlar SET faol=0 WHERE id=%s", (m["id"],))
        audit(conn, "distribution.mahsulotlar", "UPDATE", m["id"], BY, {"faol": 1}, {"faol": 0, "sku": m["sku"], **why}, ts)
        rep["dist_deactivated"].append(m["nomi"])
    for t in q(conn, """SELECT id, product_name, effective_from FROM distribution.vehicle_stock_targets
                         WHERE public_product_id = ANY(%s) AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
                         FOR UPDATE""", (ids,)):
        x(conn, """UPDATE distribution.vehicle_stock_targets
                      SET effective_to = GREATEST(effective_from, CURRENT_DATE - 1) WHERE id=%s""", (t["id"],))
        audit(conn, "distribution.vehicle_stock_targets", "UPDATE", t["id"], BY, {"effective_to": None},
              {"effective_to": "CURRENT_DATE-1", **why}, ts)
        rep["targets_closed"].append(t["product_name"])
    for r in q(conn, """SELECT id, product_name FROM distribution.vehicle_replenishment_requests
                         WHERE public_product_id = ANY(%s) AND status='pending' FOR UPDATE""", (ids,)):
        x(conn, """UPDATE distribution.vehicle_replenishment_requests
                      SET status='cancelled', cancelled_by=0, cancelled_at=NOW(), resolved_at=NOW() WHERE id=%s""", (r["id"],))
        audit(conn, "distribution.vehicle_replenishment_requests", "UPDATE", r["id"], BY, {"status": "pending"},
              {"status": "cancelled", **why}, ts)
        rep["requests_cancelled"].append(r["product_name"])
    left = q(conn, """SELECT count(*) n FROM products p WHERE p.active AND NOT EXISTS
                       (SELECT 1 FROM stock_by_location s WHERE s.product_id=p.id
                         AND (s.quantity<>0 OR COALESCE(s.weight_kg,0)<>0))""")[0]["n"]
    if left:
        raise Halt(4, f"Tekshiruv o'tmadi: {left} ta qoldiqsiz faol mahsulot qoldi")
    audit(conn, "catalog", "ARCHIVE_UNSTOCKED", None, BY, None,
          {**why, "count": len(ids), "products": rep["products"]}, ts)
    return rep


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dsn", required=True)
    ap.add_argument("--production", action="store_true")
    ap.add_argument("--commit", action="store_true")
    a = ap.parse_args()
    try:
        conn = connect(a.dsn, a.production)
        rep = run(conn)
        if a.commit:
            conn.commit()
            rep["status"] = "COMMITTED"
        else:
            conn.rollback()
            rep["status"] = "DRY RUN — ROLLBACK"
        summary = {k: (len(v) if isinstance(v, list) else v) for k, v in rep.items()}
        print(dumps({"summary": summary, **rep}))
    except Halt as h:
        print(f"XATO: {h}", file=sys.stderr)
        sys.exit(h.code)


if __name__ == "__main__":
    main()
