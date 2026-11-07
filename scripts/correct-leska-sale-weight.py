"""Approved Leska claim accounting correction. Dry-run unless --apply.

No inventory or passport changes. Refuses to operate after any claim sale/return.
"""
import argparse
import os
from decimal import Decimal as D
import psycopg2
from psycopg2.extras import Json, RealDictCursor


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    conn = psycopg2.connect(os.environ["RAILWAY_DATABASE_URL"])
    try:
        with conn, conn.cursor(cursor_factory=RealDictCursor) as c:
            c.execute("SET LOCAL lock_timeout='5s'")
            c.execute("SET LOCAL statement_timeout='20s'")
            c.execute("SELECT id FROM public.warehouses WHERE id=37 FOR UPDATE")
            assert c.fetchone()
            c.execute("SELECT quantity,weight_kg FROM public.inventory "
                      "WHERE warehouse_id=37 AND product='Leska 65 gramm' FOR UPDATE")
            stock = c.fetchone()
            assert stock and stock["quantity"] == 240 and stock["weight_kg"] == 16, "Stock changed"
            c.execute("SELECT quantity,weight_kg,note FROM public.stock_movements WHERE id=1493 "
                      "AND reference='owner-weight-correction-20261017:inventory:927'")
            audit = c.fetchone()
            assert audit and audit["quantity"] == 0 and audit["weight_kg"] == 112
            assert "120 pieces = 8 kg" in audit["note"]
            c.execute("SELECT quantity,weight_kg FROM public.stock_movements WHERE id=1811 "
                      "AND reference='vehicle-handoff:38:item:228'")
            assert c.fetchone() == {"quantity": D(120), "weight_kg": D(8)}
            c.execute("SELECT id,handoff_id,mahsulot_id,status,unit_weight_kg,"
                      "pieces_in_label,remaining_quantity FROM distribution.vehicle_label_claims "
                      "WHERE id IN (504,740) AND vehicle_id=1 ORDER BY id FOR UPDATE")
            rows = c.fetchall()
            assert len(rows) == 2
            for row, hid, unit in zip(rows, (24,38), (D(1),D("0.0667"))):
                assert (row["handoff_id"], row["mahsulot_id"], row["status"],
                        row["unit_weight_kg"], row["pieces_in_label"], row["remaining_quantity"]) == (
                            hid,155,"loaded",unit,120,120), "Claim changed"
            c.execute("SELECT count(*) FROM distribution.vehicle_sale_allocations "
                      "WHERE label_claim_id IN (504,740)")
            assert c.fetchone()["count"] == 0, "Prior allocations need review"
            if not args.apply:
                print("Verified: two untouched 120-piece claims, 8 kg each; inventory stays 240 / 16 kg.")
                return
            c.execute("ALTER TABLE distribution.vehicle_label_claims ADD COLUMN IF NOT EXISTS "
                      "corrected_total_weight_kg NUMERIC(13,4)")
            for row in rows:
                c.execute("SELECT corrected_total_weight_kg FROM distribution.vehicle_label_claims WHERE id=%s",
                          (row["id"],))
                old = c.fetchone()["corrected_total_weight_kg"]
                if old == 8:
                    continue
                assert old is None, "Existing correction differs"
                c.execute("UPDATE distribution.vehicle_label_claims "
                          "SET corrected_total_weight_kg=8,updated_at=NOW() WHERE id=%s", (row["id"],))
                c.execute("INSERT INTO public.audit_logs "
                          "(table_name,action,record_id,changed_by,old_data,new_data) "
                          "VALUES (%s,%s,%s,%s,%s,%s)",
                          ("distribution.vehicle_label_claims","UPDATE",str(row["id"]),
                           "owner-approved-leska-sale-weight-correction",
                           Json({"corrected_total_weight_kg": None}),
                           Json({"corrected_total_weight_kg":"8.0000", "pieces":120,
                                 "reason":"Owner approved documented load-weight reconciliation",
                                 "source_movement_ids":[1493,1811]})))
            print("Applied audited claim totals. Inventory, original weights and labels unchanged.")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
