"""Cutover repetitsiyasi vositalari: fingerprint, reconciliation, qabul shartlari.

Faqat O'QIYDI. Prod bazaga hech qachon ulanmaydi: DSN 127.0.0.1 lokal klon
bo'lishi shart (himoya — `_assert_local`).

  python3 cutover_tools.py fingerprint --dsn DSN --out f.json
  python3 cutover_tools.py reconcile   --dsn DSN --pre pre.json --out-json r.json --out-md r.md
  python3 cutover_tools.py acceptance  --dsn DSN --pre pre.json --out a.json
"""
from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import re
import sys
import unicodedata
from decimal import Decimal
from urllib.parse import urlparse

import psycopg2
import psycopg2.extras

SCHEMAS = ("public", "distribution")
# Ledger jadvallaridagi mahsulot nomi ustunlari — product_id ga o'tkaziladigan joylar.
NAME_COLUMNS = [
    ("public", "inventory", "product"),
    ("public", "stock_movements", "product"),
    ("public", "batches", "product"),
    ("public", "sales", "product"),
    ("public", "sale_items", "product_name"),
    ("public", "wip_movements", "product"),
    ("public", "wip_movements", "raw_material"),
    ("public", "product_materials", "product_name"),
    ("public", "production_labels", "product_name"),
    ("public", "packer_product_assignments", "product_name"),
    ("distribution", "vehicle_handoff_items", "product_name"),
    ("distribution", "vehicle_sale_allocations", "product_name"),
    ("distribution", "vehicle_stock_targets", "product_name"),
    ("distribution", "vehicle_return_items", "product_name"),
    ("distribution", "vehicle_replenishment_requests", "product_name"),
    ("distribution", "vehicle_reconciliation_items", "product_name"),
]
# Qabul sharti 1 uchun MAJBURIY product_id ustunlari: (sxema, jadval, nom ustuni, product_id ustuni).
# migrate_catalog.LEDGER_COLUMNS bilan bir xil bo'lishi shart (test tekshiradi).
REQUIRED_PRODUCT_ID = [
    ("public", "inventory", "product", "product_id"),
    ("public", "stock_movements", "product", "product_id"),
    ("public", "batches", "product", "product_id"),
    ("public", "sales", "product", "product_id"),
    ("public", "sale_items", "product_name", "product_id"),
    ("public", "wip_movements", "product", "product_id"),
    ("public", "wip_movements", "raw_material", "raw_material_product_id"),
    ("public", "product_materials", "product_name", "product_id"),
    ("public", "production_labels", "product_name", "product_id"),
    ("public", "packer_product_assignments", "product_name", "product_id"),
    ("distribution", "vehicle_handoff_items", "product_name", "product_id"),
    ("distribution", "vehicle_sale_allocations", "product_name", "product_id"),
    ("distribution", "vehicle_stock_targets", "product_name", "product_id"),
    ("distribution", "vehicle_return_items", "product_name", "product_id"),
    ("distribution", "vehicle_replenishment_requests", "product_name", "product_id"),
    ("distribution", "vehicle_reconciliation_items", "product_name", "product_id"),
]
# Tarixiy hisobotlar: migratsiyadan oldin va keyin bir xil natija berishi shart.
HISTORY_QUERIES = {
    "sales_by_month_currency": """
        SELECT to_char(created_at, 'YYYY-MM') m, COALESCE(currency,'UZS') c, count(*) n, SUM(total_amount) s
          FROM public.sales GROUP BY 1,2 ORDER BY 1,2""",
    "batches_by_month": """
        SELECT to_char(created_at, 'YYYY-MM') m, count(*) n, SUM(quantity) q, SUM(weight_kg) kg
          FROM public.batches GROUP BY 1 ORDER BY 1""",
    "movements_by_type_month": """
        SELECT to_char(created_at, 'YYYY-MM') m, movement_type, count(*) n, SUM(quantity) q, SUM(weight_kg) kg
          FROM public.stock_movements GROUP BY 1,2 ORDER BY 1,2""",
    "salary_entries_by_month": """
        SELECT to_char(created_at, 'YYYY-MM') m, count(*) n, SUM(amount) s
          FROM public.salary_entries GROUP BY 1 ORDER BY 1""",
    "inventory_by_location": """
        SELECT w.name, count(*) n, SUM(i.quantity) q, SUM(i.weight_kg) kg
          FROM public.inventory i JOIN public.warehouses w ON w.id = i.warehouse_id
         GROUP BY 1 ORDER BY 1""",
}
OLD_WRITE_TABLES = ("raw_materials", "product_materials", "wip_movements")
# Rejim bayrog'i va kirish sessiyalari cutover paytida o'zgarishi kutiladi.
FINGERPRINT_EXCLUDE = ("system_mode", "admin_sessions")


def _assert_local(dsn: str) -> None:
    host = urlparse(dsn).hostname
    if host not in ("127.0.0.1", "localhost"):
        sys.exit(f"XAVFSIZLIK: faqat lokal klon ruxsat etiladi (host={host!r})")


def _conn(dsn: str):
    _assert_local(dsn)
    conn = psycopg2.connect(dsn)
    conn.set_session(readonly=True, autocommit=True)
    return conn


def _q(conn, sql, args=None):
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute(sql, args)
        return [dict(r) for r in cur.fetchall()]


def _jsonable(o):
    if isinstance(o, Decimal):
        return str(o)
    return str(o)


def norm(name: str | None) -> str:
    s = unicodedata.normalize("NFKC", name or "").lower()
    s = re.sub(r"[‘’ʻʼ`´']", "'", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _column_exists(conn, schema, table, column) -> bool:
    return bool(_q(conn, """SELECT 1 FROM information_schema.columns
                             WHERE table_schema=%s AND table_name=%s AND column_name=%s""",
                   (schema, table, column)))


def _table_exists(conn, schema, table) -> bool:
    return bool(_q(conn, "SELECT to_regclass(%s) IS NOT NULL ok", (f"{schema}.{table}",))[0]["ok"])


# ── fingerprint ────────────────────────────────────────────────────────────
def fingerprint(conn) -> dict:
    tables = _q(conn, """SELECT n.nspname s, c.relname t FROM pg_class c
                           JOIN pg_namespace n ON n.oid=c.relnamespace
                          WHERE c.relkind IN ('r','p') AND n.nspname = ANY(%s)
                            AND NOT (n.nspname='public' AND c.relname = ANY(%s)) ORDER BY 1,2""",
                (list(SCHEMAS), list(FINGERPRINT_EXCLUDE)))
    out = {}
    for r in tables:
        ident = f'"{r["s"]}"."{r["t"]}"'
        row = _q(conn, f"""SELECT count(*) n,
                                  md5(COALESCE(string_agg(x::text, E'\\n' ORDER BY x::text), '')) h
                             FROM {ident} x""")[0]
        out[f'{r["s"]}.{r["t"]}'] = {"rows": row["n"], "md5": row["h"]}
    history = {}
    for key, sql in HISTORY_QUERIES.items():
        rows = _q(conn, sql)
        history[key] = hashlib.md5(json.dumps(rows, default=_jsonable, sort_keys=True).encode()).hexdigest()
    return {"tables": out, "history": history,
            "inventory": _q(conn, """SELECT w.name warehouse, i.product, i.quantity, i.weight_kg
                                       FROM public.inventory i JOIN public.warehouses w ON w.id=i.warehouse_id
                                      ORDER BY 1,2""")}


def diff_fingerprints(a: dict, b: dict) -> dict:
    changed = sorted(k for k in set(a["tables"]) | set(b["tables"])
                     if a["tables"].get(k) != b["tables"].get(k))
    hist = sorted(k for k in a["history"] if a["history"][k] != b["history"].get(k))
    return {"tables_changed": changed, "history_changed": hist}


# ── reconciliation ─────────────────────────────────────────────────────────
def reconcile(conn, pre: dict) -> dict:
    products = _q(conn, "SELECT id, name, unit_type, active, in_sales, in_production FROM public.products")
    raws = _q(conn, "SELECT id, name, unit, unit_type, current_stock, active, item_id FROM public.raw_materials ORDER BY name")
    pnorm: dict[str, list[dict]] = {}
    for p in products:
        pnorm.setdefault(norm(p["name"]), []).append(p)
    pnames = {p["name"] for p in products}

    # 1) Joy × mahsulot: eski (migratsiyadan oldin) va yangi (hozir) qoldiq.
    post_inv = _q(conn, """SELECT w.name warehouse, COALESCE(w.location_type,'') kind, i.product,
                                  i.quantity, i.weight_kg
                             FROM public.inventory i JOIN public.warehouses w ON w.id=i.warehouse_id
                            ORDER BY 1,3""")
    pre_map = {(r["warehouse"], r["product"]): r for r in pre.get("inventory", [])}
    rows, mismatches = [], 0
    for r in post_inv:
        old = pre_map.pop((r["warehouse"], r["product"]), None)
        same = old is not None and str(old["quantity"]) == str(r["quantity"]) and str(old["weight_kg"]) == str(r["weight_kg"])
        mismatches += 0 if same else 1
        rows.append({**r, "old_quantity": old and old["quantity"], "old_weight_kg": old and old["weight_kg"],
                     "match": same, "in_catalog": r["product"] in pnames})
    for (wh, prod), old in pre_map.items():  # migratsiyada yo'qolgan qatorlar
        mismatches += 1
        rows.append({"warehouse": wh, "kind": "", "product": prod, "quantity": None, "weight_kg": None,
                     "old_quantity": old["quantity"], "old_weight_kg": old["weight_kg"], "match": False,
                     "in_catalog": prod in pnames})

    # 2) Konteyner qoldig'i va raw_materials.current_stock farqi.
    inv_by_norm: dict[str, Decimal] = {}
    inv_by_exact: dict[str, Decimal] = {}
    for r in post_inv:
        kg = Decimal(str(r["weight_kg"] or 0))
        inv_by_exact[r["product"]] = inv_by_exact.get(r["product"], Decimal(0)) + kg
        inv_by_norm[norm(r["product"])] = inv_by_norm.get(norm(r["product"]), Decimal(0)) + kg
    raw_vs_container = []
    for r in raws:
        cs = Decimal(str(r["current_stock"] or 0))
        exact = inv_by_exact.get(r["name"], Decimal(0))
        normalized = inv_by_norm.get(norm(r["name"]), Decimal(0))
        raw_vs_container.append({"raw_material": r["name"], "unit": r["unit"], "current_stock": cs,
                                 "container_kg_exact": exact, "container_kg_normalized": normalized,
                                 "difference": cs - normalized})

    # 3) raw_materials → products moslik toifasi (qo'lda tekshirish ro'yxati).
    review, mapping = [], []
    all_pn = list(pnorm.keys())
    for r in raws:
        n = norm(r["name"])
        exact = [p for p in products if p["name"] == r["name"]]
        if exact:
            p = exact[0]
            unit_ok = (p["unit_type"] or "").lower() == (r["unit_type"] or r["unit"] or "").lower()
            cat = "EXACT" if unit_ok and len(exact) == 1 else "REVIEW_UNIT_OR_DUP"
            mapping.append({"raw_material": r["name"], "category": cat, "product_id": p["id"],
                            "product_unit": p["unit_type"], "raw_unit": r["unit_type"] or r["unit"]})
            if cat != "EXACT":
                review.append({"raw_material": r["name"], "reason": "birlik mos emas yoki dublikat",
                               "candidates": [f'#{x["id"]} {x["name"]} ({x["unit_type"]})' for x in exact]})
            continue
        if n in pnorm:
            cands = pnorm[n]
            mapping.append({"raw_material": r["name"], "category": "REVIEW_NORMALIZED", "product_id": None})
            review.append({"raw_material": r["name"], "reason": "faqat yozilishi farq qiladi (apostrof/bo'shliq/registr)",
                           "candidates": [f'#{x["id"]} {x["name"]} ({x["unit_type"]})' for x in cands]})
            continue
        close = difflib.get_close_matches(n, all_pn, n=3, cutoff=0.8)
        if close:
            mapping.append({"raw_material": r["name"], "category": "REVIEW_SIMILAR", "product_id": None})
            review.append({"raw_material": r["name"], "reason": "o'xshash nom — material/standart boshqa bo'lishi mumkin",
                           "candidates": [f'#{x["id"]} {x["name"]} ({x["unit_type"]})' for c in close for x in pnorm[c]]})
        else:
            mapping.append({"raw_material": r["name"], "category": "NEW_PRODUCT", "product_id": None})

    # 4) Katalog ichidagi dublikatlar (yozilishi farqli bir xil nom).
    catalog_dups = [{"normalized": k, "products": [f'#{p["id"]} {p["name"]}' for p in v]}
                    for k, v in sorted(pnorm.items()) if len(v) > 1]

    # 5) Ledgerdagi katalogda yo'q nomlar — product_id to'ldirishni to'xtatadi.
    rawnames = {r["name"] for r in raws}
    orphans = []
    for s, t, c in NAME_COLUMNS:
        if not _table_exists(conn, s, t):
            continue
        for r in _q(conn, f'SELECT "{c}" AS name, count(*) n FROM "{s}"."{t}" WHERE "{c}" IS NOT NULL GROUP BY 1'):
            if r["name"] in pnames:
                continue
            orphans.append({"table": f"{s}.{t}.{c}", "name": r["name"], "rows": r["n"],
                            "in_raw_materials": r["name"] in rawnames,
                            "normalized_catalog_match": [p["name"] for p in pnorm.get(norm(r["name"]), [])]})

    totals_pre = _sum_inv(pre.get("inventory", []))
    totals_post = _sum_inv(post_inv)
    return {
        "summary": {
            "inventory_rows": len(post_inv), "inventory_mismatches": mismatches,
            "total_kg_pre": totals_pre[1], "total_kg_post": totals_post[1],
            "total_qty_pre": totals_pre[0], "total_qty_post": totals_post[0],
            "raw_materials": len(raws),
            "raw_mapping": {k: sum(1 for m in mapping if m["category"] == k)
                            for k in ("EXACT", "REVIEW_UNIT_OR_DUP", "REVIEW_NORMALIZED", "REVIEW_SIMILAR", "NEW_PRODUCT")},
            "review_items": len(review), "catalog_duplicates": len(catalog_dups),
            "orphan_names": len({o["name"] for o in orphans}),
            "orphan_rows": sum(o["rows"] for o in orphans),
        },
        "location_product": rows, "raw_vs_container": raw_vs_container, "raw_mapping": mapping,
        "manual_review": review, "catalog_duplicates": catalog_dups, "ledger_orphans": orphans,
    }


def _sum_inv(rows):
    q = sum(Decimal(str(r["quantity"] or 0)) for r in rows)
    kg = sum(Decimal(str(r["weight_kg"] or 0)) for r in rows)
    return q, kg


def reconcile_markdown(rep: dict, title: str) -> str:
    s = rep["summary"]
    L = [f"# {title}", "",
         "Manba: production bazaning read-only nusxasi (lokal klon). Prod bazaga hech narsa yozilmagan.", "",
         "## Xulosa", "",
         f"- Ombor qatorlari (joy × mahsulot): **{s['inventory_rows']}**, oldin/keyin farq qilgan: **{s['inventory_mismatches']}**",
         f"- Jami kg: oldin {s['total_kg_pre']} → keyin {s['total_kg_post']}; jami dona/qop: {s['total_qty_pre']} → {s['total_qty_post']}",
         f"- Xomashyo katalogi: {s['raw_materials']} ta; moslik: " + ", ".join(f"{k} {v}" for k, v in s["raw_mapping"].items()),
         f"- Qo'lda tekshirish ro'yxati: **{s['review_items']}** ta nom",
         f"- Katalog ichidagi yozilishi farqli dublikatlar: **{s['catalog_duplicates']}**",
         f"- Ledgerda bor, lekin mahsulot katalogida yo'q nomlar: **{s['orphan_names']}** nom, {s['orphan_rows']} qator",
         "", "## 1. Qo'lda tekshirish ro'yxati (avtomatik birlashtirilmaydi)", "",
         "| Xomashyo nomi | Sabab | Nomzodlar |", "|---|---|---|"]
    for r in rep["manual_review"]:
        L.append(f"| {r['raw_material']} | {r['reason']} | {'; '.join(r['candidates'])} |")
    L += ["", "Yangi mahsulot sifatida ochiladigan xomashyolar (katalogda o'xshashi yo'q):", ""]
    for m in rep["raw_mapping"]:
        if m["category"] == "NEW_PRODUCT":
            L.append(f"- {m['raw_material']}")
    L += ["", "## 2. Konteyner qoldig'i va xomashyo ustuni farqi", "",
          "`current_stock` — eski xomashyo ustuni; «konteyner kg» — omborlardagi real qoldiq. "
          "Rejaga ko'ra ochilish qoldig'i konteynerdan olinadi, eski ustun ko'chirilmaydi.", "",
          "| Xomashyo | Eski ustun | Konteyner kg | Farq |", "|---|---:|---:|---:|"]
    for r in rep["raw_vs_container"]:
        L.append(f"| {r['raw_material']} | {r['current_stock']} | {r['container_kg_normalized']} | {r['difference']} |")
    L += ["", "## 3. Katalogda yo'q nomlar (product_id bog'lashni to'xtatadi)", "",
          "| Jadval | Nom | Qatorlar | Xomashyo katalogida | Yozilishi o'xshash mahsulot |", "|---|---|---:|---|---|"]
    for o in sorted(rep["ledger_orphans"], key=lambda o: (-o["rows"], o["table"])):
        L.append(f"| {o['table']} | {o['name']} | {o['rows']} | {'ha' if o['in_raw_materials'] else 'yo‘q'} | {', '.join(o['normalized_catalog_match'])} |")
    if rep["catalog_duplicates"]:
        L += ["", "## 4. Katalog ichidagi dublikatlar", ""]
        for d in rep["catalog_duplicates"]:
            L.append(f"- {' / '.join(d['products'])}")
    L += ["", "## 5. Joy × mahsulot: eski va yangi qoldiq", "",
          "| Joy | Mahsulot | Eski dona/qop | Eski kg | Yangi dona/qop | Yangi kg | Mos | Katalogda |",
          "|---|---|---:|---:|---:|---:|---|---|"]
    for r in rep["location_product"]:
        L.append(f"| {r['warehouse']} | {r['product']} | {r['old_quantity']} | {r['old_weight_kg']} | "
                 f"{r['quantity']} | {r['weight_kg']} | {'✓' if r['match'] else '✗'} | {'✓' if r['in_catalog'] else '✗'} |")
    return "\n".join(L) + "\n"


# ── qabul shartlari ────────────────────────────────────────────────────────
def acceptance(conn, pre: dict, post_fp: dict, evidence: dict | None = None) -> list[dict]:
    res = []

    def add(n, title, status, detail):
        res.append({"n": n, "title": title, "status": status, "detail": detail})

    # 1. Bitta mahsulot — bitta product_id. Majburiy ustunlar ro'yxati aniq
    # (REQUIRED_PRODUCT_ID): mavjud jadvalda ustun yo'q bo'lsa — jim o'tkazilmaydi.
    # Egasining qarori (#291): eski nomlar bilan solishtirish yo'q — arxivdagi (active=false) tarix
    # identifikatorlari yozilishi farqli bo'lsa ham alohida qoladi. Dublikat faqat FAOL katalogda tekshiriladi.
    dups = _q(conn, """SELECT lower(regexp_replace(name, '\\s+', ' ', 'g')) k, count(*) n
                         FROM public.products WHERE active GROUP BY 1 HAVING count(*) > 1""")
    arch_dups = _q(conn, """SELECT lower(regexp_replace(name, '\\s+', ' ', 'g')) k FROM public.products
                             GROUP BY 1 HAVING count(*) > 1 AND count(*) FILTER (WHERE active) <= 1""")
    migrated = _migration_complete(conn)
    missing_cols, nulls, checked, absent = [], {}, [], []
    for s, t, name_col, pid in REQUIRED_PRODUCT_ID:
        if not _table_exists(conn, s, t):
            absent.append(f"{s}.{t}")
            continue
        if not _column_exists(conn, s, t, pid):
            missing_cols.append(f"{s}.{t}.{pid}")
            continue
        checked.append(f"{s}.{t}.{pid}")
        n = _q(conn, f'SELECT count(*) n FROM "{s}"."{t}" WHERE "{name_col}" IS NOT NULL AND "{pid}" IS NULL')[0]["n"]
        if n:
            nulls[f"{s}.{t}.{pid}"] = n
    detail = (f"faol dublikatlar={len(dups)} (arxivdagi tarix nomlari, solishtirilmaydi: {len(arch_dups)}); yo'q ustunlar={missing_cols or 'yo‘q'}; product_id bo'sh={nulls or 'yo‘q'}; "
              f"tekshirildi={len(checked)}/{len(REQUIRED_PRODUCT_ID)}; jadval mavjud emas={absent or 'yo‘q'}; "
              f"migratsiya 99_complete={'ha' if migrated else 'yo‘q'}")
    if not checked and not migrated:
        add(1, "Bitta mahsulot uchun bitta product_id", "PENDING", "Yangi sxema (#282) hali qo'llanmagan. " + detail)
    elif dups or missing_cols or nulls or not migrated:
        add(1, "Bitta mahsulot uchun bitta product_id", "FAIL", "Qisman migratsiya yoki bo'sh product_id. " + detail)
    else:
        add(1, "Bitta mahsulot uchun bitta product_id", "PASS", detail)

    # 2. Bitta operatsiya — bitta harakat. Faqat ilova darajasidagi replay /
    # harakatlar soni testi dalili bilan PASS bo'ladi (#283); dublikat yo'qligi yetarli emas.
    ev = evidence or {}
    dup_keys = None
    if _column_exists(conn, "public", "stock_movements", "idempotency_key"):
        dup_keys = _q(conn, """SELECT count(*) n FROM (SELECT idempotency_key FROM public.stock_movements
                         WHERE idempotency_key IS NOT NULL GROUP BY 1 HAVING count(*)>1) x""")[0]["n"]
    if dup_keys:
        add(2, "Bitta operatsiya uchun bitta stock movement", "FAIL", f"takrorlangan idempotency kalitlari: {dup_keys}")
    elif ev.get("operation_count") == "PASS" and dup_keys == 0:
        add(2, "Bitta operatsiya uchun bitta stock movement", "PASS",
            "harakatlar soni testi dalili PASS; takrorlangan kalit yo'q")
    else:
        add(2, "Bitta operatsiya uchun bitta stock movement", "PENDING",
            f"Dalil yo'q: harakatlar soni testi (operation_count) natijasi talab qilinadi; idempotency ustuni "
            f"{'bor' if dup_keys is not None else 'yo‘q'}. #283.")

    # 3. Umumiy va konteyner qoldiqlari mos
    raw_rows = _q(conn, """SELECT r.name, r.current_stock,
                                  COALESCE((SELECT SUM(i.weight_kg) FROM public.inventory i WHERE i.product = r.name), 0) inv
                             FROM public.raw_materials r""")
    diff = [r for r in raw_rows if Decimal(str(r["current_stock"] or 0)) != Decimal(str(r["inv"] or 0))]
    guarded = _old_write_guards(conn)
    if all(guarded.values()):
        add(3, "Umumiy va konteyner qoldiqlari mos", "PASS",
            "Eski raw_materials.current_stock yozishdan yopilgan; umumiy qoldiq = Σ inventory (yagona manba).")
    else:
        add(3, "Umumiy va konteyner qoldiqlari mos", "FAIL",
            f"Hozir ikki manba: {len(diff)}/{len(raw_rows)} xomashyoda raw_materials.current_stock ≠ Σ konteyner kg. "
            "Migratsiya (#282) va eski yo'l yopilishi (#283) bilan tuzatiladi.")

    # 4. Eski mexanizmlardan yangi yozuv kelmaydi
    add(4, "Eski mexanizmlardan yangi yozuvlar kelmaydi", "PASS" if all(guarded.values()) else "PENDING",
        f"Eski jadvallarga doimiy yozish taqiqi (trigger): {guarded}. #283 qo'shadi.")

    # 5. Bot, API, dashboard bir xil ma'lumot — smoke test natijasi rehearse.sh da yoziladi.
    add(5, "Bot, API va dashboard bir xil ma'lumotni ko'rsatadi", "SEE_SMOKE",
        "rehearse.sh smoke bosqichi: API javobi va to'g'ridan SQL natijasi solishtiriladi.")

    # 6. Tarixiy hisobotlar saqlanadi
    changed = [k for k in pre["history"] if pre["history"][k] != post_fp["history"].get(k)]
    add(6, "Tarixiy hisobotlar saqlanadi", "PASS" if not changed else "FAIL",
        f"{len(pre['history'])} ta hisobot so'rovi oldin/keyin solishtirildi; farq: {changed or 'yo‘q'}")

    # 7. Takroriy so'rov qoldiqni ikki marta o'zgartirmaydi. Migratsiyani qayta
    # ishga tushirish (migration_rerun_noop) BU SHART UCHUN DALIL EMAS — faqat ilova
    # replay testi (bir xil so'rov ikki marta → bitta harakat) dalili qabul qilinadi.
    if ev.get("replay") == "PASS":
        add(7, "Takroriy so'rovlar qoldiqni ikki marta o'zgartirmaydi", "PASS", "replay testi dalili PASS")
    else:
        add(7, "Takroriy so'rovlar qoldiqni ikki marta o'zgartirmaydi", "PENDING",
            "Dalil yo'q: ilova replay testi (replay) natijasi talab qilinadi (#283).")
    return res


def _migration_complete(conn) -> bool:
    if not _table_exists(conn, "public", "migration_runs"):
        return False
    return bool(_q(conn, "SELECT 1 FROM public.migration_runs WHERE step='99_complete'"))


def _old_write_guards(conn) -> dict:
    out = {}
    for t in OLD_WRITE_TABLES:
        out[t] = bool(_q(conn, """SELECT 1 FROM pg_trigger tg JOIN pg_class c ON c.oid=tg.tgrelid
                                    JOIN pg_namespace n ON n.oid=c.relnamespace
                                   WHERE n.nspname='public' AND c.relname=%s
                                     AND tg.tgname LIKE %s""", (t, f"{t}%legacy_block")))
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["fingerprint", "reconcile", "acceptance", "diff"])
    ap.add_argument("--dsn")
    ap.add_argument("--pre")
    ap.add_argument("--post")
    ap.add_argument("--out")
    ap.add_argument("--out-md")
    ap.add_argument("--title", default="Reconciliation hisoboti")
    ap.add_argument("--evidence", help="ilova testlari dalili JSON: {operation_count: PASS, replay: PASS}")
    a = ap.parse_args()
    dump = lambda obj, path: json.dump(obj, open(path, "w"), default=_jsonable, ensure_ascii=False, indent=1)
    if a.cmd == "diff":
        d = diff_fingerprints(json.load(open(a.pre)), json.load(open(a.post)))
        print(json.dumps(d, ensure_ascii=False))
        sys.exit(0 if not d["tables_changed"] and not d["history_changed"] else 3)
    conn = _conn(a.dsn)
    if a.cmd == "fingerprint":
        dump(fingerprint(conn), a.out)
    elif a.cmd == "reconcile":
        rep = reconcile(conn, json.load(open(a.pre)))
        dump(rep, a.out)
        if a.out_md:
            open(a.out_md, "w").write(reconcile_markdown(rep, a.title))
        print(json.dumps(rep["summary"], default=_jsonable, ensure_ascii=False))
        # Qoldiq farqi = qat'iy xato (4). Rehearse.sh buni FAIL deb hisoblaydi.
        sys.exit(4 if rep["summary"]["inventory_mismatches"] else 0)
    elif a.cmd == "acceptance":
        ev = json.load(open(a.evidence)) if a.evidence else None
        res = acceptance(conn, json.load(open(a.pre)), fingerprint(conn), ev)
        dump(res, a.out)
        for r in res:
            print(f"  [{r['status']}] {r['n']}. {r['title']} — {r['detail']}")
        # 4 = kamida bitta FAIL; 2 = FAIL yo'q, lekin PENDING bor (cutover uchun tayyor emas).
        statuses = {r["status"] for r in res}
        sys.exit(4 if "FAIL" in statuses else 2 if "PENDING" in statuses else 0)


if __name__ == "__main__":
    main()
