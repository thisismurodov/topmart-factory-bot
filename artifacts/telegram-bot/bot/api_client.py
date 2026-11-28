"""Node API'ga umumiy HTTP so'rovlar (AI'dan tashqari endpointlar).

Bot inventarni to'g'ridan-to'g'ri o'zgartirmaydi — Node API orqali o'tadi, shunda
og'irlik (kg) halol qoladi va stock_movement log qilinadi.
"""
import json
import logging
import urllib.error
import urllib.request

from .config import (
    API_BASE_URL,
    AI_INTERNAL_KEY,
    VEHICLE_DISTRIBUTION_BOT_KEY,
    WAREHOUSE_BOT_KEY,
)

_log = logging.getLogger(__name__)


# ── Vehicle-distribution dedicated-key helpers ───────────────────────────────
# These endpoints authenticate with the dedicated x-vehicle-distribution-bot-key
# header — NEVER the AI_INTERNAL_KEY. All return (ok, data_or_error).

def _vehicle_headers() -> dict:
    headers = {"Content-Type": "application/json"}
    if VEHICLE_DISTRIBUTION_BOT_KEY:
        headers["x-vehicle-distribution-bot-key"] = VEHICLE_DISTRIBUTION_BOT_KEY
    return headers


def _vehicle_request(
    method: str,
    path: str,
    payload: dict | None = None,
) -> tuple[bool, object]:
    """Dedicated-key HTTP call to a vehicle-distribution endpoint.

    Returns (True, parsed_json) on success, (False, error_message) otherwise.
    """
    if not API_BASE_URL:
        return False, "API_BASE_URL o'rnatilmagan"
    if not VEHICLE_DISTRIBUTION_BOT_KEY:
        return False, "VEHICLE_DISTRIBUTION_BOT_KEY o'rnatilmagan"

    url = API_BASE_URL.rstrip("/") + path
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url, data=data, headers=_vehicle_headers(), method=method
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode("utf-8")
            return True, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read().decode("utf-8"))
            return False, body.get("error") or f"HTTP {exc.code}"
        except Exception:
            return False, f"HTTP {exc.code}"
    except Exception as exc:
        _log.warning("vehicle %s %s so'rovida xato: %s", method, path, exc)
        return False, str(exc)


def vehicle_get(path: str) -> tuple[bool, object]:
    """Generic dedicated-key GET to a vehicle-distribution endpoint."""
    return _vehicle_request("GET", path)


def vehicle_post(path: str, payload: dict | None = None) -> tuple[bool, object]:
    """Generic dedicated-key POST to a vehicle-distribution endpoint."""
    return _vehicle_request("POST", path, payload)


def _internal_request(
    method: str, path: str, payload: dict | None = None, chat_id: int | None = None,
) -> tuple[bool, object]:
    if not API_BASE_URL:
        return False, "API_BASE_URL o'rnatilmagan"
    if not AI_INTERNAL_KEY:
        return False, "AI_INTERNAL_KEY o'rnatilmagan"
    headers = {
        "Content-Type": "application/json",
        "x-internal-key": AI_INTERNAL_KEY,
    }
    if chat_id is not None:
        headers["x-telegram-chat-id"] = str(int(chat_id))
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        API_BASE_URL.rstrip("/") + path, data=data, headers=headers, method=method
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode("utf-8")
            return True, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read().decode("utf-8"))
            return False, body.get("error") or f"HTTP {exc.code}"
        except Exception:
            return False, f"HTTP {exc.code}"
    except Exception as exc:
        _log.warning("internal %s %s so'rovida xato: %s", method, path, exc)
        return False, str(exc)


def _warehouse_request(
    method: str, path: str, payload: dict | None = None, chat_id: int | None = None,
) -> tuple[bool, object]:
    ok, body, _status = _warehouse_request_ex(method, path, payload, chat_id)
    return ok, body


def _warehouse_request_ex(
    method: str, path: str, payload: dict | None = None, chat_id: int | None = None,
) -> tuple[bool, object, int | None]:
    """(ok, javob yoki xato matni, HTTP status). status=None — tarmoq/timeout:
    server yozgan-yozmagani NOMA'LUM, qayta urinishda o'sha kalit ishlatilsin."""
    if not API_BASE_URL:
        return False, "API_BASE_URL o'rnatilmagan", 0
    if not WAREHOUSE_BOT_KEY:
        return False, "WAREHOUSE_BOT_KEY o'rnatilmagan", 0
    headers = {
        "Content-Type": "application/json",
        "x-warehouse-bot-key": WAREHOUSE_BOT_KEY,
    }
    if chat_id is not None:
        headers["x-telegram-chat-id"] = str(int(chat_id))
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        API_BASE_URL.rstrip("/") + path, data=data, headers=headers, method=method
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode("utf-8")
            return True, json.loads(raw) if raw else {}, getattr(resp, "status", 200)
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read().decode("utf-8"))
            return False, body.get("error") or f"HTTP {exc.code}", exc.code
        except Exception:
            return False, f"HTTP {exc.code}", exc.code
    except Exception as exc:
        _log.warning("warehouse %s %s so'rovida xato: %s", method, path, exc)
        return False, str(exc), None


def is_definite_reject(status: int | None) -> bool:
    """Savdo/to'lov aniq YOZILMAGANini isbotlaydigan javoblar.

    Faqat yozuvchi idempotentlik tekshiruvidan keyin (yoki bir xil so'rov uchun doim bir xil)
    qaytaradigan xatolar: 400 (so'rov noto'g'ri), 404, 409, 422; 0 — so'rov umuman yuborilmagan.
    401/403/429/503 va 5xx yozuvchigacha qaytadi: asl so'rov (oldingi urinish) yozilgan
    bo'lishi mumkin — natija NOMA'LUM, kalit saqlanadi."""
    return status in (0, 400, 404, 409, 422)


def create_sale(payload: dict, chat_id: int) -> tuple[bool, object, int | None]:
    """Savdo — yagona savdo yozuvchisi (API saleWriter; Mini App bilan bir xil).
    payload: {operationKey, customerId, items:[{productId, quantity}], paymentType, paidAmount?, note?}"""
    return _warehouse_request_ex("POST", "/ombor-bot/sales", payload, chat_id=chat_id)


def add_sale_payment(sale_id: int, amount: str, operation_key: str, chat_id: int,
                     note: str = "Bot orqali to'lov") -> tuple[bool, object, int | None]:
    """Nasiya to'lovi — yagona yozuvchi (bot add_debt_payment qoidalari serverda)."""
    return _warehouse_request_ex("POST", f"/ombor-bot/sales/{int(sale_id)}/payments", {
        "amount": amount, "operationKey": operation_key, "note": note,
    }, chat_id=chat_id)


def list_external_purchase_products(chat_id: int) -> tuple[bool, object]:
    return _warehouse_request("GET", "/topmart/external-products", chat_id=chat_id)


def receive_external_purchase(
    product_id: int,
    supplier: str,
    quantity: int,
    total_weight_kg: str | float,
    total_cost: str | float,
    receipt_reference: str,
    chat_id: int,
) -> tuple[bool, object]:
    return _warehouse_request("POST", "/topmart/external-purchases", {
        "productId": product_id,
        "supplier": supplier,
        "quantity": quantity,
        "totalWeightKg": total_weight_kg,
        "totalCost": total_cost,
        "receiptReference": receipt_reference,
    }, chat_id=chat_id)


def record_warehouse_movement(payload: dict, chat_id: int | None = None) -> tuple[bool, object]:
    """Kirim/chiqim/o'tkazish — yagona ombor yozuvchisi (API ledgerMove; Mini App bilan bir xil)."""
    return _warehouse_request("POST", "/ombor-bot/movements", payload, chat_id=chat_id)


def list_vehicle_handoffs() -> tuple[bool, object]:
    """List persisted DM-001 handoffs."""
    return vehicle_get("/vehicle-distribution/handoffs")


def get_vehicle_handoff(handoff_id: int) -> tuple[bool, object]:
    """Fetch one persisted handoff and its item snapshots."""
    return vehicle_get(f"/vehicle-distribution/handoffs/{int(handoff_id)}")


def create_vehicle_handoff(
    source_warehouse_id: int,
    items: list[dict],
    operation_key: str,
    notes: str | None = None,
) -> tuple[bool, object]:
    """Create ONE idempotent prepared handoff carrying the whole cart.

    `items` rows use bot-side keys: {mahsulot_id, quantity, weight} — mapped
    here to the API contract {mahsulotId, quantity, totalWeightKg}."""
    payload = {
        "sourceWarehouseId": int(source_warehouse_id),
        "items": [{
            "mahsulotId": int(it["mahsulot_id"]),
            "quantity": int(it["quantity"]),
            "totalWeightKg": float(it["weight"]),
            **({"measuredPackages": True} if it.get("measured_packages") else {}),
        } for it in items],
        "operationKey": operation_key,
    }
    if notes:
        payload["notes"] = notes
    return vehicle_post("/vehicle-distribution/handoffs", payload)


def mark_handoff_handed_over(handoff_id: int) -> tuple[bool, object]:
    return vehicle_post(
        f"/vehicle-distribution/handoffs/{int(handoff_id)}/handed-over", {}
    )


def list_vehicle_replenishment_requests() -> tuple[bool, object]:
    """F11: avto to'ldirish so'rovlari ro'yxati (omborchi tasdig'i uchun)."""
    return vehicle_get("/vehicle-distribution/pilot/replenishment-requests")


def approve_vehicle_replenishment_request(request_id: int) -> tuple[bool, object]:
    """F11: so'rovni omborchi tomonidan tasdiqlash.

    Server so'rovni approved qiladi va yuklash topshirig'ini (handoff) o'zi
    yaratadi — keyingi qadam odatdagi '📋 Mavjud topshirishlar' oqimi."""
    return vehicle_post(
        f"/vehicle-distribution/pilot/replenishment-requests/{int(request_id)}/approve",
        {},
    )


def mark_handoff_stock_transferred(handoff_id: int) -> tuple[bool, object]:
    return vehicle_post(
        f"/vehicle-distribution/handoffs/{int(handoff_id)}/stock-transferred", {}
    )


def prepare_handoff_labels(
    handoff_id: int, operation_key: str
) -> tuple[bool, object]:
    """POST /vehicle-distribution/handoffs/:id/labels/prepare — idempotent."""
    return vehicle_post(
        f"/vehicle-distribution/handoffs/{int(handoff_id)}/labels/prepare",
        {"operationKey": operation_key},
    )


def get_handoff_labels(handoff_id: int) -> tuple[bool, object]:
    """GET /vehicle-distribution/handoffs/:id/labels — printable payload."""
    return vehicle_get(
        f"/vehicle-distribution/handoffs/{int(handoff_id)}/labels"
    )


def confirm_handoff_labels_printed(
    handoff_id: int, operation_key: str
) -> tuple[bool, object]:
    """POST /vehicle-distribution/handoffs/:id/confirm-labels-printed."""
    return vehicle_post(
        f"/vehicle-distribution/handoffs/{int(handoff_id)}/confirm-labels-printed",
        {"operationKey": operation_key},
    )


def adjust_inventory(
    warehouse_id: int,
    product: str,
    qty: float,
    weight_kg: float | None = None,
    note: str = "",
    operator: str | None = None,
    chat_id: int | None = None,
    expected_weight_kg: float | None = None,
) -> tuple[bool, str | None]:
    """POST /ombor/adjust — konteyner liniyasining miqdor (va kg) ni to'g'rilaydi.

    Yangi qiymatlar absolyut (ustiga emas). kg-mahsulotlar uchun weight_kg majburiy.
    `operator` — tuzatishni bajargan Telegram operatori (audit uchun created_by'ga
    yoziladi; aks holda "bot" qoladi).
    Muvaffaqiyatda (True, None), aks holda (False, xato matni) qaytaradi.
    """
    if not API_BASE_URL:
        return False, "API_BASE_URL o'rnatilmagan"

    url = API_BASE_URL.rstrip("/") + "/ombor/adjust"
    payload: dict = {"warehouseId": warehouse_id, "product": product, "qty": qty}
    if weight_kg is not None:
        payload["weightKg"] = weight_kg
    if note:
        payload["note"] = note
    if operator:
        payload["operator"] = operator
    if chat_id is not None:
        if expected_weight_kg is not None:
            payload["expectedWeightKg"] = expected_weight_kg
        ok, result = _warehouse_request("POST", "/ombor/adjust", payload, chat_id=chat_id)
        return ok, None if ok else str(result)

    data = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if AI_INTERNAL_KEY:
        headers["x-internal-key"] = AI_INTERNAL_KEY

    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30):
            return True, None
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read().decode("utf-8"))
            return False, body.get("error") or f"HTTP {exc.code}"
        except Exception:
            return False, f"HTTP {exc.code}"
    except Exception as exc:
        _log.warning("adjust_inventory so'rovida xato: %s", exc)
        return False, str(exc)


def adjust_raw_material(
    material_id: int,
    stock: float,
    note: str = "",
    operator: str | None = None,
) -> tuple[bool, str | None]:
    """POST /ombor/raw-adjust — xom ashyo zahirasini ABSOLYUT qiymatga to'g'rilaydi.

    Yangi qiymat ustiga emas, to'g'ridan-to'g'ri o'rnatiladi; API delta'ni IN/OUT
    sifatida log qiladi. `operator` — tuzatishni bajargan Telegram operatori
    (audit uchun created_by'ga yoziladi; aks holda "bot" qoladi).
    Muvaffaqiyatda (True, None), aks holda (False, xato).
    """
    if not API_BASE_URL:
        return False, "API_BASE_URL o'rnatilmagan"

    url = API_BASE_URL.rstrip("/") + "/ombor/raw-adjust"
    payload: dict = {"materialId": material_id, "stock": stock}
    if note:
        payload["note"] = note
    if operator:
        payload["operator"] = operator

    data = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if AI_INTERNAL_KEY:
        headers["x-internal-key"] = AI_INTERNAL_KEY

    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30):
            return True, None
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read().decode("utf-8"))
            return False, body.get("error") or f"HTTP {exc.code}"
        except Exception:
            return False, f"HTTP {exc.code}"
    except Exception as exc:
        _log.warning("adjust_raw_material so'rovida xato: %s", exc)
        return False, str(exc)
