"""Kurtka 1 / Kurtka 2 eshish bo'limlari — bitta tranzaksiyada sozlash (egasining GO si, 2026-12-03).

  python3 kurtka_setup.py --dsn DSN [--production] [--commit]

Nima qiladi (mavjud mexanizmlar, yangi kod yoki sxema yo'q):
  • ikkita liniya; bo'lim ombori trigger orqali o'zi ochiladi;
  • har liniyada bitta «eshish» roli, pay_mode=product_rate_pooled (summa a'zolarga teng bo'linadi);
  • ishchilar faqat «eshish» rolida. Mahsulot ikkala bo'limda ham chiqarilishi mumkin, shuning uchun
    mahsulotga line_id qo'yilmaydi: partiya kiritgan ishchining bo'limiga tushadi (_producer_line_id).
    «producer» roli BERILMAYDI — init_db bunday rolni 'individual' ga o'girib, maoshni buzadi;
  • tayyor mahsulotlar (kg, ROLE_BASED_KG, stavka mahsulotda): 3 x 1200 — 1500 so'm/kg, 2 x 1500 — 900;
  • retsept 1 kg mahsulot = 1 kg xomashyo — partiya bo'lim omboridan shuncha kg yechadi,
    yetmasa partiya saqlanmaydi (batch_consumption_plan);
  • yo'q xomashyo nomi («Polipropilen 1200 D Oq») yaratiladi; boshlang'ich qoldiq daily_count.py bilan.
Qayta ishga tushirilsa: liniya allaqachon bo'lsa to'xtaydi (exit 2).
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

BY = "owner-go-kurtka-20261203"
ROLE = "eshish"
LINES = {
    "Kurtka 1": ["Aziza", "Mohidil Murodjonovna"],
    "Kurtka 2": ["Munira", "Shohida"],
}
COLORS = ["Oq", "Qora", "Sariq", "Qizil", "Yashil", "Ko‘k"]
# tayyor mahsulot → (stavka so'm/kg, xomashyo nomi)
FINISHED = {f"PP {c} 3 x 1200": (1500, f"Polipropilen 1200 D {c}") for c in COLORS}
FINISHED["PP Oq 2 x 1500"] = (900, "Polipropilen 1500 D White")
NEW_RAW = ["Polipropilen 1200 D Oq"]


def run(conn) -> dict:
    ts = dt.datetime.now(dt.timezone.utc)
    why = {"reason": "kurtka_departments", "by": BY}
    rep: dict = {"lines": {}, "products": {}, "recipes": []}

    if q(conn, "SELECT 1 FROM production_lines WHERE name = ANY(%s)", (list(LINES),)):
        raise Halt(2, "Kurtka liniyalari allaqachon bor — qayta ishga tushirilmaydi")
    for name in list(FINISHED) + NEW_RAW:
        if q(conn, "SELECT 1 FROM products WHERE lower(name)=lower(%s)", (name,)):
            raise Halt(2, f"Mahsulot allaqachon bor: {name}")

    for line, workers in LINES.items():
        for w in workers:
            if not q(conn, "SELECT 1 FROM workers WHERE name=%s", (w,)):
                raise Halt(4, f"Ishchi topilmadi: {w}")
            busy = q(conn, """SELECT l.name, lw.role FROM production_line_workers lw
                                JOIN production_lines l ON l.id=lw.line_id
                               WHERE lw.worker_name=%s""", (w,))
            if busy:
                raise Halt(2, f"{w} allaqachon {busy[0]['name']} ({busy[0]['role']}) da")
        lid = q(conn, "INSERT INTO production_lines (name) VALUES (%s) RETURNING id", (line,))[0]["id"]
        audit(conn, "production_lines", "INSERT", lid, BY, None, {"name": line, **why}, ts)
        dep = q(conn, "SELECT id, name FROM warehouses WHERE kind='department' AND production_line_id=%s", (lid,))
        if not dep:
            raise Halt(2, f"{line}: bo'lim ombori trigger orqali yaratilmadi")
        x(conn, """INSERT INTO line_role_config (line_id, role_key, label, rate, max_workers, pay_mode)
                   VALUES (%s,%s,'Eshish',0,%s,'product_rate_pooled')""", (lid, ROLE, len(workers)))
        for w in workers:
            x(conn, "INSERT INTO production_line_workers (line_id, worker_name, role) VALUES (%s,%s,%s)",
              (lid, w, ROLE))
        audit(conn, "line_role_config", "INSERT", lid, BY, None,
              {"line": line, "role": ROLE, "pay_mode": "product_rate_pooled", "workers": workers, **why}, ts)
        rep["lines"][line] = {"id": lid, "department": dep[0]["name"], "workers": workers}

    raw_ids: dict[str, int] = {}
    for name in NEW_RAW:
        row = create_product(conn, name, "kg", active=True, kind="RAW_MATERIAL", by=BY, ts=ts, why=why)
        raw_ids[name] = row["id"]
        rep["products"][name] = {"id": row["id"], "sku": row["sku"], "type": "xomashyo"}

    for name, (rate, raw) in FINISHED.items():
        if raw not in raw_ids:
            r = q(conn, "SELECT id, lower(unit_type) u FROM products WHERE name=%s AND active", (raw,))
            if not r or r[0]["u"] != "kg":
                raise Halt(4, f"Xomashyo topilmadi yoki kg emas: {raw}")
            raw_ids[raw] = r[0]["id"]
        row = create_product(conn, name, "kg", active=True, kind=None, by=BY, ts=ts, why=why)
        x(conn, """UPDATE products SET rate=%s, rate_type='kg', payroll_method='ROLE_BASED_KG',
                          in_production=TRUE, line_id=NULL WHERE id=%s""", (rate, row["id"]))
        audit(conn, "products", "UPDATE", row["id"], BY, None,
              {"rate": rate, "rate_type": "kg", "payroll_method": "ROLE_BASED_KG", "in_production": True, **why}, ts)
        x(conn, """INSERT INTO product_recipes (product_id, component_product_id, qty_per_unit, unit, source)
                   VALUES (%s,%s,1,'kg','manual')""", (row["id"], raw_ids[raw]))
        audit(conn, "product_recipes", "INSERT", row["id"], BY, None,
              {"product": name, "component": raw, "qty_per_unit": 1, "unit": "kg", **why}, ts)
        rep["products"][name] = {"id": row["id"], "sku": row["sku"], "rate_kg": rate}
        rep["recipes"].append(f"1 kg {name} ← 1 kg {raw}")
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
