"""C-25 — Kurtka 1/2 tayyor (yarim tayyor) mahsulot ombori: nomlar + sotuv ruxsati (egasi GO, 2026-12-07).

  python3 c25_kurtka_store.py --dsn DSN [--production] [--commit]

Bitta tranzaksiya:
  • mavjud 7 ta Kurtka mahsuloti egasining nomlariga o'zgartiriladi (ID/SKU/retsept/stavka o'sha):
      «PP <Rang> 3 x 1200» → «Polipropilen ip 3 x 1200 / <Rang>», «PP Oq 2 x 1500» → «Polipropilen ip 2 x 1500 / Oq»;
  • 2 x 1500 ning qolgan 5 rangi yangi ochiladi (952 profili: kg, 900 so'm/kg, ROLE_BASED_KG,
    SEMI_FINISHED). Retsept qo'yilmaydi — rangli 1500 D xomashyo hozir katalogda faol emas;
  • 12 tasining hammasi: sotish mumkin (can_be_sold) + ishlab chiqarishda ishlatish mumkin.
Qoldiq (C-25 sanog'i) alohida: daily_count.py bilan.
Qayta ishga tushirilsa: eski nom topilmasa (allaqachon o'zgargan) to'xtaydi (exit 2).
"""
from __future__ import annotations

import argparse
import datetime as dt
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from migrate_catalog import Halt, connect, q, x  # noqa: E402
from reset_common import audit, create_product, dumps  # noqa: E402

BY = "owner-go-c25-kurtka-store-20261207"
COLORS = ["Oq", "Qora", "Sariq", "Qizil", "Yashil", "Ko‘k"]
RENAME = {f"PP {c} 3 x 1200": f"Polipropilen ip 3 x 1200 / {c}" for c in COLORS}
RENAME["PP Oq 2 x 1500"] = "Polipropilen ip 2 x 1500 / Oq"
NEW = [f"Polipropilen ip 2 x 1500 / {c}" for c in COLORS if c != "Oq"]
TEMPLATE_ID = 952


def run(conn) -> dict:
    ts = dt.datetime.now(dt.timezone.utc)
    why = {"reason": "c25_kurtka_store", "by": BY}
    rows = {r["name"]: r for r in q(conn, "SELECT id, name, lower(unit_type) u FROM products WHERE name = ANY(%s)",
                                    (list(RENAME) + list(RENAME.values()) + NEW,))}
    for old, new in RENAME.items():
        if old not in rows:
            raise Halt(2, f"{old} topilmadi (allaqachon o'zgarganmi?)")
        if new in rows:
            raise Halt(2, f"{new} nomi band")
        if rows[old]["u"] != "kg":
            raise Halt(4, f"{old}: kg emas")
    for n in NEW:
        if n in rows:
            raise Halt(2, f"{n} allaqachon bor")
    # Bu mahsulotlarda nom bo'yicha bog'langan yozuvlar bo'lmasligi kerak (nom — PK).
    ids = [rows[o]["id"] for o in RENAME]
    for tbl, col in (("inventory", "product_id"), ("stock_movements", "product_id"), ("batches", "product_id"),
                     ("production_labels", "product_id"), ("packer_product_assignments", "product_id"),
                     ("product_materials", "product_id")):
        if q(conn, f"SELECT 1 FROM {tbl} WHERE {col} = ANY(%s) LIMIT 1", (ids,)):
            raise Halt(2, f"{tbl} da bog'langan yozuv bor — nom o'zgartirish xavfli")

    rep: dict = {"renamed": [], "created": [], "sellable": []}
    for old, new in RENAME.items():
        pid = rows[old]["id"]
        x(conn, "UPDATE products SET name=%s WHERE id=%s", (new, pid))
        audit(conn, "products", "UPDATE", pid, BY, {"name": old}, {"name": new, **why}, ts)
        rep["renamed"].append({"id": pid, "old": old, "new": new})

    tpl = q(conn, """SELECT rate, rate_type, payroll_method, product_kind, in_production,
                            can_be_used_in_production FROM products WHERE id=%s""", (TEMPLATE_ID,))[0]
    for n in NEW:
        p = create_product(conn, n, "kg", active=True, kind=tpl["product_kind"], by=BY, ts=ts, why=why)
        x(conn, """UPDATE products SET rate=%s, rate_type=%s, payroll_method=%s, in_production=%s,
                          can_be_used_in_production=%s WHERE id=%s""",
          (tpl["rate"], tpl["rate_type"], tpl["payroll_method"], tpl["in_production"],
           tpl["can_be_used_in_production"], p["id"]))
        audit(conn, "products", "UPDATE", p["id"], BY, None,
              {"profile_from": TEMPLATE_ID, "rate": tpl["rate"], **why}, ts)
        rep["created"].append({"id": p["id"], "name": n, "sku": p["sku"]})

    all_ids = ids + [c["id"] for c in rep["created"]]
    for r in q(conn, "SELECT id, name, can_be_sold, can_be_used_in_production FROM products WHERE id = ANY(%s) ORDER BY id",
               (all_ids,)):
        x(conn, "UPDATE products SET can_be_sold=TRUE, can_be_used_in_production=TRUE WHERE id=%s", (r["id"],))
        audit(conn, "products", "UPDATE", r["id"], BY,
              {"can_be_sold": r["can_be_sold"], "can_be_used_in_production": r["can_be_used_in_production"]},
              {"can_be_sold": True, "can_be_used_in_production": True, **why}, ts)
        rep["sellable"].append(r["name"])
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
        print(dumps(rep))
    except Halt as h:
        print(f"XATO: {h}", file=sys.stderr)
        sys.exit(h.code)


if __name__ == "__main__":
    main()
