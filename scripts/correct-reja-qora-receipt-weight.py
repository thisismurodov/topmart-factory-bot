"""One approved C-03 correction; dry run unless --apply is supplied.

Preserves original receipt, handoff, labels, and all piece quantities.
Refuses to run if the reviewed ledger or inventory changed.
"""
import argparse
import os
from decimal import Decimal as D

import psycopg2
from psycopg2.extras import RealDictCursor

PRODUCT = "Reja ip 50 gr / Qora"
REFERENCE = "receipt-weight-correction:1250"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    conn = psycopg2.connect(os.environ["RAILWAY_DATABASE_URL"])
    try:
        with conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute("SET LOCAL lock_timeout='5s'")
                cur.execute("SET LOCAL statement_timeout='15s'")
                cur.execute("SELECT id FROM warehouses WHERE id=9 AND name='C-03' FOR UPDATE")
                assert cur.fetchone(), "Warehouse changed"
                cur.execute("""SELECT quantity,weight_kg FROM inventory
                    WHERE warehouse_id=9 AND product=%s AND product_type='finished'
                    FOR UPDATE""", (PRODUCT,))
                stock = cur.fetchone()
                assert stock, "Inventory missing"
                cur.execute("SELECT id FROM stock_movements WHERE reference=%s", (REFERENCE,))
                if cur.fetchone():
                    print("Already applied; no changes.")
                    return
                assert stock["quantity"] == 300, "Piece quantity changed; re-review required"
                assert stock["weight_kg"] == D("3.695652173913043"), "Weight changed"
                cur.execute("""SELECT id,quantity,weight_kg,reference
                    FROM stock_movements WHERE product=%s
                    AND (from_warehouse_id=9 OR to_warehouse_id=9)
                    ORDER BY created_at,id FOR UPDATE""", (PRODUCT,))
                rows = cur.fetchall()
                assert [(r["id"], r["quantity"], r["weight_kg"], r["reference"]) for r in rows] == [
                    (1249, D(400), D("8.695652173913043"), "topmart-sale:64:1:transfer"),
                    (1250, D(400), D("8.695652173913043"), "topmart-sale:64:1:in"),
                    (1436, D(100), D(5), "vehicle-handoff:24:item:147"),
                ], "Ledger changed; re-review required"
                target = stock["quantity"] * D("0.05")
                delta = target - stock["weight_kg"]
                assert D(400) * D("0.05") - rows[1]["weight_kg"] == delta
                print(f"C-03: 300 dona; {stock['weight_kg']} kg -> {target} kg; delta +{delta} kg")
                if not args.apply:
                    print("Dry run only.")
                    return
                cur.execute("""INSERT INTO stock_movements
                    (product,quantity,weight_kg,movement_type,to_warehouse_id,
                     product_type,reason,reference,note,created_by)
                    VALUES (%s,0,%s,'IN',9,'finished','receipt_weight_correction',%s,%s,%s)""",
                    (PRODUCT, delta, REFERENCE,
                     "Owner confirmed 1 piece = 0.05 kg. Receipt movement 1250: "
                     "400 pieces corrected accounting weight 20 kg. Original records unchanged. "
                     f"C-03 300 pieces: old {stock['weight_kg']} kg, new {target} kg.",
                     "owner-approved-weight-correction"))
                cur.execute("""UPDATE inventory SET weight_kg=%s,updated_at=NOW()
                    WHERE warehouse_id=9 AND product=%s AND product_type='finished'""",
                    (target, PRODUCT))
                assert cur.rowcount == 1
        print("Committed audit movement and inventory atomically.")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
