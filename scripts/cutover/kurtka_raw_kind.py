"""Kurtka xomashyolarini «xomashyo» deb belgilash (2026-12-03): Mini App «Chiqim → Ishlab chiqarish»
faqat product_kind=RAW_MATERIAL/SEMI_FINISHED bo'lsa bo'limga berishni taklif qiladi. C-24/C-26 sanoqlarida turi bo'sh qolgan.

  python3 kurtka_raw_kind.py --dsn DSN [--production] [--commit]
"""
from __future__ import annotations
import argparse, datetime as dt, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from migrate_catalog import Halt, connect, q, x  # noqa: E402
from reset_common import audit, dumps  # noqa: E402

BY = "owner-go-kurtka-20261203"
SEMI = [f"PP {c} 3 x 1200" for c in ["Oq", "Qora", "Sariq", "Qizil", "Yashil", "Ko‘k"]] + ["PP Oq 2 x 1500"]
NAMES = ["Polipropilen 1500 D White"] + [f"Polipropilen 1200 D {c}" for c in ["Qizil", "Sariq", "Qora", "Ko‘k", "Yashil", "Oq"]]

def run(conn, kind: str = "RAW_MATERIAL", names: list | None = None) -> list:
    ts = dt.datetime.now(dt.timezone.utc); out = []
    for n in names or NAMES:
        r = q(conn, "SELECT id, product_kind, can_be_used_in_production FROM products WHERE name=%s AND active FOR UPDATE", (n,))
        if len(r) != 1:
            raise Halt(4, f"{n}: {len(r)} ta faol qator")
        r = r[0]
        if r["product_kind"] == kind and r["can_be_used_in_production"]:
            out.append({"name": n, "status": "o'zgarmadi"}); continue
        x(conn, "UPDATE products SET product_kind=%s, can_be_used_in_production=TRUE WHERE id=%s", (kind, r["id"]))
        audit(conn, "products", "UPDATE", r["id"], BY,
              {"product_kind": r["product_kind"], "can_be_used_in_production": r["can_be_used_in_production"]},
              {"product_kind": kind, "can_be_used_in_production": True, "reason": "kurtka_raw_issue" if kind == "RAW_MATERIAL" else "kurtka_semi_finished"}, ts)
        out.append({"name": n, "id": r["id"], "old_kind": r["product_kind"]})
    return out

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--dsn", required=True)
    ap.add_argument("--production", action="store_true"); ap.add_argument("--commit", action="store_true")
    ap.add_argument("--semi", action="store_true", help="Kurtka tayyor mahsulotlarini SEMI_FINISHED qilish")
    a = ap.parse_args()
    try:
        conn = connect(a.dsn, a.production); rep = run(conn, "SEMI_FINISHED", SEMI) if a.semi else run(conn)
        (conn.commit if a.commit else conn.rollback)()
        print(dumps({"rows": rep, "status": "COMMITTED" if a.commit else "DRY RUN"}))
    except Halt as h:
        print(f"XATO: {h}", file=sys.stderr); sys.exit(h.code)

if __name__ == "__main__":
    main()
