"""Kunlik real sanoq va bo'lim boshlang'ich qoldig'i (#291) — bitta joy, bitta tranzaksiya.

  python3 daily_count.py --dsn DSN --file sanoq.json [--commit] [--allow-similar] [--revision N]
  (prod: --production + CUTOVER_GO_REFERENCE; egasining GO tasdig'idan keyingina)

Fayl (JSON):
  {"location": "C-21",                       # yoki bo'lim: {"line": "Lenta 1"} / {"location": "Bo‘lim: Lenta 1"}
   "count_date": "2026-11-29", "source": "attached_assets/IMG_....jpeg",
   "rows": [{"name": "PP Arqon 1Q 12mm Oq", "bags": 131, "kg": "933.05"},          # kg mahsulot
            {"name": "Nuxta Toza Kichik", "pieces": 500, "bags": 5, "kg": "12.5"},  # dona mahsulot
            {"name": "Passport Tola ip", "bags": 13, "kg": "648.50", "type": "raw"}]}
  Bo'sh joy: "rows": [] va "empty": true.

Qoidalar:
  • faqat yagona katalog migratsiyasidan keyin (99_complete): bo'lim joylari va product_id shu bilan;
  • joyning eski qatorlari: OUT harakat + audit DELETE (reason=physical_count_adjustment), keyin
    sanoq qatorlari: inventory + IN harakat + audit INSERT. kg mahsulot: quantity = qop soni,
    weight_kg = kg; dona mahsulot: quantity = dona, weight_kg = kg (bo'lsa);
  • aynan bir xil nom → mavjud mahsulotning ID va SKU si (arxivda bo'lsa faollashtiriladi,
    SKU bo'sh bo'lsa yagona SKU beriladi); birligi boshqa bo'lsa — rad etiladi;
  • yangi nom → yangi ID + yagona SKU (SN-xxxxx). O'xshash, lekin bir xil bo'lmagan nom HECH QACHON
    avtomatik bog'lanmaydi: ro'yxat chiqariladi, --commit faqat --allow-similar bilan (egasi
    «bular boshqa mahsulot» deb tasdiqlagach);
  • C-03 va mashina ombori qabul qilinmaydi;
  • idempotent: havola physical-count:<joy>:<sana>[:rN]. Xuddi shu ma'lumot qayta yuborilsa —
    hech narsa yozilmaydi; boshqa ma'lumot bilan — rad (--revision N bilan qayta sanoq).
Exit: 0 bajarildi/no-op; 2 xavfsizlik yoki holat; 3 o'xshash nomlar (tasdiq kerak); 4 ma'lumot xatosi;
      5 havola boshqa ma'lumot bilan band.
"""
from __future__ import annotations

import argparse
import datetime as dt
import difflib
import hashlib
import json
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from cutover_tools import norm  # noqa: E402
from migrate_catalog import Halt, connect, journal, main_schema, q, x, col_exists  # noqa: E402
from reset_common import (COUNT_REASON, PROTECTED_LOCATION_TYPES, PROTECTED_WAREHOUSE_NAMES,  # noqa: E402
                          audit, create_product, dumps, ensure_sku)

BY = "owner-confirmed-physical-count"
TYPES = {"finished", "pre-finished", "raw"}


def dec(v, field: str, name: str) -> Decimal:
    if v is None or v == "":
        return Decimal(0)
    try:
        d = Decimal(str(v))
    except InvalidOperation:
        raise Halt(4, f"{name}: {field}={v!r} son emas")
    if d < 0 or not d.is_finite():
        raise Halt(4, f"{name}: {field} manfiy bo'lishi mumkin emas")
    return d


def parse(payload: dict) -> list[dict]:
    rows = payload.get("rows")
    if not isinstance(rows, list):
        raise Halt(4, "rows ro'yxati kerak")
    if not rows and payload.get("empty") is not True:
        raise Halt(4, "rows bo'sh: joy haqiqatan bo'sh bo'lsa \"empty\": true yozing")
    out, seen = [], set()
    for r in rows:
        name = (r.get("name") or "").strip()
        if not name:
            raise Halt(4, f"nomsiz qator: {r}")
        if name in seen:
            raise Halt(4, f"{name}: sanoqda ikki marta (bitta joyda bitta qator)")
        seen.add(name)
        kg, bags, pieces = dec(r.get("kg"), "kg", name), dec(r.get("bags"), "bags", name), dec(r.get("pieces"), "pieces", name)
        if bags != bags.to_integral_value() or pieces != pieces.to_integral_value():
            raise Halt(4, f"{name}: qop va dona butun son bo'lishi kerak")
        ptype = r.get("type", "finished")
        if ptype not in TYPES:
            raise Halt(4, f"{name}: type {ptype!r} — {sorted(TYPES)} dan biri")
        unit = "dona" if pieces > 0 else "kg"
        if unit == "kg" and kg <= 0:
            raise Halt(4, f"{name}: kg yoki dona soni kerak")
        out.append({"name": name, "unit": unit, "kg": kg, "bags": int(bags), "pieces": int(pieces),
                    "type": ptype, "quantity": pieces if unit == "dona" else bags})
    return out


def payload_hash(loc: str, date: str, rows: list[dict]) -> str:
    body = json.dumps([loc, date, sorted([r["name"], str(r["kg"]), r["bags"], r["pieces"], r["type"]] for r in rows)],
                      ensure_ascii=False)
    return hashlib.sha256(body.encode()).hexdigest()


def resolve_location(conn, payload: dict) -> dict:
    if payload.get("line") is not None:
        ln = str(payload["line"])
        w = q(conn, """SELECT w.id, w.name, w.location_type, w.kind FROM warehouses w
                         JOIN production_lines l ON l.id = w.production_line_id
                        WHERE w.kind='department' AND (l.name=%s OR l.id::text=%s)""", (ln, ln))
        if len(w) != 1:
            raise Halt(4, f"liniya {ln!r} uchun bo'lim joyi topilmadi")
        return w[0]
    loc = (payload.get("location") or "").strip()
    w = q(conn, "SELECT id, name, location_type, kind FROM warehouses WHERE name=%s", (loc,))
    if not w:
        raise Halt(4, f"joy {loc!r} topilmadi")
    return w[0]


def similar(name: str, catalog: list[dict]) -> list[str]:
    n = norm(name)
    by: dict[str, list[dict]] = {}
    for p in catalog:
        by.setdefault(norm(p["name"]), []).append(p)
    hits = by.get(n, []) + [p for c in difflib.get_close_matches(n, [k for k in by if k != n], n=3, cutoff=0.85)
                            for p in by[c]]
    return [f'#{p["id"]} {p["name"]} ({p["unit_type"]}{", arxiv" if not p["active"] else ""})'
            for p in hits if p["name"] != name]


def run(conn, a, payload: dict) -> tuple[int, dict]:
    if "99_complete" not in journal(conn):
        raise Halt(2, "Kunlik sanoq yagona katalog migratsiyasidan keyin ishlaydi (99_complete yo'q)")
    rows = parse(payload)
    wh = resolve_location(conn, payload)
    if wh["name"] in PROTECTED_WAREHOUSE_NAMES or wh["location_type"] in PROTECTED_LOCATION_TYPES:
        raise Halt(2, f"{wh['name']} himoyalangan joy (C-03 / mashina ombori) — sanoq skripti tegmaydi")
    date = str(payload.get("count_date") or "").strip()
    try:
        dt.date.fromisoformat(date)
    except ValueError:
        raise Halt(4, f"count_date YYYY-MM-DD bo'lishi kerak: {date!r}")
    ref = f"physical-count:{wh['name']}:{date}" + (f":r{a.revision}" if a.revision else "")
    h = payload_hash(wh["name"], date, rows)

    # Joy bo'yicha ketma-ketlik: ledger yozuvchilari bilan bir xil qulf (FOR NO KEY UPDATE).
    x(conn, "SELECT 1 FROM warehouses WHERE id=%s FOR NO KEY UPDATE", (wh["id"],))
    prev = q(conn, """SELECT new_data ->> 'payload_hash' h FROM audit_logs
                       WHERE table_name='physical_count' AND action='APPLY' AND record_id=%s""", (ref,))
    if prev:
        if prev[0]["h"] == h:
            return 0, {"reference": ref, "status": "ALREADY_APPLIED", "location": wh["name"]}
        raise Halt(5, f"{ref} boshqa ma'lumot bilan allaqachon kiritilgan. Qayta sanoq: --revision N")

    catalog = q(conn, "SELECT id, name, sku, lower(unit_type) unit_type, active FROM products ORDER BY id")
    by_name = {p["name"]: p for p in catalog}
    aliases = {r["name"]: r for r in q(conn, """SELECT a.name, p.id, p.name pname FROM catalog_name_alias a
                                                  JOIN products p ON p.id = a.product_id""")}
    problems, sim = [], {}
    for r in rows:
        p = by_name.get(r["name"])
        if p:
            if p["unit_type"] != r["unit"]:
                problems.append(f"{r['name']}: katalogdagi #{p['id']} birligi {p['unit_type']}, sanoqda {r['unit']} "
                                "(kg → qop+kg, dona → pieces). Birlik konvertatsiya qilinmaydi.")
        elif r["name"] in aliases:
            al = aliases[r["name"]]
            problems.append(f"{r['name']}: bu eski nom (alias) → #{al['id']} {al['pname']}; sanoqda kanonik nomni yozing")
        else:
            s = similar(r["name"], catalog)
            if s:
                sim[r["name"]] = s
    if problems:
        raise Halt(4, "Sanoq rad etildi:\n  " + "\n  ".join(problems))
    if sim and a.commit and not a.allow_similar:
        raise Halt(3, "O'xshash nomlar bor — avtomatik bog'lanmaydi. Egasi tekshirsin: bir xil mahsulot bo'lsa "
                      "katalogdagi aniq nomni yozing; boshqa mahsulot bo'lsa --allow-similar bilan qayta yuboring.\n  "
                      + "\n  ".join(f"{k} ≈ {'; '.join(v)}" for k, v in sim.items()))

    ts = q(conn, "SELECT now() ts")[0]["ts"]
    has_idem = col_exists(conn, main_schema(conn), "stock_movements", "idempotency_key")
    why = {"count_reference": ref}

    def movement(name, pid, qty, kg, mtype, ptype, key, note):
        # product_id doim aniq beriladi: trigger nom bo'yicha topsa, bir xil nomli boshqa birlikdagi
        # identifikator (masalan xomashyo qatori o'rniga dona mahsulot) tushib qolishi mumkin.
        if pid is None:
            raise Halt(4, f"{name}: qatorda product_id yo'q — migratsiya backfill qilinmagan")
        cols = ["product", "product_id", "quantity", "movement_type",
                "from_warehouse_id" if mtype == "OUT" else "to_warehouse_id",
                "note", "created_by", "created_at", "product_type", "weight_kg", "reference", "reason"]
        vals = [name, pid, qty, mtype, wh["id"], note, BY, ts, ptype, kg, ref, COUNT_REASON]
        if has_idem:
            cols.append("idempotency_key")
            vals.append(f"{ref}:{key}")
        x(conn, f"INSERT INTO stock_movements ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(vals))})", vals)

    old = q(conn, """SELECT id, product, product_id, quantity, weight_kg, product_type FROM inventory
                      WHERE warehouse_id=%s ORDER BY product FOR UPDATE""", (wh["id"],))
    for r in old:
        if r["quantity"] or r["weight_kg"]:
            movement(r["product"], r["product_id"], r["quantity"], r["weight_kg"], "OUT", r["product_type"], f"out:{r['id']}",
                     f"{wh['name']}: real sanoq — eski qator o'chirildi (savdo yoki chiqim emas)")
        audit(conn, "inventory", "DELETE", r["id"], BY, {**r, "warehouse_id": wh["id"]},
              {**why, "reason": "real sanoq — joy qayta yozildi"}, ts)
        x(conn, "DELETE FROM inventory WHERE id=%s", (r["id"],))

    reused, reactivated, created, sku_assigned = [], [], [], []
    for r in rows:
        p = by_name.get(r["name"])
        if p:
            if not p["active"]:
                x(conn, "UPDATE products SET active=TRUE WHERE id=%s", (p["id"],))
                audit(conn, "products", "UPDATE", p["id"], BY, {"active": False}, {"active": True, **why}, ts)
                reactivated.append(r["name"])
            had = p["sku"]
            ensure_sku(conn, p, BY, ts, why)
            if not had:
                sku_assigned.append({"name": p["name"], "sku": p["sku"]})
            reused.append({"name": p["name"], "id": p["id"], "sku": p["sku"]})
        else:
            p = create_product(conn, r["name"], r["unit"], active=True, kind=None, by=BY, ts=ts,
                               why={**why, "similar_confirmed_distinct": sim.get(r["name"], [])})
            by_name[r["name"]] = p
            created.append({"name": p["name"], "id": p["id"], "sku": p["sku"], "unit": r["unit"],
                            "similar": sim.get(r["name"], [])})
        iid = q(conn, """INSERT INTO inventory (warehouse_id, product, product_id, quantity, weight_kg, product_type)
                          VALUES (%s,%s,%s,%s,%s,%s) RETURNING id""",
                (wh["id"], r["name"], p["id"], r["quantity"], r["kg"], r["type"]))[0]["id"]
        movement(r["name"], p["id"], r["quantity"], r["kg"], "IN", r["type"], f"in:{p['id']}",
                 f"{wh['name']}: real sanoq — " + (f"{r['pieces']} dona, " if r["unit"] == "dona" else f"{r['bags']} qop/o‘ram, ")
                 + f"{r['kg']} kg (savdo yoki xarid emas)")
        audit(conn, "inventory", "INSERT", iid, BY, None,
              {"product": r["name"], "product_id": p["id"], "sku": p["sku"], "warehouse_id": wh["id"],
               "quantity": r["quantity"], "bags": r["bags"], "pieces": r["pieces"], "weight_kg": r["kg"],
               "product_type": r["type"], "count_date": date, "count_source": payload.get("source"), **why}, ts)

    chk = q(conn, """SELECT count(*) n, COALESCE(SUM(quantity),0) qty, COALESCE(SUM(weight_kg),0) kg
                       FROM inventory WHERE warehouse_id=%s""", (wh["id"],))[0]
    want = (len(rows), sum((r["quantity"] for r in rows), Decimal(0)), sum((r["kg"] for r in rows), Decimal(0)))
    if (chk["n"], chk["qty"], chk["kg"]) != want:
        raise Halt(4, f"Tekshiruv o'tmadi: {chk} != {want}")
    summary = {"reference": ref, "payload_hash": h, "location": wh["name"], "warehouse_id": wh["id"],
               "department": wh["kind"] == "department", "count_date": date, "source": payload.get("source"),
               "old_rows_removed": len(old), "rows": len(rows), "bags": sum(r["bags"] for r in rows),
               "pieces": sum(r["pieces"] for r in rows), "kg": want[2],
               "reused": reused, "reactivated": reactivated, "created": created, "sku_assigned": sku_assigned,
               "similar_names": sim}
    audit(conn, "physical_count", "APPLY", ref, BY, None, summary, ts)
    return 0, {**summary, "status": "APPLIED"}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dsn", required=True)
    ap.add_argument("--production", action="store_true")
    ap.add_argument("--file", required=True)
    ap.add_argument("--commit", action="store_true", help="aks holda quruq ishga tushirish (ROLLBACK)")
    ap.add_argument("--allow-similar", action="store_true", help="egasi o'xshash nomlar boshqa mahsulot deb tasdiqladi")
    ap.add_argument("--revision", type=int, default=0, help="o'sha kuni qayta sanoq")
    a = ap.parse_args()
    try:
        payload = json.loads(Path(a.file).read_text())
        conn = connect(a.dsn, a.production)
        code, rep = run(conn, a, payload)
        if a.commit and rep["status"] == "APPLIED":
            conn.commit()
            rep["status"] = "COMMITTED"
        else:
            conn.rollback()
            if rep["status"] == "APPLIED":
                rep["status"] = "DRY RUN — ROLLBACK"
        print(dumps(rep))
        sys.exit(code)
    except Halt as h:
        print(f"XATO: {h}", file=sys.stderr)
        sys.exit(h.code)


if __name__ == "__main__":
    main()
