"""«Shlanka 1» / «Shlanka 2» bo'limlari va shlanka mahsulotlari — bitta tranzaksiyada (egasining GO si, 2026-12-08).

  python3 shlanka_setup.py --dsn DSN [--production] [--commit]

Mavjud mexanizmlar (Kurtka 1/2 bilan bir xil), sxema o'zgarmaydi:
  • ikkita liniya; bo'lim ombori trigger orqali o'zi ochiladi;
  • har liniyada bitta «shlanka» roli, pay_mode=product_rate_pooled: bo'limning kunlik
    Σ(kg × 2500) a'zolarga teng bo'linadi. Ishchilar keyin Maosh → Bo'limlar dan biriktiriladi
    («producer» roli BERILMAYDI — init_db uni 'individual' ga o'giradi);
  • mahsulotlarga line_id qo'yilmaydi — ikkala bo'lim ham chiqaradi, partiya kiritgan ishchining
    bo'limiga tushadi (_producer_line_id);
  • Shlanka Polipropilen CF: dona sotiladi (rangli 125 000, oq 120 000 so'm), maosh kg dan
    (rate_type='kg', 2500 so'm/kg) — bot partiyada dona soni + umumiy kg so'raydi;
    Ko'k/Qizil/Qora/Yashil — mavjud nofaol yozuvlar (qoldiqsiz, tarixsiz) yoqiladi; Sariq va Oq yangi.
    Mavjud «Shlanka Polipropilen CF Oq» (Top Mart, C-03, kg) TEGILMAYDI — shuning uchun yangi oq
    «Shlanka Polipropilen CF Oq (dona)» nomida;
  • Shlanka Polyester 7 rang: yangi, kg, 3.60 USD/kg, maosh 2500 so'm/kg;
  • retsept QO'YILMAYDI: xomashyo hali sanalmagan, retsept bo'lsa bo'lim bo'sh bo'lgani uchun partiya
    saqlanmay qoladi. Sanoqdan keyin alohida qo'shiladi.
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
from reset_common import audit, create_product, dumps, ensure_sku  # noqa: E402

BY = "owner-go-shlanka-20261208"
ROLE = "shlanka"
LINES = ["Shlanka 1", "Shlanka 2"]
MAX_WORKERS = 5
RATE_KG = 2500

# Mavjud nofaol CF yozuvlari — id → kutilgan nom
CF_REACTIVATE = {
    144: "Shlanka Polipropilen CF Ko‘k",
    171: "Shlanka Polipropilen CF Qizil",
    138: "Shlanka Polipropilen CF Qora",
    220: "Shlanka Polipropilen CF Yashil",
}
CF_NEW = {
    "Shlanka Polipropilen CF Sariq": 125000,
    "Shlanka Polipropilen CF Oq (dona)": 120000,
}
CF_COLOR_PRICE = 125000
POLY_COLORS = ["Oq", "Yashil", "Qizil", "Ko‘k", "Qora", "Jigar", "Kulrang"]
POLY_PRICE_USD = 3.60
UNTOUCHED_TOPMART_ID = 165  # «Shlanka Polipropilen CF Oq» — C-03 / DM-001 qoldig'i bor


def _set_cf(conn, pid: int, price: int, old: dict | None, ts, why: dict) -> None:
    x(conn, """UPDATE products SET active=TRUE, unit_type='dona', rate_type='kg', rate=%s,
                      payroll_method='ROLE_BASED_KG', line_id=NULL, currency_type='UZS',
                      default_sale_price=%s, weight=1, in_sales=TRUE, in_production=TRUE,
                      can_be_sold=TRUE, can_be_used_in_production=FALSE
                WHERE id=%s""", (RATE_KG, price, pid))
    audit(conn, "products", "UPDATE", pid, BY, old,
          {"active": True, "unit_type": "dona", "rate_type": "kg", "rate": RATE_KG,
           "payroll_method": "ROLE_BASED_KG", "line_id": None, "currency_type": "UZS",
           "default_sale_price": price, "in_sales": True, "in_production": True, "can_be_sold": True, **why}, ts)


def run(conn) -> dict:
    ts = dt.datetime.now(dt.timezone.utc)
    why = {"reason": "shlanka_departments", "by": BY}
    rep: dict = {"lines": {}, "cf": {}, "polyester": {}}

    if q(conn, "SELECT 1 FROM production_lines WHERE lower(name) = ANY(%s)", ([n.lower() for n in LINES],)):
        raise Halt(2, "Shlanka liniyalari allaqachon bor — qayta ishga tushirilmaydi")
    poly_names = [f"Shlanka Polyester {c}" for c in POLY_COLORS]
    for name in list(CF_NEW) + poly_names:
        if q(conn, "SELECT 1 FROM products WHERE lower(name)=lower(%s)", (name,)):
            raise Halt(2, f"Mahsulot allaqachon bor: {name}")

    cols = "id, name, active, unit_type, rate_type, rate, payroll_method, line_id, default_sale_price, in_sales, in_production"
    old_rows = {r["id"]: r for r in q(conn, f"SELECT {cols} FROM products WHERE id = ANY(%s)", (list(CF_REACTIVATE),))}
    for pid, name in CF_REACTIVATE.items():
        r = old_rows.get(pid)
        if not r or r["name"] != name:
            raise Halt(4, f"Mahsulot topilmadi yoki nomi o'zgargan: {pid} {name}")
        if r["active"]:
            raise Halt(2, f"{name} allaqachon faol — kutilmagan holat")
        busy = q(conn, """SELECT
              (SELECT count(*) FROM stock_by_location WHERE product_id=%s AND (quantity<>0 OR COALESCE(weight_kg,0)<>0)) s,
              (SELECT count(*) FROM batches WHERE product_id=%s OR product=%s) b,
              (SELECT count(*) FROM sale_items WHERE product_id=%s) si""", (pid, pid, name, pid))[0]
        if busy["s"] or busy["b"] or busy["si"]:
            raise Halt(2, f"{name}: qoldiq/tarix bor ({busy}) — birligini o'zgartirib bo'lmaydi")
    if q(conn, "SELECT 1 FROM product_recipes WHERE product_id = ANY(%s)", (list(CF_REACTIVATE),)):
        raise Halt(2, "Eski CF yozuvlarida retsept bor — kutilmagan holat")
    before_165 = q(conn, "SELECT * FROM products WHERE id=%s", (UNTOUCHED_TOPMART_ID,))

    for line in LINES:
        lid = q(conn, "INSERT INTO production_lines (name) VALUES (%s) RETURNING id", (line,))[0]["id"]
        audit(conn, "production_lines", "INSERT", lid, BY, None, {"name": line, **why}, ts)
        dep = q(conn, "SELECT id, name FROM warehouses WHERE kind='department' AND production_line_id=%s", (lid,))
        if not dep:
            raise Halt(2, f"{line}: bo'lim ombori trigger orqali yaratilmadi")
        x(conn, """INSERT INTO line_role_config (line_id, role_key, label, rate, max_workers, pay_mode)
                   VALUES (%s,%s,'Shlanka',0,%s,'product_rate_pooled')""", (lid, ROLE, MAX_WORKERS))
        audit(conn, "line_role_config", "INSERT", lid, BY, None,
              {"line": line, "role": ROLE, "pay_mode": "product_rate_pooled", "max_workers": MAX_WORKERS, **why}, ts)
        rep["lines"][line] = {"id": lid, "department": dep[0]["name"], "department_id": dep[0]["id"]}

    for pid, name in CF_REACTIVATE.items():
        old = {k: (str(v) if v is not None else None) for k, v in old_rows[pid].items()}
        _set_cf(conn, pid, CF_COLOR_PRICE, old, ts, why)
        sku = q(conn, "SELECT sku FROM products WHERE id=%s", (pid,))[0]["sku"]
        if not (sku or "").strip():
            sku = ensure_sku(conn, {"id": pid, "sku": sku}, BY, ts, why)
        rep["cf"][name] = {"id": pid, "price_uzs_dona": CF_COLOR_PRICE, "action": "qayta yoqildi", "sku": sku}
    for name, price in CF_NEW.items():
        row = create_product(conn, name, "dona", active=True, kind=None, by=BY, ts=ts, why=why)
        _set_cf(conn, row["id"], price, None, ts, why)
        rep["cf"][name] = {"id": row["id"], "price_uzs_dona": price, "action": "yangi", "sku": row["sku"]}

    for name in poly_names:
        row = create_product(conn, name, "kg", active=True, kind=None, by=BY, ts=ts, why=why)
        x(conn, """UPDATE products SET rate=%s, rate_type='kg', payroll_method='ROLE_BASED_KG', line_id=NULL,
                          currency_type='USD', default_sale_price=%s, in_sales=TRUE, in_production=TRUE,
                          can_be_sold=TRUE WHERE id=%s""", (RATE_KG, POLY_PRICE_USD, row["id"]))
        audit(conn, "products", "UPDATE", row["id"], BY, None,
              {"rate": RATE_KG, "rate_type": "kg", "payroll_method": "ROLE_BASED_KG", "currency_type": "USD",
               "default_sale_price": POLY_PRICE_USD, "in_sales": True, "in_production": True, **why}, ts)
        rep["polyester"][name] = {"id": row["id"], "price_usd_kg": POLY_PRICE_USD, "sku": row["sku"]}

    if q(conn, "SELECT * FROM products WHERE id=%s", (UNTOUCHED_TOPMART_ID,)) != before_165:
        raise Halt(5, "Top Mart CF Oq (#165) o'zgarib qoldi — bekor")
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
