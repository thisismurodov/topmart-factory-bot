"""Approved single-batch repair. Existing pieces and immutable passports stay intact."""
import argparse
import json
import os
import sys
import uuid
from pathlib import Path
from decimal import Decimal as D
import psycopg2
from psycopg2.extras import RealDictCursor, Json

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "artifacts/telegram-bot"))
from bot.production_credit import quote_credit, save_credit

BATCH = "NA-261109-01"
KEY = str(uuid.uuid5(uuid.NAMESPACE_URL, "topmart-production-repair:" + BATCH))
ROWS = [
    (632, 1965, "Nuxta Lenta O'rta", 20, D("0.2"), D("9821.43"), D("20"), D("0")),
    (633, 1966, "Nuxta Lenta Kichik", 5, D("0.15"), D("8928.57"), D("20"), D("4.5")),
    (634, 1967, "Nuxta Arqon Kick", 35, D("0.1"), D("4017.86"), D("35"), D("0")),
]


def audit(cur, table, key, old, new):
    def safe(value):
        return Json(json.loads(json.dumps(value, default=str)))
    cur.execute("""INSERT INTO audit_logs
        (table_name,action,record_id,changed_by,old_data,new_data)
        VALUES (%s,'UPDATE',%s,'owner-approved-production-credit-repair',%s,%s)""",
        (table,str(key),safe(old),safe(new)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    conn = psycopg2.connect(os.environ["RAILWAY_DATABASE_URL"])
    try:
        with conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SET LOCAL lock_timeout='5s'")
            cur.execute("SET LOCAL statement_timeout='30s'")
            cur.execute("SELECT id FROM warehouses WHERE id=9 AND name='C-03' FOR UPDATE")
            assert cur.fetchone()
            cur.execute("SELECT id,total_amount FROM sales WHERE operation_key=%s", (KEY,))
            existing = cur.fetchone()
            if existing:
                print("Already repaired:", dict(existing))
                return
            cur.execute("SELECT id FROM sales WHERE note LIKE %s", ("%" + BATCH + "%",))
            assert not cur.fetchall(), "A sale already references this batch"
            cur.execute("SELECT id FROM batches WHERE batch_code=%s ORDER BY id FOR UPDATE", (BATCH,))
            assert [r["id"] for r in cur.fetchall()] == [632,633,634]
            items, originals = [], []
            for bid, mid, product, qty, unit, price, stockqty, stockkg in ROWS:
                cur.execute("SELECT * FROM batches WHERE id=%s FOR UPDATE", (bid,))
                batch = cur.fetchone()
                assert batch["product"] == product and batch["quantity"] == qty
                assert batch["weight_kg"] == 0 and batch["worker"] == "Navrzubek"
                cur.execute("SELECT * FROM stock_movements WHERE id=%s FOR UPDATE", (mid,))
                movement = cur.fetchone()
                assert movement["movement_type"] == "IN" and movement["to_warehouse_id"] == 9
                assert movement["product"] == product and movement["quantity"] == qty
                assert movement["weight_kg"] is None and movement["reference"] is None
                assert movement["note"] == "Partiya: " + BATCH
                cur.execute("""SELECT id FROM stock_movements WHERE product=%s
                    AND (from_warehouse_id=9 OR to_warehouse_id=9)
                    AND created_at>%s LIMIT 1""", (product,movement["created_at"]))
                assert not cur.fetchone(), "Later movements need separate reconciliation"
                cur.execute("SELECT * FROM inventory WHERE warehouse_id=9 AND product=%s FOR UPDATE", (product,))
                stock = cur.fetchone()
                assert stock["quantity"] == stockqty and stock["weight_kg"] == stockkg
                items.append(dict(product=product,quantity=qty,weight_kg=qty*unit))
                originals.append((batch,movement,stock))
            quote = quote_credit(cur,9,items)
            assert quote["customer_id"] == 32 and D(quote["total"]) == D("381696.55")
            assert all(D(line["price"]) == row[5] for line,row in zip(quote["lines"],ROWS))
            print(json.dumps(quote,ensure_ascii=False,default=str))
            if not args.apply:
                print("Dry run: pieces unchanged; add 8.25kg, create one credit sale.")
                return
            sale_id = save_credit(cur,quote,KEY,BATCH)
            audit(cur,"sales",sale_id,None,{"batch_code":BATCH,"quote":quote})
            for index, (row,item,old) in enumerate(zip(ROWS,items,originals)):
                bid,mid,product,qty,unit,price,stockqty,stockkg = row
                batch,movement,stock = old
                kg = item["weight_kg"]
                reference = f"topmart-sale:{sale_id}:{index+1}"
                cur.execute("UPDATE batches SET weight_kg=%s WHERE id=%s", (kg,bid))
                audit(cur,"batches",bid,batch,{**batch,"weight_kg":kg})
                cur.execute("""UPDATE stock_movements SET weight_kg=%s,reference=%s
                    WHERE id=%s""", (kg,reference+":in",mid))
                audit(cur,"stock_movements",mid,movement,
                      {**movement,"weight_kg":kg,"reference":reference+":in"})
                # Matching documentary twin, at the original receipt timestamp.
                # This is NOT a second inventory credit.
                cur.execute("""INSERT INTO stock_movements
                    (product,quantity,weight_kg,movement_type,to_warehouse_id,note,
                     created_by,product_type,reference,created_at)
                    VALUES (%s,%s,%s,'TRANSFER',9,%s,'owner-approved-production-credit-repair',
                            'finished',%s,%s) RETURNING id""",
                    (product,qty,kg,"Top Mart sale #%s; existing batch %s"%(sale_id,BATCH),
                     reference+":transfer",movement["created_at"]))
                twin = cur.fetchone()["id"]
                audit(cur,"stock_movements",twin,None,{"source_receipt":mid,"reference":reference+":transfer"})
                cur.execute("UPDATE inventory SET weight_kg=weight_kg+%s,updated_at=NOW() WHERE id=%s",
                            (kg,stock["id"]))
                audit(cur,"inventory",stock["id"],stock,{**stock,"weight_kg":stockkg+kg})
                cur.execute("SELECT id,weight FROM products WHERE name=%s FOR UPDATE", (product,))
                profile = cur.fetchone()
                if profile["weight"] != unit:
                    cur.execute("UPDATE products SET weight=%s WHERE id=%s", (unit,profile["id"]))
                    audit(cur,"products",profile["id"],profile,{**profile,"weight":unit})
            print("Committed sale",sale_id,"total",quote["total"],"pieces unchanged.")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
