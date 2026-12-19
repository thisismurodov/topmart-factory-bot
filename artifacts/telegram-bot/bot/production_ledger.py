"""Yagona ledger (#283): inventory + stock_movements — bot tomoni.

Barcha obyektlar (bo'lim joylari, production_orders, idempotency_key, stock_by_location,
eski yozish bloklari) FAQAT cutover migratsiyasi (07_production_ledger) bilan
yaratiladi. Shu sababli har bir yangi yo'l `is_catalog_ready()` bilan darvozalanadi:
migratsiya `99_complete` bo'lmaguncha bot avvalgidek ishlaydi.

Qoidalar:
  • har bir yozuv `idempotency_key` bilan — qayta yuborilsa avvalgi natija qaytadi;
  • manba qatori FOR UPDATE, yetmasa — hech narsa yozilmaydi (manfiy qoldiq yo'q);
  • C-08 va mashina (vehicle) joylari umumiy yozuvchidan o'tmaydi (o'z ledgerlari bor);
  • korxona jami qoldig'i = Σ inventory (bo'lim joylari ham).

Oddiy kirim/chiqim/o'tkazish (bot record_movement va Ombor Mini App) bu yerda EMAS —
API'dagi yagona yozuvchi (api-server lib/warehouseLedger.ts, POST /ombor-bot/movements)
orqali yoziladi. Bu modulda faqat ishlab chiqarish topshirig'i va partiya sarfi qoladi;
ikkala yozuvchining qoidalari mosligi production-ledger.test.ts parity testida tekshiriladi.
"""
from __future__ import annotations

import json
import time
from decimal import Decimal

from .database import get_conn
from .topmart_relocation import protected_names, factory_released

_READY_TTL = 30.0
_ready_cache: tuple[float, bool] | None = None
EPS = Decimal("0.0005")
REASON_CODES = ("NEW_ORDER", "NOT_ENOUGH", "RESERVE", "OTHER")
REASON_LABELS = {
    "NEW_ORDER": "Yangi buyurtma",
    "NOT_ENOUGH": "Mavjud qoldiq yetarli emas",
    "RESERVE": "Zaxira uchun",
    "OTHER": "Boshqa sabab",
}


class LedgerError(Exception):
    """Ledger yozuvi rad etildi; `code` — mashina o'qiydigan sabab."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class DepartmentStockError(LedgerError):
    """Partiya uchun bo'lim joyida komponent yetarli emas (hech narsa yozilmadi)."""

    def __init__(self, shortages: list[dict]):
        self.shortages = shortages
        text = "; ".join(f"{s['name']}: kerak {s['required']:g} {s['unit']}, bor {s['available']:g}"
                         for s in shortages)
        super().__init__("DEPARTMENT_STOCK", f"Bo‘limda komponent yetarli emas: {text}")


# ── darvoza ──────────────────────────────────────────────────────────────────
def is_catalog_ready() -> bool:
    """Migratsiya to'liq tugaganmi (migration_runs.step='99_complete')."""
    global _ready_cache
    now = time.monotonic()
    if _ready_cache and now - _ready_cache[0] < _READY_TTL:
        return _ready_cache[1]
    with get_conn() as (_c, cur):
        cur.execute("""SELECT to_regclass('migration_runs') IS NOT NULL AS j,
                              to_regclass('production_orders') IS NOT NULL AS o""")
        r = cur.fetchone()
        ready = False
        if r["j"] and r["o"]:
            cur.execute("SELECT 1 FROM migration_runs WHERE step='99_complete'")
            ready = cur.fetchone() is not None
    _ready_cache = (now, ready)
    return ready


def reset_ready_cache() -> None:
    global _ready_cache
    _ready_cache = None


def _d(v) -> Decimal:
    return Decimal(str(v or 0))


def _restricted(cur, w: dict) -> bool:
    name = str(w["name"]).strip().upper()
    return w["location_type"] == "vehicle" or name == "C-08" or (name == "C-03" and not factory_released(cur))


def _product_type_for(kind: str | None) -> str:
    return {"RAW_MATERIAL": "raw", "SEMI_FINISHED": "pre-finished"}.get(kind or "", "finished")


def resolve_product_id(cur, name: str) -> int | None:
    cur.execute("SELECT id FROM products WHERE name=%s", (name,))
    r = cur.fetchone()
    if r:
        return int(r["id"])
    cur.execute("SELECT product_id FROM catalog_name_alias WHERE name=%s", (name,))
    r = cur.fetchone()
    return int(r["product_id"]) if r else None


# ── yagona yozuvchi ──────────────────────────────────────────────────────────
def ledger_move(cur, *, product_id: int, movement_type: str, from_wh: int | None, to_wh: int | None,
                quantity=0, weight_kg=None, idempotency_key: str, created_by: str,
                note: str = "", reason: str | None = None, production_order_id: int | None = None,
                allow_restricted: bool = False) -> tuple[int, bool]:
    """Bitta harakat + inventory o'zgarishi, chaqiruvchining tranzaksiyasida.

    quantity — dona yoki qop soni; weight_kg — kg (None: manbadagi nisbatdan proporsional).
    Qaytaradi (stock_movement_id, replayed)."""
    if not idempotency_key:
        raise LedgerError("IDEMPOTENCY_KEY", "idempotency_key majburiy")
    if movement_type not in ("IN", "OUT", "TRANSFER"):
        raise LedgerError("MOVEMENT_TYPE", movement_type)
    cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"ledger:{idempotency_key}",))
    cur.execute("SELECT id FROM stock_movements WHERE idempotency_key=%s", (idempotency_key,))
    prev = cur.fetchone()
    if prev:
        return int(prev["id"]), True

    qty = _d(quantity)
    kg = None if weight_kg is None else _d(weight_kg)
    if qty < 0 or (kg is not None and kg < 0) or (qty == 0 and not kg):
        raise LedgerError("AMOUNT", "Miqdor musbat bo‘lishi kerak")
    src = from_wh if movement_type in ("OUT", "TRANSFER") else None
    dst = to_wh if movement_type in ("IN", "TRANSFER") else None
    if movement_type in ("OUT", "TRANSFER") and src is None:
        raise LedgerError("SOURCE", "Manba joy ko‘rsatilmagan")
    if movement_type in ("IN", "TRANSFER") and dst is None:
        raise LedgerError("TARGET", "Qabul joyi ko‘rsatilmagan")
    if src is not None and src == dst:
        raise LedgerError("SAME_LOCATION", "Manba va qabul joyi bir xil")

    # FOR NO KEY UPDATE: topshiriq INSERT i FK orqali shu qatorlarga KEY SHARE oladi;
    # FOR UPDATE u bilan to'qnashib parallel chiqimlarda deadlock berardi.
    wh_ids = sorted({w for w in (src, dst) if w is not None})
    cur.execute("SELECT id, name, location_type, active FROM warehouses WHERE id = ANY(%s) ORDER BY id FOR NO KEY UPDATE",
                (wh_ids,))
    whs = {int(w["id"]): w for w in cur.fetchall()}
    if len(whs) != len(wh_ids) or not all(w["active"] for w in whs.values()):
        raise LedgerError("LOCATION", "Joy topilmadi yoki faol emas")
    if not allow_restricted and any(_restricted(cur, w) for w in whs.values()):
        raise LedgerError("RESTRICTED_LOCATION", "C-08 va mashina joylari bu amal orqali o‘zgarmaydi")
    # #290: bo'lim joyiga qoldiq faqat ishlab chiqarish topshirig'i orqali kiradi.
    if dst is not None and production_order_id is None and whs[dst]["location_type"] == "department":
        raise LedgerError("DEPARTMENT_TARGET", "Bo‘lim joyiga faqat ishlab chiqarish topshirig‘i orqali kiritiladi")

    cur.execute("""SELECT id, name, product_kind, active, lower(COALESCE(unit_type,'dona')) AS unit
                     FROM products WHERE id=%s""", (product_id,))
    prod = cur.fetchone()
    if not prod:
        raise LedgerError("PRODUCT", f"Mahsulot #{product_id} topilmadi")
    # O'lchov katalog birligiga mos bo'lsin: dona mahsulot — dona soni bilan; kg mahsulot
    # kirimi — kg bilan (qop soni qo'shimcha). Aks holda qoldiq o'lchami buziladi.
    if prod["unit"] != "kg" and qty <= 0:
        raise LedgerError("UNIT_MISMATCH", f"{prod['name']} donada hisoblanadi — dona sonini kiriting")
    if prod["unit"] == "kg" and movement_type == "IN" and not (kg and kg > 0):
        raise LedgerError("UNIT_MISMATCH", f"{prod['name']} kg da hisoblanadi — kg kiriting")
    ptype = _product_type_for(prod["product_kind"])

    if src is not None:
        cur.execute("""SELECT id, quantity, COALESCE(weight_kg,0) AS weight_kg, product_type
                         FROM inventory WHERE warehouse_id=%s AND product_id=%s ORDER BY id FOR UPDATE""",
                    (src, product_id))
        rows = cur.fetchall()
        if len(rows) > 1:
            raise LedgerError("DUPLICATE_ROWS", "Bu joyda mahsulot bir necha nom bilan turibdi — avval birlashtiring")
        have_q = _d(rows[0]["quantity"]) if rows else Decimal(0)
        have_kg = _d(rows[0]["weight_kg"]) if rows else Decimal(0)
        if kg is None:
            kg = (have_kg * qty / have_q) if (have_q > 0 and have_kg > 0) else Decimal(0)
            kg = min(kg, have_kg)
        if qty > have_q + EPS or kg > have_kg + EPS:
            raise LedgerError("INSUFFICIENT", f"Yetarli qoldiq yo‘q (bor: {have_q:g} dona/qop, {have_kg:g} kg)")
        ptype = rows[0]["product_type"] or ptype
        cur.execute("""UPDATE inventory SET quantity = GREATEST(0, quantity - %s),
                              weight_kg = GREATEST(0, weight_kg - %s), updated_at = NOW()
                        WHERE id=%s""", (qty, kg, rows[0]["id"]))
    if kg is None:
        kg = Decimal(0)

    cur.execute("""INSERT INTO stock_movements
                     (product, product_id, quantity, movement_type, from_warehouse_id, to_warehouse_id,
                      note, created_by, product_type, weight_kg, reason, production_order_id, idempotency_key)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                (prod["name"], product_id, qty, movement_type, src, dst, note, created_by, ptype,
                 kg if kg > 0 else None, reason, production_order_id, idempotency_key))
    mid = int(cur.fetchone()["id"])

    if dst is not None:
        cur.execute("SELECT id FROM inventory WHERE warehouse_id=%s AND product_id=%s ORDER BY id FOR UPDATE",
                    (dst, product_id))
        rows = cur.fetchall()
        if len(rows) > 1:
            raise LedgerError("DUPLICATE_ROWS", "Qabul joyida mahsulot bir necha nom bilan turibdi")
        if rows:
            cur.execute("""UPDATE inventory SET quantity = quantity + %s, weight_kg = weight_kg + %s,
                                  updated_at = NOW() WHERE id=%s""", (qty, kg, rows[0]["id"]))
        else:
            # #290: shu joyda shu nom boshqa katalog ID ga tegishli qatorda tursa —
            # ikkinchi qator ochmaymiz va boshqa mahsulotga yozmaymiz.
            cur.execute("SELECT product_id FROM inventory WHERE warehouse_id=%s AND product=%s",
                        (dst, prod["name"]))
            clash = cur.fetchone()
            if clash is not None:
                raise LedgerError("NAME_CONFLICT",
                                  f"Qabul joyida «{prod['name']}» nomi boshqa mahsulot qatorida turibdi")
            cur.execute("""INSERT INTO inventory (warehouse_id, product, product_id, quantity, weight_kg,
                                                  product_type, updated_at)
                           VALUES (%s,%s,%s,%s,%s,%s,NOW())""",
                        (dst, prod["name"], product_id, qty, kg, ptype))
    return mid, False


# ── o'qish: yagona manba (stock_by_location) ─────────────────────────────────
def stock_for_warehouse(warehouse_id: int) -> list[dict]:
    with get_conn() as (_c, cur):
        cur.execute("""SELECT s.product_id, s.product_name AS product, s.quantity, s.weight_kg, s.unit_type,
                              COALESCE(p.product_kind,'') AS product_kind
                         FROM stock_by_location s JOIN products p ON p.id = s.product_id
                        WHERE s.warehouse_id=%s ORDER BY s.product_name""", (warehouse_id,))
        return cur.fetchall()


def product_profile(product_id: int) -> dict | None:
    with get_conn() as (_c, cur):
        cur.execute("""SELECT id, name, lower(COALESCE(unit_type,'dona')) AS unit_type, product_kind,
                              can_be_sold, can_be_used_in_production, active, standard_text,
                              technical_requirements, unit_weight_kg, norm_output_per_input, waste_pct
                         FROM products WHERE id=%s""", (product_id,))
        return cur.fetchone()


# #290: chiqim maqsadlari mahsulot turiga (product_kind) qarab. Tur kiritilmagan
# (NULL) mahsulotlar uchun eski profil bayroqlari ishlatiladi.
KIND_PURPOSES = {
    "RAW_MATERIAL": ("PRODUCTION", "SALE", "TRANSFER"),
    "SEMI_FINISHED": ("PRODUCTION", "SALE", "TRANSFER"),
    "FINISHED_GOOD": ("SALE", "TRANSFER"),
}


def _purposes_for(p: dict) -> list[str]:
    kind = (p.get("product_kind") or "").upper()
    if kind in KIND_PURPOSES:
        return list(KIND_PURPOSES[kind])
    out = []
    if p.get("can_be_used_in_production"):
        out.append("PRODUCTION")
    if p.get("can_be_sold"):
        out.append("SALE")
    out.append("TRANSFER")
    return out


def purpose_options(product_id: int) -> list[str]:
    """Chiqim maqsadlari: PRODUCTION / SALE / TRANSFER (tur bo'yicha, NULL → bayroqlar)."""
    p = product_profile(product_id)
    if not p or not p["active"]:
        return []
    return _purposes_for(p)


def outputs_for_component(component_id: int) -> list[dict]:
    with get_conn() as (_c, cur):
        cur.execute("""SELECT p.id, p.name, lower(COALESCE(p.unit_type,'dona')) AS unit_type
                         FROM product_recipes r JOIN products p ON p.id = r.product_id
                        WHERE r.component_product_id=%s AND p.active ORDER BY p.name""", (component_id,))
        return cur.fetchall()


def _stock_check(cur, output_id: int) -> tuple[list[dict], Decimal, str]:
    cur.execute("SELECT lower(COALESCE(unit_type,'dona')) u FROM products WHERE id=%s", (output_id,))
    unit = cur.fetchone()["u"]
    cur.execute("""SELECT warehouse_id, warehouse_name, location_type, quantity, weight_kg
                     FROM stock_by_location
                    WHERE product_id=%s AND location_type <> 'vehicle'
                      AND upper(btrim(warehouse_name)) NOT IN %s
                    ORDER BY warehouse_name""", (output_id, protected_names(cur)))
    rows = [{"warehouse_id": int(r["warehouse_id"]), "warehouse": r["warehouse_name"],
             "location_type": r["location_type"], "quantity": str(r["quantity"]),
             "weight_kg": str(r["weight_kg"])} for r in cur.fetchall()]
    total = sum((_d(r["weight_kg"] if unit == "kg" else r["quantity"]) for r in rows), Decimal(0))
    return rows, total, unit


def stock_check(output_id: int) -> dict:
    """Retseptdan OLDIN: tayyor mahsulot qayerda qancha (DM-001 mashina va C-08 hisobga olinmaydi)."""
    with get_conn() as (_c, cur):
        rows, total, unit = _stock_check(cur, output_id)
    return {"rows": rows, "total": total, "unit": unit}


def recipe_for(output_id: int) -> list[dict]:
    with get_conn() as (_c, cur):
        cur.execute("""SELECT r.component_product_id, c.name, r.qty_per_unit, r.unit
                         FROM product_recipes r JOIN products c ON c.id = r.component_product_id
                        WHERE r.product_id=%s ORDER BY c.name""", (output_id,))
        return cur.fetchall()


def lines_with_workers() -> list[dict]:
    with get_conn() as (_c, cur):
        cur.execute("""SELECT pl.id, pl.name, w.id AS department_warehouse_id,
                              array_agg(DISTINCT plw.worker_name ORDER BY plw.worker_name) AS workers
                         FROM production_lines pl
                         JOIN production_line_workers plw ON plw.line_id = pl.id
                         JOIN warehouses w ON w.kind='department' AND w.production_line_id = pl.id AND w.active
                        GROUP BY pl.id, pl.name, w.id ORDER BY pl.name""")
        return cur.fetchall()


# ── topshiriq ────────────────────────────────────────────────────────────────
def _existing_order(cur, key: str) -> dict | None:
    cur.execute("SELECT * FROM production_orders WHERE idempotency_key=%s", (key,))
    return cur.fetchone()


def _validate_pair(cur, component_id: int, output_id: int, source_wh: int) -> None:
    cur.execute("""SELECT active, can_be_used_in_production, can_be_sold, product_kind
                     FROM products WHERE id=%s""", (component_id,))
    c = cur.fetchone()
    if not c or not c["active"] or "PRODUCTION" not in _purposes_for(c):
        raise LedgerError("NOT_ALLOWED", "Bu mahsulot ishlab chiqarishga berilmaydi (profil ruxsati yo‘q)")
    cur.execute("""SELECT 1 FROM product_recipes r JOIN products p ON p.id=r.product_id
                    WHERE r.product_id=%s AND r.component_product_id=%s AND p.active""", (output_id, component_id))
    if not cur.fetchone():
        raise LedgerError("NO_RECIPE", "Tanlangan mahsulot retseptida bu xomashyo yo‘q")
    cur.execute("SELECT name, location_type, kind, active FROM warehouses WHERE id=%s", (source_wh,))
    w = cur.fetchone()
    if not w or not w["active"] or w["kind"] == "department" or _restricted(cur, w):
        raise LedgerError("RESTRICTED_LOCATION", "Bu joydan ishlab chiqarishga chiqim qilinmaydi")


def cancel_production_order(*, component_id: int, output_id: int, source_wh: int,
                            idempotency_key: str, created_by: str) -> dict:
    """JARAYONNI TO'XTATISH: topshiriq CANCELLED, ombor yozuvi yo'q."""
    with get_conn() as (_c, cur):
        cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"porder:{idempotency_key}",))
        prev = _existing_order(cur, idempotency_key)
        if prev:
            return {**prev, "replayed": True}
        _validate_pair(cur, component_id, output_id, source_wh)
        rows, total, _u = _stock_check(cur, output_id)
        cur.execute("""INSERT INTO production_orders
                         (output_product_id, component_product_id, source_warehouse_id, status, stock_check,
                          existing_stock_total, idempotency_key, created_by, cancelled_at)
                       VALUES (%s,%s,%s,'CANCELLED',%s::jsonb,%s,%s,%s,NOW()) RETURNING *""",
                    (output_id, component_id, source_wh, json.dumps(rows), total, idempotency_key, created_by))
        order = cur.fetchone()
        cur.execute("""INSERT INTO audit_logs (table_name, action, record_id, changed_by, new_data)
                       VALUES ('production_orders','PRODUCTION_ORDER_CANCELLED',%s,%s,%s::jsonb)""",
                    (str(order["id"]), created_by, json.dumps({"stock_total": str(total)})))
        return {**order, "replayed": False}


def issue_to_production(*, component_id: int, output_id: int, source_wh: int, line_id: int,
                        weight_kg=0, bags: int = 0, quantity=0, reason_code: str | None,
                        note: str | None, idempotency_key: str, created_by: str,
                        _fail_after_move: bool = False) -> dict:
    """ISHLAB CHIQARISHGA BERISH — bitta tranzaksiya: topshiriq ISSUED + TRANSFER konteyner → bo'lim."""
    note = (note or "").strip() or None
    if reason_code is not None and reason_code not in REASON_CODES:
        raise LedgerError("REASON", "Noma’lum sabab")
    if reason_code == "OTHER" and not note:
        raise LedgerError("REASON_NOTE", "«Boshqa sabab» uchun izoh majburiy")
    with get_conn() as (_c, cur):
        cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"porder:{idempotency_key}",))
        prev = _existing_order(cur, idempotency_key)
        if prev:
            return {**prev, "replayed": True}
        _validate_pair(cur, component_id, output_id, source_wh)
        cur.execute("""SELECT w.id, array_agg(DISTINCT plw.worker_name ORDER BY plw.worker_name) AS workers
                         FROM warehouses w JOIN production_line_workers plw ON plw.line_id = w.production_line_id
                        WHERE w.kind='department' AND w.production_line_id=%s AND w.active
                        GROUP BY w.id""", (line_id,))
        dep = cur.fetchone()
        if not dep:
            raise LedgerError("LINE", "Bo‘limda xodim yo‘q yoki bo‘lim joyi topilmadi")
        rows, total, _u = _stock_check(cur, output_id)
        if total > 0 and reason_code is None:
            raise LedgerError("REASON_REQUIRED", "Mahsulot omborda bor — sabab majburiy")
        cur.execute("SELECT lower(COALESCE(unit_type,'dona')) u FROM products WHERE id=%s", (component_id,))
        cunit = cur.fetchone()["u"]
        if cunit == "kg":
            kg, qty = _d(weight_kg), _d(bags)
            if kg <= 0 or int(bags) < 0:
                raise LedgerError("AMOUNT", "kg musbat, qop soni 0 yoki musbat bo‘lsin")
        else:
            kg, qty = None, _d(quantity)
            if qty <= 0:
                raise LedgerError("AMOUNT", "Miqdor musbat bo‘lsin")
        cur.execute("""INSERT INTO production_orders
                         (output_product_id, component_product_id, source_warehouse_id, line_id,
                          department_warehouse_id, status, stock_check, existing_stock_total,
                          override_reason_code, override_note, workers_snapshot, idempotency_key,
                          created_by, issued_at)
                       VALUES (%s,%s,%s,%s,%s,'ISSUED',%s::jsonb,%s,%s,%s,%s::jsonb,%s,%s,NOW())
                       RETURNING *""",
                    (output_id, component_id, source_wh, line_id, dep["id"], json.dumps(rows), total,
                     reason_code if total > 0 else None, note if total > 0 else None,
                     json.dumps(list(dep["workers"])), idempotency_key, created_by))
        order = cur.fetchone()
        mid, _r = ledger_move(
            cur, product_id=component_id, movement_type="TRANSFER", from_wh=source_wh, to_wh=int(dep["id"]),
            quantity=qty, weight_kg=kg, idempotency_key=f"{idempotency_key}:issue", created_by=created_by,
            note=f"Ishlab chiqarishga: topshiriq #{order['id']}", reason="production_issue",
            production_order_id=int(order["id"]))
        if _fail_after_move:
            raise RuntimeError("test: sun'iy xato")
        cur.execute("SELECT quantity, COALESCE(weight_kg,0) w FROM stock_movements WHERE id=%s", (mid,))
        m = cur.fetchone()
        cur.execute("""INSERT INTO production_order_issues
                         (production_order_id, component_product_id, source_warehouse_id, department_warehouse_id,
                          weight_kg, bags, quantity, stock_movement_id)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s)""",
                    (order["id"], component_id, source_wh, dep["id"], m["w"],
                     int(bags) if cunit == "kg" else 0, m["quantity"] if cunit != "kg" else 0, mid))
        cur.execute("""INSERT INTO audit_logs (table_name, action, record_id, changed_by, new_data)
                       VALUES ('production_orders','PRODUCTION_ORDER_ISSUED',%s,%s,%s::jsonb)""",
                    (str(order["id"]), created_by,
                     json.dumps({"stock_movement_id": mid, "weight_kg": str(m["w"]), "quantity": str(m["quantity"]),
                                 "reason": reason_code, "line_id": line_id})))
        return {**order, "stock_movement_id": mid, "replayed": False}


# ── partiya: komponentlar bo'lim joyidan ─────────────────────────────────────
def recipe_amounts(product: str, recipe: list, quantity, weight_kg, base: Decimal, unit: str) -> list[Decimal]:
    """Har retsept qatori uchun sarf (recipe tartibida).

    Qismsiz (eski) yoki «Bir xil xomashyo» (single): miqdor × asos (kg yoki dona).
    Ustki (outer) + Ichki (inner) — owner qoidasi, 2026-12-10:
      ustki = 1 dona uchun miqdor × dona soni (qat'iy);
      ichki = partiya umumiy kg − ustki jami (vazn farqi faqat ichki qismga tushadi).
    Ichki bir nechta bo'lsa qoldiq ularning miqdoriga proporsional bo'linadi.
    Umumiy kg ustkidan kam bo'lsa partiya rad etiladi (minus sarf yo'q)."""
    parts = [r.get("part") for r in recipe]
    if not any(pt in ("outer", "inner") for pt in parts):
        if base <= 0:
            raise LedgerError("AMOUNT", f"{product}: retsept bo‘yicha sarf uchun {unit} kiritilmagan")
        return [_d(r["qty_per_unit"]) * base for r in recipe]
    qty, kg = _d(quantity), _d(weight_kg)
    if qty <= 0 or kg <= 0:
        raise LedgerError("AMOUNT", f"{product}: ustki/ichki retsept uchun dona soni va umumiy kg kiritilishi shart")
    outer = [_d(r["qty_per_unit"]) * qty if pt == "outer" else Decimal(0) for r, pt in zip(recipe, parts)]
    outer_total = sum(outer, Decimal(0))
    rest = kg - outer_total
    if rest < -EPS:
        raise LedgerError("AMOUNT", f"{product}: umumiy {kg.normalize():f} kg ustki qismdan "
                                    f"({outer_total.normalize():f} kg) kam — vaznni tekshiring")
    rest = max(rest, Decimal(0))
    inner_w = [_d(r["qty_per_unit"]) if pt == "inner" else Decimal(0) for r, pt in zip(recipe, parts)]
    w_total = sum(inner_w, Decimal(0))
    out = []
    for o, w in zip(outer, inner_w):
        out.append(o if w == 0 else (rest * w / w_total).quantize(Decimal("0.0001")))
    return out


def batch_consumption_plan(cur, items: list[dict], line_for_item: list[int | None]) -> list[dict]:
    """Retsept × (kg mahsulot yoki maoshi kg dagi dona mahsulot → kiritilgan kg; qolgan dona → dona soni).

    Shlanka CF kabi dona sotiladigan, lekin kg bilan kiritiladigan (rate_type='kg') mahsulotda retsept
    1 kg mahsulotga yoziladi — sarf partiyada kiritilgan umumiy kg dan hisoblanadi.
    Bo'lim yetmasa DepartmentStockError."""
    need: dict[tuple[int, int], dict] = {}
    for idx, it in enumerate(items):
        # #290: alias nom ham katalog ID ga (asosiy nom bilan bir xil retsept/sarf).
        pid = resolve_product_id(cur, it["product"])
        cur.execute("""SELECT id, lower(COALESCE(unit_type,'dona')) u, lower(COALESCE(rate_type,'')) rt
                         FROM products WHERE id=%s""", (pid,))
        p = cur.fetchone() if pid is not None else None
        if not p:
            raise LedgerError("PRODUCT", f"{it['product']} katalogda yo‘q")
        by_kg = p["u"] == "kg" or p["rt"] == "kg"
        base = _d(it.get("weight_kg")) if by_kg else _d(it.get("quantity"))
        cur.execute("""SELECT r.component_product_id, c.name, r.qty_per_unit, r.unit,
                              to_jsonb(r)->>'part' AS part
                         FROM product_recipes r JOIN products c ON c.id=r.component_product_id
                        WHERE r.product_id=%s ORDER BY r.component_product_id""", (p["id"],))
        recipe = cur.fetchall()
        if not recipe:
            continue
        amounts = recipe_amounts(it["product"], recipe, it.get("quantity"), it.get("weight_kg"), base, p["u"])
        line_id = line_for_item[idx]
        cur.execute("SELECT id FROM warehouses WHERE kind='department' AND production_line_id=%s", (line_id,))
        dep = cur.fetchone() if line_id is not None else None
        if not dep:
            raise LedgerError("LINE", f"{it['product']}: ishlab chiqaruvchi bo‘lim joyi topilmadi")
        for r, amt in zip(recipe, amounts):
            if amt <= 0:
                continue  # ichki qism aynan 0 chiqsa — sarf yozuvi yo'q
            key = (int(dep["id"]), int(r["component_product_id"]))
            e = need.setdefault(key, {"department": int(dep["id"]), "component_id": key[1], "name": r["name"],
                                      "unit": r["unit"], "amount": Decimal(0), "parts": []})
            e["amount"] += amt
            e["parts"].append((idx, amt))
    shortages = []
    for (dep_id, cid), e in sorted(need.items()):
        cur.execute("""SELECT COALESCE(SUM(quantity),0) q, COALESCE(SUM(weight_kg),0) w FROM inventory
                        WHERE warehouse_id=%s AND product_id=%s""", (dep_id, cid))
        have_row = cur.fetchone()
        have = _d(have_row["w"] if e["unit"] == "kg" else have_row["q"])
        if e["amount"] > have + EPS:
            shortages.append({"name": e["name"], "unit": e["unit"], "required": float(e["amount"]),
                              "available": float(have)})
    if shortages:
        raise DepartmentStockError(shortages)
    return list(need.values())


def apply_batch_consumption(cur, plan: list[dict], batch_code: str, worker: str) -> None:
    for e in plan:
        for idx, amt in e["parts"]:
            ledger_move(cur, product_id=e["component_id"], movement_type="OUT", from_wh=e["department"],
                        to_wh=None,
                        quantity=amt if e["unit"] != "kg" else 0,
                        weight_kg=amt if e["unit"] == "kg" else None,
                        idempotency_key=f"batch:{batch_code}:{idx}:{e['component_id']}", created_by=worker,
                        note=f"Partiya {batch_code}: retsept sarfi", reason="production_consume")
