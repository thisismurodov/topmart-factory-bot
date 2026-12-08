"""Xato yozilgan bitta kirimni (IN) bekor qilish — teskari OUT harakati bilan (DELETE emas).

  CUTOVER_GO_REFERENCE=<go> python3 reverse_movement.py --dsn DSN --production --movement-id N --why "..." [--commit]

Asl harakat o'zgarmaydi; yangi OUT harakati bot/API bilan bir xil yagona yozuvchi (ledger_move)
orqali, `reversal:<id>` idempotency kaliti bilan yoziladi — qayta ishga tushirish ikkinchi marta
yechmaydi. Faqat IN harakatlari; C-03 / mashina joylari himoyalangan.
"""
from __future__ import annotations

import argparse
import datetime as dt
import os
import sys
from pathlib import Path

import psycopg2.extras

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1] / "artifacts" / "telegram-bot"))
from migrate_catalog import Halt, connect, q  # noqa: E402
from reset_common import PROTECTED_LOCATION_TYPES, PROTECTED_WAREHOUSE_NAMES, audit, dumps  # noqa: E402
from bot.production_ledger import ledger_move  # noqa: E402


def run(conn, movement_id: int, why: str, by: str) -> dict:
    m = q(conn, """SELECT m.*, w.name wh_name, w.location_type
                     FROM stock_movements m JOIN warehouses w ON w.id = m.to_warehouse_id
                    WHERE m.id=%s""", (movement_id,))
    if not m:
        raise Halt(4, f"#{movement_id} topilmadi yoki qabul joyi yo'q")
    m = m[0]
    if m["movement_type"] != "IN" or m["from_warehouse_id"] is not None:
        raise Halt(4, f"#{movement_id} oddiy kirim emas ({m['movement_type']})")
    if m["wh_name"] in PROTECTED_WAREHOUSE_NAMES or m["location_type"] in PROTECTED_LOCATION_TYPES:
        raise Halt(2, f"{m['wh_name']} himoyalangan joy — tegilmaydi")
    if m["product_id"] is None:
        raise Halt(4, "product_id yo'q")

    def stock():
        r = q(conn, "SELECT COALESCE(SUM(quantity),0) q, COALESCE(SUM(weight_kg),0) kg FROM inventory "
                    "WHERE warehouse_id=%s AND product_id=%s", (m["to_warehouse_id"], m["product_id"]))[0]
        return {"qty": r["q"], "kg": r["kg"]}

    before = stock()
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        mid, replayed = ledger_move(
            cur, product_id=m["product_id"], movement_type="OUT", from_wh=m["to_warehouse_id"], to_wh=None,
            quantity=m["quantity"], weight_kg=m["weight_kg"], idempotency_key=f"reversal:{movement_id}",
            created_by=by, note=f"#{movement_id} kirim bekor qilindi: {why}", reason="entry_reversal",
        )
    after = stock()
    ts = dt.datetime.now(dt.timezone.utc)
    if not replayed:
        audit(conn, "stock_movements", "REVERSE", movement_id, by,
              {"movement_id": movement_id, "qty": m["quantity"], "weight_kg": m["weight_kg"]},
              {"reversal_movement_id": mid, "why": why}, ts)
    return {"status": "ALREADY_REVERSED" if replayed else "APPLIED", "movement": movement_id,
            "reversal_movement": mid, "product": m["product"], "location": m["wh_name"],
            "qty": m["quantity"], "kg": m["weight_kg"], "before": before, "after": after}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dsn", required=True)
    ap.add_argument("--production", action="store_true")
    ap.add_argument("--movement-id", type=int, required=True)
    ap.add_argument("--why", required=True)
    ap.add_argument("--commit", action="store_true")
    a = ap.parse_args()
    by = os.environ.get("CUTOVER_GO_REFERENCE", "").strip() or "local"
    try:
        conn = connect(a.dsn, a.production)
        rep = run(conn, a.movement_id, a.why, by)
        if a.commit and rep["status"] == "APPLIED":
            conn.commit()
            rep["status"] = "COMMITTED"
        else:
            conn.rollback()
            if rep["status"] == "APPLIED":
                rep["status"] = "DRY RUN — ROLLBACK"
        print(dumps(rep))
    except Halt as h:
        print(f"XATO: {h}", file=sys.stderr)
        sys.exit(h.code)


if __name__ == "__main__":
    main()
