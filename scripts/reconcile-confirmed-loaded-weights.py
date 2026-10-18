"""Audited DM-001 accounting correction; passports/events remain untouched.

Only exact four-decimal owner-confirmed ratios are eligible. Fractional ratios
are reported, never guessed. Dry-run by default; --apply commits.
"""
import importlib.util
import json
import os
import sys
from decimal import Decimal as D
from pathlib import Path

import psycopg2
from psycopg2.extras import RealDictCursor, Json

spec = importlib.util.spec_from_file_location(
    "confirmed", Path(__file__).with_name("correct-confirmed-product-weights.py"))
confirmed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(confirmed)
TAG = "owner-loaded-weight-reconciliation-20261018"


def snapshot(value):
    return Json(json.loads(json.dumps(value, default=str)))


def run(apply=False):
    conn = psycopg2.connect(os.environ["RAILWAY_DATABASE_URL"], connect_timeout=10)
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as q:
            q.execute("SET LOCAL lock_timeout='10s'")
            q.execute("SET LOCAL statement_timeout='30s'")
            q.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (TAG,))
            q.execute("""SELECT w.id FROM warehouses w JOIN distribution.vehicles v
                ON v.warehouse_id=w.id WHERE v.plate_number='DM-001' FOR UPDATE OF w""")
            warehouses = q.fetchall()
            assert len(warehouses) == 1, "Expected exactly one DM-001"
            warehouse_id = warehouses[0]["id"]
            q.execute("SELECT id FROM distribution.vehicles WHERE warehouse_id=%s",
                      (warehouse_id,))
            vehicles = q.fetchall()
            assert len(vehicles) == 1, "Expected exactly one vehicle"
            vehicle_id = vehicles[0]["id"]
            changed, deferred = [], []
            for name, pieces, kg in confirmed.RATIOS:
                exact = D(kg) / pieces
                unit = exact.quantize(D("0.0001"))
                q.execute("""SELECT id,quantity,weight_kg FROM inventory
                    WHERE warehouse_id=%s AND product=%s AND product_type='finished'
                    FOR UPDATE""", (warehouse_id, name))
                inventories = q.fetchall()
                if not inventories or inventories[0]["quantity"] == 0:
                    continue
                assert len(inventories) == 1, name
                inv = inventories[0]
                q.execute("""SELECT cl.* FROM distribution.vehicle_label_claims cl
                    JOIN products p ON p.sku=cl.sku
                    WHERE cl.vehicle_id=%s AND p.name=%s
                    AND cl.status IN ('loaded','return_reserved')
                    ORDER BY cl.id FOR UPDATE OF cl""", (vehicle_id, name))
                claims = q.fetchall()
                assert claims and all(r["status"] == "loaded" for r in claims), name
                assert sum(r["remaining_quantity"] for r in claims) == inv["quantity"], name
                expected = (inv["quantity"] * D(kg) / pieces).quantize(D("0.0001"))
                assert inv["weight_kg"] == expected, (name, "stock changed; inspect first")
                # Require evidence that the previous authorized stock correction
                # applied to this exact inventory; profile values alone are not evidence.
                q.execute("""SELECT id FROM audit_logs WHERE action=%s
                    AND table_name='inventory' AND record_id=%s LIMIT 1""",
                    (confirmed.TAG, str(inv["id"])))
                assert q.fetchone(), (name, "missing original correction audit")
                if unit * pieces != D(kg):
                    deferred.append(name)
                    continue
                count = 0
                for before in claims:
                    if before["unit_weight_kg"] == unit:
                        continue
                    q.execute("""UPDATE distribution.vehicle_label_claims
                        SET unit_weight_kg=%s,updated_at=NOW()
                        WHERE id=%s AND status='loaded'""", (unit, before["id"]))
                    assert q.rowcount == 1
                    after = dict(before, unit_weight_kg=unit)
                    q.execute("""INSERT INTO audit_logs
                        (table_name,action,record_id,changed_by,old_data,new_data)
                        VALUES('distribution.vehicle_label_claims',%s,%s,
                        'owner-confirmed',%s,%s)""",
                        (TAG, str(before["id"]), snapshot(before), snapshot(after)))
                    count += 1
                q.execute("""SELECT SUM(cl.remaining_quantity*cl.unit_weight_kg) AS kg
                    FROM distribution.vehicle_label_claims cl JOIN products p ON p.sku=cl.sku
                    WHERE cl.vehicle_id=%s AND p.name=%s AND cl.status='loaded'""",
                    (vehicle_id, name))
                assert q.fetchone()["kg"] == inv["weight_kg"], name
                if count:
                    changed.append({"name": name, "labels": count, "unit_kg": str(unit)})
            print(json.dumps({"apply": apply, "changed": changed, "deferred": deferred},
                             ensure_ascii=False))
        if apply:
            conn.commit()
        else:
            conn.rollback()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    run("--apply" in sys.argv)
