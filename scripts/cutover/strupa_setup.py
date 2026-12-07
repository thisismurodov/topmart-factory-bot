"""«Strupa» bo'limi — bitta tranzaksiyada sozlash (egasining GO si bilan, 2026-12-07).

  python3 strupa_setup.py --dsn DSN [--production] [--commit]                 # bo'lim + mahsulotlar
  python3 strupa_setup.py --dsn DSN --add-worker "Dildora 1" [--production] [--commit]

Mavjud mexanizmlar, yangi kod yoki sxema yo'q:
  • «Strupa» liniyasi; bo'lim ombori trigger orqali o'zi ochiladi;
  • bitta «producer» roli, pay_mode=individual, 3000 so'm/kg: har ishchi o'zi kiritgan kg × 3000;
  • 5 ta mavjud kg mahsulot shu liniyaga bog'lanadi (ROLE_BASED_KG, stavka 3000/kg, ishlab chiqarishda);
  • retsept qo'yilmaydi (2026-12-01 dan retseptlar to'xtatilgan).
Ishchilar botda ro'yxatdan o'tib tasdiqlangach --add-worker bilan qo'shiladi.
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
from reset_common import audit, dumps  # noqa: E402

BY = "owner-go-strupa-20261207"
LINE = "Strupa"
ROLE = "producer"
RATE = 3000
MAX_WORKERS = 2
PRODUCTS = {
    599: "Strupa 12 talik Sariq PA",
    602: "Passport Strupa / 16 talik",
    600: "Passport Strupa / 24 talik",
    601: "Yashil Strupa 16 talik",
    603: "Yashil Strupa 24 talik",
}


def setup(conn) -> dict:
    ts = dt.datetime.now(dt.timezone.utc)
    why = {"reason": "strupa_department", "by": BY}
    if q(conn, "SELECT 1 FROM production_lines WHERE lower(name)=lower(%s)", (LINE,)):
        raise Halt(2, f"{LINE} liniyasi allaqachon bor — qayta ishga tushirilmaydi")
    rows = q(conn, """SELECT id, name, lower(unit_type) u, active, line_id, rate, rate_type, payroll_method, in_production
                        FROM products WHERE id = ANY(%s)""", (list(PRODUCTS),))
    got = {r["id"]: r for r in rows}
    for pid, name in PRODUCTS.items():
        r = got.get(pid)
        if not r or r["name"] != name:
            raise Halt(4, f"Mahsulot topilmadi yoki nomi o'zgargan: {pid} {name}")
        if r["u"] != "kg" or not r["active"]:
            raise Halt(4, f"{name}: kg emas yoki faol emas")
        if r["line_id"] is not None:
            raise Halt(2, f"{name}: allaqachon boshqa liniyaga bog'langan ({r['line_id']})")
    if q(conn, "SELECT 1 FROM product_recipes WHERE product_id = ANY(%s)", (list(PRODUCTS),)):
        raise Halt(2, "Bu mahsulotlarda retsept bor — kutilmagan holat")

    lid = q(conn, "INSERT INTO production_lines (name) VALUES (%s) RETURNING id", (LINE,))[0]["id"]
    audit(conn, "production_lines", "INSERT", lid, BY, None, {"name": LINE, **why}, ts)
    dep = q(conn, "SELECT id, name FROM warehouses WHERE kind='department' AND production_line_id=%s", (lid,))
    if not dep:
        raise Halt(2, f"{LINE}: bo'lim ombori trigger orqali yaratilmadi")
    x(conn, """INSERT INTO line_role_config (line_id, role_key, label, rate, max_workers, pay_mode)
               VALUES (%s,%s,'Ishlab chiqaruvchi',%s,%s,'individual')""", (lid, ROLE, RATE, MAX_WORKERS))
    audit(conn, "line_role_config", "INSERT", lid, BY, None,
          {"line": LINE, "role": ROLE, "rate": RATE, "pay_mode": "individual", "max_workers": MAX_WORKERS, **why}, ts)

    rep: dict = {"line": {"id": lid, "name": LINE, "department": dep[0]["name"], "department_id": dep[0]["id"],
                          "role": ROLE, "pay_mode": "individual", "rate_kg": RATE}, "products": []}
    for pid, name in PRODUCTS.items():
        old = got[pid]
        x(conn, """UPDATE products SET line_id=%s, rate=%s, rate_type='kg', payroll_method='ROLE_BASED_KG',
                          in_production=TRUE WHERE id=%s""", (lid, RATE, pid))
        audit(conn, "products", "UPDATE", pid, BY,
              {k: old[k] for k in ("line_id", "rate", "rate_type", "payroll_method", "in_production")},
              {"line_id": lid, "rate": RATE, "rate_type": "kg", "payroll_method": "ROLE_BASED_KG",
               "in_production": True, **why}, ts)
        rep["products"].append(name)
    return rep


def add_worker(conn, worker: str) -> dict:
    ts = dt.datetime.now(dt.timezone.utc)
    line = q(conn, "SELECT id FROM production_lines WHERE name=%s", (LINE,))
    if not line:
        raise Halt(4, f"{LINE} liniyasi yo'q — avval sozlang")
    lid = line[0]["id"]
    if not q(conn, "SELECT 1 FROM workers WHERE name=%s", (worker,)):
        raise Halt(4, f"Ishchi topilmadi: {worker}")
    busy = q(conn, """SELECT l.name, lw.role FROM production_line_workers lw
                        JOIN production_lines l ON l.id=lw.line_id WHERE lw.worker_name=%s""", (worker,))
    if busy:
        raise Halt(2, f"{worker} allaqachon {busy[0]['name']} ({busy[0]['role']}) da")
    n = q(conn, "SELECT count(*) n FROM production_line_workers WHERE line_id=%s AND role=%s", (lid, ROLE))[0]["n"]
    if n >= MAX_WORKERS:
        raise Halt(2, f"{LINE}: {MAX_WORKERS} ta o'rin band")
    x(conn, "INSERT INTO production_line_workers (line_id, worker_name, role) VALUES (%s,%s,%s)", (lid, worker, ROLE))
    audit(conn, "production_line_workers", "INSERT", lid, BY, None,
          {"line": LINE, "worker": worker, "role": ROLE, "reason": "strupa_department", "by": BY}, ts)
    return {"line": LINE, "worker": worker, "role": ROLE}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dsn", required=True)
    ap.add_argument("--production", action="store_true")
    ap.add_argument("--commit", action="store_true")
    ap.add_argument("--add-worker")
    a = ap.parse_args()
    try:
        conn = connect(a.dsn, a.production)
        rep = add_worker(conn, a.add_worker) if a.add_worker else setup(conn)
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
