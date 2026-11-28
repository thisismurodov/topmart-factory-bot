"""Real sanoq: to'liq qayta boshlash (#291) — bitta tranzaksiya, quruq rejim bilan.

  python3 full_reset.py --dsn DSN [--counted C-18,C-19,C-20] [--commit] [--report-dir D]
  (prod: --production + CUTOVER_GO_REFERENCE; egasining GO tasdig'idan keyingina)

Qachon: yakshanba cutoverida migratsiyaning 1-ishga tushirishi 03_classify dan keyin
DARVOZADA to'xtaganda (exit 3) va 04_owner_links hali bajarilmaganda. Keyin migratsiya
qayta ishga tushiriladi (04 → 99). Tartib: docs/cutover/sunday-cutover-runbook.md.

Nima qiladi (hammasi BITTA tranzaksiyada; quruq rejimda oxirida ROLLBACK):
  1. Sanalmagan joylar (sanalgan konteynerlar, C-03 va mashina omboridan tashqari hammasi)
     dagi qoldiq qatorlari: har biriga OUT harakat (reason=physical_count_reset) + audit
     DELETE, keyin qator o'chiriladi. Harakat tarixi o'chirilmaydi.
  2. Katalog: sanalgan joylardagi nomlar faol qoladi (bo'sh SKU ga yagona SKU beriladi).
     Himoyalangan mahsulotlar (Top Mart/Distribution SKU, C-03, DM-001 pilot, Top Mart kirimlari)
     tegilmaydi. Qolganlari: hech qayerda ishlatilmagan — o'chiriladi; tarixda ishlatilgan —
     active=false (arxiv). Xomashyo jadvali: sanalmaganlari arxivlanadi, current_stock
     qoldiqdan qayta hisoblanadi.
  3. Migratsiya darvozasi: har bir OPEN migration_review elementi o'z ANIQ nomli katalog
     identifikatoriga (yangi ID + SKU) yopiladi. O'xshash nomga hech narsa avtomatik
     bog'lanmaydi; nomzodlar hisobotda egasiga ko'rsatiladi.
  4. migration_runs ga `02_full_reset` yoziladi: snapshot_after_reset — migratsiya 99_complete
     tasdig'i shu holat bilan solishtiradi (reset o'zgarishi «farq» hisoblanmaydi).
Ikkinchi ishga tushirish (02_full_reset bor) hech narsa yozmaydi.
Tegilmaydi: sotuv tarixi, Top Mart katalogi, distribution.mahsulotlar, DM-001, C-03.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from migrate_catalog import (DIST, LEDGER_COLUMNS, Halt, col_exists, connect, ident, journal, main_schema,  # noqa: E402
                             open_review, q, rel_exists, schema_of, snapshot, x)
from reset_common import (COUNT_REASON, PROTECTED_LOCATION_TYPES, PROTECTED_WAREHOUSE_NAMES,  # noqa: E402
                          RESET_REASON, audit, create_product, dist_has, dumps, ensure_sku)

STEP = "02_full_reset"
BY = "full-reset"
DEFAULT_COUNTED = "C-18,C-19,C-20"
LOOPBACK = ("127.0.0.1", "localhost", "::1")


def name_refs(conn) -> dict[str, list[str]]:
    """Katalog nomi ishlatilgan barcha matnli ustunlar → {nom: [jadval.ustun, ...]}."""
    cols = [(schema_of(conn, k), t, c) for k, t, c, _ in LEDGER_COLUMNS]
    cols.append((DIST, "topmart_external_purchase_receipts", "product_name"))
    out: dict[str, list[str]] = {}
    for s, t, c in cols:
        if not rel_exists(conn, s, t):
            continue
        for r in q(conn, f'SELECT DISTINCT "{c}" n FROM {ident(s, t)} WHERE "{c}" IS NOT NULL'):
            out.setdefault(r["n"], []).append(f"{t}.{c}")
    return out


def sku_refs(conn) -> set[str]:
    refs = set()
    for s, t in ((main_schema(conn), "production_labels"), (DIST, "topmart_label_receipts"),
                 (DIST, "vehicle_sale_allocations")):
        if rel_exists(conn, s, t):
            refs |= {r["s"] for r in q(conn, f"SELECT DISTINCT product_sku s FROM {ident(s, t)} WHERE product_sku <> ''")}
    return refs


def protected_sets(conn, protected_wh: list[int]) -> tuple[set[str], set[int], set[str]]:
    names = {r["product"] for r in q(conn, "SELECT DISTINCT product FROM inventory WHERE warehouse_id = ANY(%s)",
                                     (protected_wh,))}
    ids: set[int] = set()
    for t in ("vehicle_handoff_items", "vehicle_sale_allocations", "vehicle_stock_targets", "vehicle_return_items",
              "vehicle_replenishment_requests", "vehicle_reconciliation_items", "topmart_external_purchase_receipts"):
        if dist_has(conn, t):
            names |= {r["n"] for r in q(conn, f'SELECT DISTINCT product_name n FROM "{DIST}".{t} WHERE product_name IS NOT NULL')}
    for t, c in (("vehicle_stock_targets", "public_product_id"), ("vehicle_return_items", "public_product_id"),
                 ("vehicle_replenishment_requests", "public_product_id"),
                 ("vehicle_reconciliation_items", "public_product_id"),
                 ("topmart_external_purchase_receipts", "product_id"), ("topmart_external_cost_allocations", "product_id")):
        if dist_has(conn, t):
            ids |= {int(r["i"]) for r in q(conn, f'SELECT DISTINCT "{c}" i FROM "{DIST}".{t} WHERE "{c}" IS NOT NULL')}
    skus = set()
    if dist_has(conn, "mahsulotlar"):
        skus = {r["s"] for r in q(conn, f"""SELECT DISTINCT sku s FROM "{DIST}".mahsulotlar
                                             WHERE btrim(COALESCE(sku,'')) <> ''""")}
    return names, ids, skus


def infer_unit(conn, name: str) -> str:
    raw = q(conn, "SELECT lower(COALESCE(NULLIF(unit_type,''), unit)) u FROM raw_materials WHERE name=%s", (name,))
    if raw:
        return raw[0]["u"]
    rows = q(conn, "SELECT quantity, weight_kg FROM inventory WHERE product=%s", (name,))
    if rows and all(r["quantity"] == 0 and (r["weight_kg"] or 0) > 0 for r in rows):
        return "kg"
    return "dona"


def preconditions(conn, a, counted_names: list[str]) -> list[dict]:
    done = journal(conn)
    if "03_classify" not in done or "04_owner_links" in done:
        raise Halt(2, "To'liq qayta boshlash faqat migratsiya darvozasida bajariladi: 03_classify bajarilgan, "
                      f"04_owner_links hali bajarilmagan bo'lishi kerak (hozir: {sorted(done)}). "
                      "Avval scripts/cutover/migrate.sh ni ishga tushiring (exit 3 bilan to'xtaydi).")
    loopback = urlparse(a.dsn).hostname in LOOPBACK
    mode = q(conn, "SELECT mode FROM system_mode WHERE id=1") if rel_exists(conn, "public", "system_mode") else []
    if not (mode and mode[0]["mode"] == "maintenance"):
        if not (loopback and a.skip_maintenance_check):
            raise Halt(2, "Yozish to'xtatilmagan (system_mode != maintenance). Avval sql/maintenance-on.sql.")
    whs = q(conn, "SELECT id, name, location_type FROM warehouses WHERE name = ANY(%s)", (counted_names,))
    missing = sorted(set(counted_names) - {w["name"] for w in whs})
    if missing:
        raise Halt(2, f"Sanalgan deb ko'rsatilgan joylar topilmadi: {missing}")
    for w in whs:
        if w["name"] in PROTECTED_WAREHOUSE_NAMES or w["location_type"] in PROTECTED_LOCATION_TYPES:
            raise Halt(2, f"{w['name']} himoyalangan joy — sanalgan ro'yxatiga kirmaydi")
        ev = q(conn, """SELECT count(*) n FROM stock_movements
                         WHERE to_warehouse_id=%s AND reason=%s AND movement_type='IN'""", (w["id"], COUNT_REASON))
        if not ev[0]["n"]:
            raise Halt(2, f"{w['name']}: real sanoq yozuvi (reason={COUNT_REASON}) yo'q — sanalmagan joy "
                          "sanalgan deb belgilanmaydi")
    return whs


def run_reset(conn, a) -> dict:
    counted_names = [c.strip() for c in a.counted.split(",") if c.strip()]
    counted = preconditions(conn, a, counted_names)
    x(conn, """LOCK TABLE inventory, stock_movements, products, raw_materials, audit_logs, warehouses,
               migration_review IN SHARE ROW EXCLUSIVE MODE""")
    ts = q(conn, "SELECT now() ts")[0]["ts"]
    ref = f"full-reset:{ts:%Y-%m-%d}"
    counted_ids = [w["id"] for w in counted]
    protected_wh = [r["id"] for r in q(conn, """SELECT id FROM warehouses
                                                 WHERE name = ANY(%s) OR location_type = ANY(%s)""",
                                       (list(PROTECTED_WAREHOUSE_NAMES), list(PROTECTED_LOCATION_TYPES)))]
    rep: dict = {"reference": ref, "time": ts, "counted_locations": {}, "protected_locations": {},
                 "zeroed_locations": {}}

    # ── 1. sanalmagan joylardagi qoldiqni nolga tushirish ──────────────────
    for w in q(conn, "SELECT id, name FROM warehouses ORDER BY name"):
        s = q(conn, """SELECT count(*) n, COALESCE(SUM(quantity),0) qty, COALESCE(SUM(weight_kg),0) kg
                         FROM inventory WHERE warehouse_id=%s""", (w["id"],))[0]
        if w["id"] in counted_ids:
            rep["counted_locations"][w["name"]] = s
        elif w["id"] in protected_wh:
            rep["protected_locations"][w["name"]] = s
    # item_id prodda bor, yangi (fresh) sxemada bo'lmasligi mumkin.
    inv_item = col_exists(conn, main_schema(conn), "inventory", "item_id")
    sm_item = col_exists(conn, main_schema(conn), "stock_movements", "item_id")
    rows = q(conn, f"""SELECT i.id, i.warehouse_id, w.name wh, i.product, i.quantity, i.weight_kg, i.product_type,
                              {'i.item_id' if inv_item else 'NULL::int AS item_id'}
                        FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id
                       WHERE NOT (i.warehouse_id = ANY(%s)) ORDER BY w.name, i.product FOR UPDATE OF i""",
             (counted_ids + protected_wh,))
    for r in rows:
        z = rep["zeroed_locations"].setdefault(r["wh"], {"rows": 0, "movements": 0, "qty": Decimal(0), "kg": Decimal(0),
                                                          "negative_rows": 0})
        z["rows"] += 1
        z["qty"] += r["quantity"]
        z["kg"] += r["weight_kg"] or 0
        if r["quantity"] < 0 or (r["weight_kg"] or 0) < 0:
            z["negative_rows"] += 1
        if r["quantity"] or r["weight_kg"]:
            # Qoldiq aynan shu harakat bilan nolga tushadi (manfiy qoldiq — manfiy miqdor).
            cols = ["product", "quantity", "movement_type", "from_warehouse_id", "note", "created_by", "created_at",
                    "product_type", "weight_kg", "reference", "reason"]
            vals = [r["product"], r["quantity"], "OUT", r["warehouse_id"],
                    f"{r['wh']}: to'liq qayta boshlash — sanalmagan joy qoldig'i nolga tushirildi (savdo yoki chiqim emas)",
                    BY, ts, r["product_type"], r["weight_kg"], ref, RESET_REASON]
            if sm_item:
                cols.append("item_id")
                vals.append(r["item_id"])
            x(conn, f"INSERT INTO stock_movements ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(vals))})", vals)
            z["movements"] += 1
        audit(conn, "inventory", "DELETE", r["id"], BY, r, {"reference": ref, "reason": RESET_REASON}, ts)
        x(conn, "DELETE FROM inventory WHERE id=%s", (r["id"],))

    # ── 2. katalog ─────────────────────────────────────────────────────────
    counted_product_names = {r["product"] for r in q(conn, "SELECT DISTINCT product FROM inventory WHERE warehouse_id = ANY(%s)",
                                                     (counted_ids,))}
    p_names, p_ids, p_skus = protected_sets(conn, protected_wh)
    refs = name_refs(conn)
    skurefs = sku_refs(conn)
    price_tier_ids = {r["i"] for r in q(conn, "SELECT DISTINCT product_id i FROM product_price_tiers")} \
        if rel_exists(conn, main_schema(conn), "product_price_tiers") else set()
    cat = {"kept_counted": [], "kept_protected": 0, "archived": [], "deleted": [], "sku_assigned": []}
    for p in q(conn, "SELECT id, name, sku, active, unit_type FROM products ORDER BY name"):
        if p["name"] in counted_product_names:
            if not p["active"]:
                x(conn, "UPDATE products SET active=TRUE WHERE id=%s", (p["id"],))
                audit(conn, "products", "UPDATE", p["id"], BY, {"active": False}, {"active": True, "reference": ref}, ts)
            had = p["sku"]
            ensure_sku(conn, p, BY, ts, {"reference": ref})
            if not had:
                cat["sku_assigned"].append({"name": p["name"], "sku": p["sku"]})
            cat["kept_counted"].append(p["name"])
            continue
        if p["name"] in p_names or p["id"] in p_ids or (p["sku"] and p["sku"] in p_skus):
            cat["kept_protected"] += 1
            continue
        used = refs.get(p["name"], []) + (["sku"] if p["sku"] and p["sku"] in skurefs else []) \
            + (["product_price_tiers"] if p["id"] in price_tier_ids else [])
        if not used:
            x(conn, "SAVEPOINT del_p")
            try:
                old = q(conn, "DELETE FROM products WHERE id=%s RETURNING *", (p["id"],))[0]
                x(conn, "RELEASE SAVEPOINT del_p")
                audit(conn, "products", "DELETE", p["id"], BY, old, {"reference": ref, "reason": "real sanoqda yo'q, hech qayerda ishlatilmagan"}, ts)
                cat["deleted"].append(p["name"])
                continue
            except Exception as e:  # FK bog'lanishi (masalan raw_material_product_map) → arxiv
                x(conn, "ROLLBACK TO SAVEPOINT del_p")
                used = [f"FK: {getattr(e, 'pgcode', '')}"]
        if p["active"]:
            x(conn, "UPDATE products SET active=FALSE WHERE id=%s", (p["id"],))
            audit(conn, "products", "UPDATE", p["id"], BY, {"active": True},
                  {"active": False, "reference": ref, "reason": "real sanoqda yo'q — arxiv", "used_in": used}, ts)
        cat["archived"].append({"name": p["name"], "used_in": sorted(set(used))})
    raws = {"archived": [], "kept": [], "current_stock_changed": 0}
    for r in q(conn, "SELECT id, name, active, current_stock FROM raw_materials ORDER BY name"):
        stock = q(conn, "SELECT COALESCE(SUM(weight_kg),0) kg FROM inventory WHERE product=%s", (r["name"],))[0]["kg"]
        keep = r["name"] in counted_product_names
        if r["current_stock"] != stock:
            x(conn, "UPDATE raw_materials SET current_stock=%s WHERE id=%s", (stock, r["id"]))
            audit(conn, "raw_materials", "UPDATE", r["id"], BY, {"current_stock": r["current_stock"]},
                  {"current_stock": stock, "reference": ref}, ts)
            raws["current_stock_changed"] += 1
        if keep:
            raws["kept"].append(r["name"])
        elif r["active"]:
            x(conn, "UPDATE raw_materials SET active=FALSE WHERE id=%s", (r["id"],))
            audit(conn, "raw_materials", "UPDATE", r["id"], BY, {"active": True},
                  {"active": False, "reference": ref, "reason": "real sanoqda yo'q — arxiv"}, ts)
            raws["archived"].append(r["name"])

    # ── 3. migratsiya darvozasi: OPEN elementlar → aniq nomli identifikator ─
    gate = {"closed": 0, "by_kind": {}, "identities": []}
    for it in open_review(conn):
        name, kind = it["name"], it["kind"]
        if kind == "LEDGER_NAME":
            ex = q(conn, "SELECT id, name, sku FROM products WHERE name=%s", (name,))
            if ex:
                prod = ex[0]
            else:
                active = name in p_names  # C-03 / DM-001 / Top Mart kirimida ishlatilayotgan nom yashirilmaydi
                prod = create_product(conn, name, infer_unit(conn, name), active=active, kind=None, by=BY, ts=ts,
                                      why={"reference": ref, "reason": "tarixdagi nom uchun o'z identifikatori"})
            note = "aniq nom — o'z identifikatori"
        else:
            raw = q(conn, "SELECT id, name, lower(COALESCE(NULLIF(unit_type,''), unit)) u FROM raw_materials WHERE name=%s",
                    (name,))[0]
            same = q(conn, "SELECT id, name, sku, lower(unit_type) u FROM products WHERE name=%s", (name,))
            if same and same[0]["u"] == raw["u"]:
                prod = same[0]
                note = "aniq nom, bir xil birlik"
            else:
                # Nom band, birlik boshqa: konvertatsiya qilinmaydi — xomashyo uchun alohida, aniq
                # belgilangan identifikator (birlik nomda), o'xshash mahsulotga bog'lanmaydi.
                pname = name if not same else f"{name} (xomashyo, {raw['u']})"
                ex = q(conn, "SELECT id, name, sku, lower(unit_type) u FROM products WHERE name=%s", (pname,))
                if ex and ex[0]["u"] != raw["u"]:
                    raise Halt(4, f"{pname}: mavjud mahsulot birligi {ex[0]['u']}, xomashyo {raw['u']}")
                prod = ex[0] if ex else create_product(
                    conn, pname, raw["u"], active=raw["name"] in counted_product_names, kind="RAW_MATERIAL", by=BY,
                    ts=ts, why={"reference": ref, "reason": f"xomashyo #{raw['id']} identifikatori"})
                note = "xomashyo uchun alohida identifikator" + (" (nom band, birlik farq)" if same else "")
        x(conn, """UPDATE migration_review SET status='RESOLVED', resolved_product_id=%s, resolved_by=%s, resolved_at=%s
                    WHERE kind=%s AND name=%s AND status='OPEN'""", (prod["id"], f"{BY}:{ref}", ts, kind, name))
        gate["closed"] += 1
        gate["by_kind"][kind] = gate["by_kind"].get(kind, 0) + 1
        gate["identities"].append({"kind": kind, "name": name, "product_id": prod["id"], "product": prod["name"],
                                   "sku": prod.get("sku"), "note": note, "rows": it["rows_affected"],
                                   "similar_for_owner": [f'#{c["product_id"]} {c["name"]} ({c["unit"]})'
                                                         for c in it["candidates"]]})
    left = open_review(conn)
    if left:
        raise Halt(4, f"Darvozada {len(left)} ta OPEN element qoldi")

    after = snapshot(conn)
    new_maps = q(conn, "SELECT count(*) n FROM raw_material_product_map WHERE method='NEW_PRODUCT'")[0]["n"]
    rep.update({"catalog": cat, "raw_materials": raws, "migration_gate": gate,
                "products_after": q(conn, """SELECT count(*) n, count(*) FILTER (WHERE active) active FROM products""")[0]})
    x(conn, "INSERT INTO migration_runs (step, rows_affected, detail) VALUES (%s,%s,%s::jsonb)",
      (STEP, len(rows), dumps({"reference": ref, "snapshot_after_reset": after, "new_product_maps_at_reset": new_maps,
                               "summary": {"zeroed_rows": len(rows), "archived": len(cat["archived"]),
                                           "deleted": len(cat["deleted"]), "gate_closed": gate["closed"]}})))
    audit(conn, "migration_runs", "FULL_RESET", STEP, BY, None,
          {"reference": ref, "zeroed_rows": len(rows), "gate_closed": gate["closed"]}, ts)
    return rep


def write_report(d: Path, rep: dict, committed: bool) -> None:
    d.mkdir(parents=True, exist_ok=True)
    (d / "full-reset.json").write_text(dumps(rep))
    c, g = rep["catalog"], rep["migration_gate"]
    md = [f"# To'liq qayta boshlash — {'BAJARILDI' if committed else 'QURUQ ISHGA TUSHIRISH (ROLLBACK)'}", "",
          f"- Havola: `{rep['reference']}`", "", "## Joylar", "",
          "| Joy | Holat | Qator | Miqdor | Kg |", "|---|---|---:|---:|---:|"]
    for k, v in rep["counted_locations"].items():
        md.append(f"| {k} | sanalgan — saqlanadi | {v['n']} | {v['qty']} | {v['kg']} |")
    for k, v in rep["protected_locations"].items():
        md.append(f"| {k} | himoyalangan — tegilmaydi | {v['n']} | {v['qty']} | {v['kg']} |")
    for k, v in rep["zeroed_locations"].items():
        md.append(f"| {k} | nolga tushirildi ({v['negative_rows']} manfiy qator) | {v['rows']} | {v['qty']} | {v['kg']} |")
    md += ["", "## Katalog", "",
           f"- Sanalgan nomlar (faol): {len(c['kept_counted'])}; yangi SKU berildi: {len(c['sku_assigned'])}",
           f"- Himoyalangan (Top Mart / Distribution / C-03 / DM-001): {c['kept_protected']}",
           f"- Arxivlandi (tarixda ishlatilgan): {len(c['archived'])}",
           f"- O'chirildi (hech qayerda ishlatilmagan): {len(c['deleted'])}",
           f"- Xomashyo arxivlandi: {len(rep['raw_materials']['archived'])}", "",
           f"## Migratsiya darvozasi: {g['closed']} ta element yopildi {g['by_kind']}", "",
           "O'xshash nomlar avtomatik bog'lanmadi — egasi kerak bo'lsa keyin birlashtiradi:", ""]
    for i in g["identities"]:
        sim = "; ".join(i["similar_for_owner"]) or "—"
        md.append(f"- [{i['kind']}] {i['name']} → #{i['product_id']} {i['product']} ({i['note']}); o'xshash: {sim}")
    (d / "full-reset.md").write_text("\n".join(md) + "\n")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dsn", required=True)
    ap.add_argument("--production", action="store_true")
    ap.add_argument("--counted", default=DEFAULT_COUNTED, help="real sanalgan konteynerlar (vergul bilan)")
    ap.add_argument("--commit", action="store_true", help="aks holda quruq ishga tushirish (ROLLBACK)")
    ap.add_argument("--report-dir", default=None)
    ap.add_argument("--skip-maintenance-check", action="store_true", help="faqat loopback testlar uchun")
    a = ap.parse_args()
    try:
        conn = connect(a.dsn, a.production)
        if STEP in journal(conn):
            conn.rollback()
            print("To'liq qayta boshlash allaqachon bajarilgan (02_full_reset). Bazaga hech narsa yozilmadi.")
            sys.exit(0)
        conn.rollback()
        rep = run_reset(conn, a)
        if a.commit:
            conn.commit()
        else:
            conn.rollback()
        rd = Path(a.report_dir or HERE.parent.parent / ".local" / "state" / "cutover" /
                  f"full-reset-{dt.datetime.now():%Y%m%d-%H%M%S}")
        write_report(rd, rep, a.commit)
        z = rep["zeroed_locations"]
        print(json.dumps({"mode": "COMMIT" if a.commit else "DRY RUN — ROLLBACK", "reference": rep["reference"],
                          "zeroed_rows": sum(v["rows"] for v in z.values()), "zeroed_locations": len(z),
                          "archived": len(rep["catalog"]["archived"]), "deleted": len(rep["catalog"]["deleted"]),
                          "kept_counted": len(rep["catalog"]["kept_counted"]),
                          "kept_protected": rep["catalog"]["kept_protected"],
                          "gate_closed": rep["migration_gate"]["closed"], "report": str(rd)},
                         ensure_ascii=False, default=str))
    except Halt as h:
        print(f"XATO: {h}", file=sys.stderr)
        sys.exit(h.code)


if __name__ == "__main__":
    main()
