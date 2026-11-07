"""Owner-approved Reja colour receipt corrections; dry-run unless --apply."""
import argparse
import os
from decimal import Decimal as D

import psycopg2
from psycopg2.extras import RealDictCursor

ITEMS = [
    ("Reja ip 30 gr / Qora", 1254, D("0.03"), 800, [1253, 1254]),
    ("Reja ip 30 gr / Sariq", 1256, D("0.03"), 700, [1255, 1256, 1437]),
    ("Reja ip 50 gr / Sariq", 1252, D("0.05"), 300, [1251, 1252, 1435]),
    ("Reja ip 100 gr / Qora", 1242, D("0.1"), 320, [1241, 1242]),
    ("Reja ip 100 gr / Sariq", 1244, D("0.1"), 320, [1243, 1244]),
]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    conn = psycopg2.connect(os.environ["RAILWAY_DATABASE_URL"])
    try:
        with conn, conn.cursor(cursor_factory=RealDictCursor) as c:
            c.execute("SET LOCAL lock_timeout='5s'")
            c.execute("SET LOCAL statement_timeout='20s'")
            c.execute("SELECT id FROM warehouses WHERE id=9 AND name='C-03' FOR UPDATE")
            assert c.fetchone(), "Warehouse changed"
            for product, receipt_id, unit, expected_qty, expected_ids in ITEMS:
                reference = f"receipt-weight-correction:{receipt_id}"
                c.execute("SELECT quantity,weight_kg FROM inventory WHERE warehouse_id=9 "
                          "AND product=%s AND product_type='finished' FOR UPDATE", (product,))
                stock = c.fetchone()
                assert stock and stock["quantity"] == expected_qty, f"Quantity changed: {product}"
                target = stock["quantity"] * unit
                c.execute("SELECT id,quantity,weight_kg,movement_type,from_warehouse_id,"
                          "to_warehouse_id,reference,reason FROM stock_movements WHERE product=%s "
                          "AND (from_warehouse_id=9 OR to_warehouse_id=9) "
                          "ORDER BY created_at,id FOR UPDATE", (product,))
                rows = c.fetchall()
                corrections = [r for r in rows if r["reference"] == reference]
                original = [r for r in rows if r["reference"] != reference]
                assert [r["id"] for r in original] == expected_ids, f"Ledger changed: {product}"
                receipt = next(r for r in original if r["id"] == receipt_id)
                twin = original[0]
                assert receipt["movement_type"] == "IN" and receipt["from_warehouse_id"] is None
                assert twin["quantity"] == receipt["quantity"] and twin["weight_kg"] == receipt["weight_kg"]
                assert receipt["reference"].startswith("topmart-sale:")
                outgoing = [r for r in original if r["from_warehouse_id"] == 9]
                assert all(r["weight_kg"] == r["quantity"] * unit for r in outgoing), "Exit differs from confirmed weight"
                assert receipt["quantity"] - sum(r["quantity"] for r in outgoing) == stock["quantity"]
                delta = receipt["quantity"] * unit - receipt["weight_kg"]
                assert delta > 0
                if corrections:
                    assert len(corrections) == 1 and corrections[0]["weight_kg"] == delta
                    assert corrections[0]["reason"] == "receipt_weight_correction"
                    assert stock["weight_kg"] == target
                    print(product, "already corrected")
                    continue
                assert stock["weight_kg"] + delta == target, f"Stock ledger mismatch: {product}"
                print(f"{product}: {stock['quantity']} dona; {stock['weight_kg']} -> {target} kg")
                if args.apply:
                    c.execute("INSERT INTO stock_movements "
                              "(product,quantity,weight_kg,movement_type,to_warehouse_id,"
                              "product_type,reason,reference,note,created_by) "
                              "VALUES (%s,0,%s,'IN',9,'finished','receipt_weight_correction',%s,%s,%s)",
                              (product, delta, reference,
                               f"Owner confirmed 1 piece = {unit} kg. Receipt {receipt_id} "
                               f"accounting weight corrected to {receipt['quantity'] * unit} kg. "
                               f"Original documents unchanged. C-03 weight {stock['weight_kg']} -> {target}.",
                               "owner-approved-reja-color-weight-correction"))
                    c.execute("UPDATE inventory SET weight_kg=%s,updated_at=NOW() "
                              "WHERE warehouse_id=9 AND product=%s AND product_type='finished'",
                              (target, product))
                    assert c.rowcount == 1
            print("All corrections committed atomically." if args.apply else "Dry run only.")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
