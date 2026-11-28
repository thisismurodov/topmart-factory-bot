"""production-ledger.test.ts uchun bot harness: bitta bot funksiyasini chaqiradi va JSON qaytaradi.

  python3 production_ledger_harness.py <funksiya> '<json kwargs>'
Ulanish: DATABASE_URL (test loopback bazasi). Natija stdout oxirgi qatorida JSON.
"""
import json
import os
import sys
import threading

sys.path.insert(0, os.environ["BOT_DIR"])

from bot import database as db  # noqa: E402
from bot import production_ledger as pl  # noqa: E402


def concurrent_issue(calls):
    out = [None] * len(calls)

    def run(i, kw):
        try:
            out[i] = {"ok": True, "result": pl.issue_to_production(**kw)}
        except pl.LedgerError as e:
            out[i] = {"ok": False, "code": e.code, "error": str(e)}
        except Exception as e:  # noqa: BLE001 — testda kutilmagan xato ko'rinsin
            out[i] = {"ok": False, "code": type(e).__name__, "error": str(e)}

    ts = [threading.Thread(target=run, args=(i, kw)) for i, kw in enumerate(calls)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    return out


def ledger_move_direct(**kw):
    """Parity testi uchun: Python ledger_move ni o'z tranzaksiyasida chaqiradi."""
    with db.get_conn() as (_c, cur):
        mid, replayed = pl.ledger_move(cur, **kw)
    return {"id": mid, "replayed": replayed}


FUNCS = {
    "ledger_move_direct": ledger_move_direct,
    "is_catalog_ready": pl.is_catalog_ready,
    "purpose_options": pl.purpose_options,
    "outputs_for_component": pl.outputs_for_component,
    "stock_check": pl.stock_check,
    "lines_with_workers": pl.lines_with_workers,
    "cancel_production_order": pl.cancel_production_order,
    "issue_to_production": pl.issue_to_production,
    "stock_for_warehouse": pl.stock_for_warehouse,
    "create_batch_session": db.create_batch_session,
    "record_movement": db.record_movement,
    "get_warehouses": db.get_warehouses,
    "add_raw_material": db.add_raw_material,
    "get_inventory_line": db.get_inventory_line,
    "get_stock_for_warehouse": db.get_stock_for_warehouse,
    "get_unit_for_item": db.get_unit_for_item,
    "concurrent_issue": concurrent_issue,
}


def main():
    name, kwargs = sys.argv[1], json.loads(sys.argv[2] if len(sys.argv) > 2 else "{}")
    try:
        res = FUNCS[name](**kwargs)
        print(json.dumps({"ok": True, "result": res}, default=str))
    except pl.LedgerError as e:
        print(json.dumps({"ok": False, "code": e.code, "error": str(e)}, default=str))
    except db.RawStockError as e:
        print(json.dumps({"ok": False, "code": "RAW_STOCK", "error": str(e)}, default=str))


if __name__ == "__main__":
    main()
