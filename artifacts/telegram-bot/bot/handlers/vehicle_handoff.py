"""Admin-only Telegram flow for the frozen DM-001 vehicle handoff pilot.

Multi-item cart flow: the operator picks a source warehouse once, then adds
product+measured weight+package count lines ("Yana tovar qo‘shish"), and only
"Tugatish" creates ONE handoff carrying the whole cart. The review screen and
the success message show per-line and total sums priced with the savdo bot
catalog (distribution.mahsulotlar.narx).

Durable drafts: every cart change is also saved server-side as the operator's
draft (distribution.vehicle_handoff_drafts via the API), so a bot restart,
/start or a cleared session never loses a half-built cart. Drafts are
stock-neutral; the handoff is created with the draft's server-issued
operationKey, so repeated finalization replays the same handoff. Legacy
package-as-piece rows are only listed for manual re-entry, never converted.
"""
import hashlib
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import (
    CallbackQueryHandler, ContextTypes, ConversationHandler, MessageHandler, filters,
)

from ..api_client import (
    approve_vehicle_replenishment_request, confirm_handoff_labels_printed,
    create_vehicle_handoff, discard_vehicle_handoff_draft,
    finalize_vehicle_handoff_draft, get_handoff_labels, get_vehicle_handoff,
    get_vehicle_handoff_draft, list_vehicle_handoffs,
    list_vehicle_replenishment_requests, mark_handoff_handed_over,
    mark_handoff_stock_transferred, prepare_handoff_labels,
    save_vehicle_handoff_draft,
)
from ..database import (
    get_mahsulot_prices, get_user_role, get_vehicle_handoff_hidden_products,
    get_vehicle_handoff_products, get_vehicle_handoff_source_warehouses,
)
from ..keyboards import admin_reply_keyboard, omborchi_reply_keyboard
from ..vehicle_label_pdf import build_batch_session_pdf
from ..receipt_load_weight import LoadPlan, get_receipt_load_plan
from ..confirmed_count_lot import applies as uses_confirmed_count

(MENU, SOURCE, PRODUCT, QUANTITY, WEIGHT, CART, REVIEW, EXISTING, WARNING) = range(9)
ENTRY_TEXT = "🚚 Mashinani to‘ldirish"
MAX_REASON_NAMES = 8


def _admin(user_id: int) -> bool:
    row = get_user_role(user_id)
    return bool(row and row["role"] in ("admin", "omborchi"))


def _reply_keyboard(user_id: int):
    row = get_user_role(user_id)
    return omborchi_reply_keyboard() if row and row["role"] == "omborchi" else admin_reply_keyboard()


def _token(update: Update) -> str:
    raw = f"{update.effective_chat.id}:{update.update_id}"
    return hashlib.sha256(raw.encode()).hexdigest()[:12]


def _operation(kind: str, handoff_id: int | None, token: str) -> str:
    target = str(handoff_id) if handoff_id is not None else token
    return f"telegram-factory:{kind}:{target}"


def _buttons(rows):
    return InlineKeyboardMarkup(rows)


def _dec(value) -> Decimal:
    """Money-safe coercion: Decimal stays Decimal; float/int go through str."""
    return value if isinstance(value, Decimal) else Decimal(str(value))


def _money(value) -> str:
    whole = _dec(value).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    return f"{int(whole):,}".replace(",", " ") + " so‘m"


def _hidden_lines(title: str, rows: list[dict], key: str) -> str:
    """Compact grouped 'reason: name, name…' block for hidden entries."""
    if not rows:
        return ""
    groups: dict[str, list[str]] = {}
    for r in rows:
        groups.setdefault(r["reason"], []).append(r[key])
    lines = [f"\n\n🚫 {title}:"]
    for reason, names in groups.items():
        shown = ", ".join(names[:MAX_REASON_NAMES])
        extra = f" …(+{len(names) - MAX_REASON_NAMES})" if len(names) > MAX_REASON_NAMES else ""
        lines.append(f"• {reason}: {shown}{extra}")
    return "\n".join(lines)


def _cart_totals(cart: list[dict], prices: dict | None) -> tuple[int, float, Decimal, list[str]]:
    total_qty = sum(int(it["quantity"]) for it in cart)
    total_kg = sum(float(it["weight"]) for it in cart)
    total_sum = Decimal("0")
    missing: list[str] = []
    for it in cart:
        narx = (prices or {}).get(int(it["mahsulot_id"]))
        if narx is None or _dec(narx) <= 0:
            missing.append(it["name"])
        else:
            total_sum += _dec(narx) * (_dec(it["weight"]) if it.get("unit_type") == "kg" else int(it["quantity"]))
    return total_qty, total_kg, total_sum, missing


MEASURED_SOURCE = "Tarozida o‘lchangan jami kg ÷ qadoq soni"
UNCHECKED_SOURCE = "tugatishda qayta tekshiriladi"


def _source_line(it: dict) -> str:
    """Where this row's kg came from; display only, never changes the row."""
    if it.get("unit_type") == "kg" or it.get("measured_packages"):
        source = MEASURED_SOURCE
    else:
        source = it.get("weight_source") or UNCHECKED_SOURCE
    return f"   ↳ Vazn manbasi: {source}"


# ── Durable server-side draft ───────────────────────────────────────────────

def _operator_ref(user_id: int) -> str:
    return f"tg-{int(user_id)}"


def _is_legacy_row(it: dict) -> bool:
    """Old rows that stored a measured PACKAGE count on a piece product."""
    return bool(it.get("measured_packages")) and it.get("unit_type") != "kg"


def _to_api_item(it: dict) -> dict:
    return {
        "mahsulotId": int(it["mahsulot_id"]), "name": str(it["name"]),
        "quantity": int(it["quantity"]), "weightKg": float(it["weight"]),
        "piecesPerBox": int(it.get("pieces_per_box") or 1),
        "unitType": "kg" if it.get("unit_type") == "kg" else "dona",
        **({"measuredPackages": True} if it.get("measured_packages") else {}),
    }


def _to_api_recovered(it: dict) -> dict:
    return {
        "mahsulotId": int(it["mahsulot_id"]), "name": str(it["name"]),
        "quantity": int(it.get("quantity") or 0), "weightKg": float(it.get("weight") or 0),
        "unitType": it.get("unit_type"),
        "measuredPackages": bool(it.get("measured_packages")),
    }


def _from_api_item(d: dict) -> dict:
    item = {
        "mahsulot_id": int(d["mahsulotId"]), "name": d["name"],
        "quantity": int(d["quantity"]), "weight": float(d["weightKg"]),
        "pieces_per_box": int(d.get("piecesPerBox") or 1),
        "unit_type": "kg" if d.get("unitType") == "kg" else "dona",
    }
    if d.get("measuredPackages"):
        item["measured_packages"] = True
    return item


def _from_api_recovered(d: dict) -> dict:
    item = {
        "mahsulot_id": int(d["mahsulotId"]), "name": d["name"],
        "quantity": int(d.get("quantity") or 0), "weight": float(d.get("weightKg") or 0),
    }
    if d.get("unitType"):
        item["unit_type"] = d["unitType"]
    if d.get("measuredPackages"):
        item["measured_packages"] = True
    return item


def _split_legacy(state: dict) -> list[dict]:
    """Move legacy package-as-piece rows out of the cart, verbatim."""
    legacy = [it for it in state.get("cart") or [] if _is_legacy_row(it)]
    if legacy:
        state.setdefault("recovered_entries", []).extend(legacy)
        state["cart"] = [it for it in state["cart"] if not _is_legacy_row(it)]
    return legacy


def _state_from_draft(draft: dict, token: str) -> dict:
    wid = draft.get("sourceWarehouseId")
    state = {
        "token": token, "done": set(),
        "cart": [_from_api_item(d) for d in draft.get("items") or []],
        "recovered_entries": [_from_api_recovered(d) for d in draft.get("recoveredEntries") or []],
        "draft": {"revision": int(draft["revision"]),
                  "operation_key": draft.get("operationKey")},
    }
    if wid:
        state["warehouse"] = {"id": int(wid), "name": draft.get("sourceWarehouseName") or "?"}
    _split_legacy(state)
    return state


def _persist(user_id: int, state: dict) -> str:
    """Save the whole cart as this operator's draft. Returns a warning to show
    the operator ('' when saved). Never touches stock."""
    d = state.setdefault("draft", {"revision": 0, "operation_key": None})
    if not state.get("cart") and not state.get("recovered_entries") and not d.get("revision"):
        return ""
    items = [_to_api_item(it) for it in state.get("cart") or []]
    recovered = [_to_api_recovered(it) for it in state.get("recovered_entries") or []]
    ok, body, status = save_vehicle_handoff_draft(
        _operator_ref(user_id), int(d.get("revision") or 0), state.get("warehouse"),
        items, recovered,
    )
    if not ok and status == 409 and isinstance(body, dict):
        # An earlier save may have committed although its response was lost
        # (timeout). If the server already holds exactly this cart, adopt it.
        sd = body.get("draft") or {}
        w = state.get("warehouse") or {}
        if (sd and sd.get("items") == items and sd.get("recoveredEntries") == recovered
                and sd.get("sourceWarehouseId") == (int(w["id"]) if w.get("id") else None)):
            ok = True
    if ok and isinstance(body, dict):
        draft = body.get("draft") or {}
        d.update(revision=int(body.get("revision") or 0),
                 operation_key=draft.get("operationKey"), dirty=False, conflict=False)
        return ""
    d.update(dirty=True, operation_key=None, conflict=status == 409)
    if status == 409:
        if isinstance(body, dict) and body.get("finalizedHandoffId") and not body.get("draft"):
            return (f"\n\n⚠️ Bu savat allaqachon #{int(body['finalizedHandoffId'])} topshirish "
                    "sifatida yaratilgan. Menyuni qayta oching.")
        return ("\n\n⚠️ Savat boshqa joyda o‘zgargan, bu o‘zgarish saqlanmadi. "
                "«🚚 Mashinani to‘ldirish» ni qayta oching.")
    return ("\n\n⚠️ Savat serverga saqlanmadi. Bot qayta ishga tushsa, oxirgi "
            "o‘zgarish yo‘qolishi mumkin.")


def _draft_view(state: dict) -> tuple[str, InlineKeyboardMarkup]:
    cart = state.get("cart") or []
    w = state.get("warehouse") or {}
    lines = ["📝 *Saqlangan yuklash savati — DM-001*", f"🏬 {w.get('name', 'manba tanlanmagan')}", ""]
    for i, it in enumerate(cart, 1):
        unit = "qadoq" if it.get("unit_type") == "kg" else "dona"
        lines.append(f"{i}. {it['name']} — {int(it['quantity'])} {unit} / {float(it['weight']):g} kg")
    if cart:
        _, total_kg, _, _ = _cart_totals(cart, None)
        lines += ["", f"📦 Jami: {len(cart)} tovar · ⚖️ {total_kg:g} kg"]
    recovered = state.get("recovered_entries") or []
    if recovered:
        lines += ["", "♻️ Qayta kiritish kerak (avtomatik aylantirilmaydi):"]
        lines += [f"• {it['name']}: {float(it.get('weight') or 0):g} kg, {int(it.get('quantity') or 0)} qadoq"
                  for it in recovered]
    lines += ["", "ℹ️ Draft zaxirani o‘zgartirmaydi. Davom ettirasizmi?"]
    token = state["token"]
    return "\n".join(lines), _buttons([
        [InlineKeyboardButton("▶️ Davom ettirish", callback_data=f"vh:{token}:dcont")],
        [InlineKeyboardButton("🗑 Draftni o‘chirish", callback_data=f"vh:{token}:ddel")],
        [InlineKeyboardButton("📋 Mavjud topshirishlar", callback_data=f"vh:{token}:list")],
        [InlineKeyboardButton("📥 To‘ldirish so‘rovlari", callback_data=f"vh:{token}:repl")],
        [InlineKeyboardButton("❌ Yopish", callback_data=f"vh:{token}:cancel")],
    ])


def _has_draft_content(state: dict | None) -> bool:
    return bool(state and (state.get("cart") or state.get("recovered_entries")))


def _cart_view(state: dict) -> tuple[str, InlineKeyboardMarkup]:
    cart = state.get("cart") or []
    w = state.get("warehouse") or {}
    lines = [f"🧺 *Savat — DM-001* · 🏬 {w.get('name', '?')}", ""]
    for i, it in enumerate(cart, 1):
        unit = "qadoq" if it.get("unit_type") == "kg" else "dona"
        lines.append(f"{i}. {it['name']} — *{int(it['quantity'])} {unit}* / {float(it['weight']):g} kg")
        lines.append(_source_line(it))
    total_qty, total_kg, _, _ = _cart_totals(cart, None)
    lines += ["", f"📦 Jami: *{len(cart)} tovar* · ⚖️ {total_kg:g} kg"]
    token = state["token"]
    rows = [
        [InlineKeyboardButton("➕ Yana tovar qo‘shish", callback_data=f"vh:{token}:more")],
        [InlineKeyboardButton("✅ Tugatish", callback_data=f"vh:{token}:finish")],
    ]
    if cart:
        rows.append([InlineKeyboardButton("✏️ Tahrirlash (tovarni o‘chirish)", callback_data=f"vh:{token}:edit")])
    rows.append([InlineKeyboardButton("❌ Yopish (savat saqlanadi)", callback_data=f"vh:{token}:cancel")])
    return "\n".join(lines), _buttons(rows)


def _edit_view(state: dict) -> tuple[str, InlineKeyboardMarkup]:
    token = state["token"]
    rows = []
    for i, it in enumerate(state.get("cart") or []):
        unit = "qadoq" if it.get("unit_type") == "kg" else "dona"
        rows.append([InlineKeyboardButton(
            f"🗑 {i + 1}. {it['name']} — {int(it['quantity'])} {unit}",
            callback_data=f"vh:{token}:rm:{i}")])
    rows.append([InlineKeyboardButton("⬅️ Savatga qaytish", callback_data=f"vh:{token}:back")])
    return "✏️ *Savatni tahrirlash*\n\nO‘chiriladigan tovarni tanlang:", _buttons(rows)


def _review_view(state: dict) -> tuple[str, InlineKeyboardMarkup]:
    cart = state.get("cart") or []
    prices = state.get("prices") or {}
    w = state.get("warehouse") or {}
    lines = ["🔎 *Tekshiring — DM-001*", f"🏬 Manba: *{w.get('name', '?')}*", ""]
    for i, it in enumerate(cart, 1):
        qty = int(it["quantity"])
        narx = prices.get(int(it["mahsulot_id"]))
        if narx is None or narx <= 0:
            price_part = "narxi yo‘q"
        else:
            amount = _dec(it["weight"]) if it.get("unit_type") == "kg" else qty
            price_part = f"{_money(narx)} × {amount} = *{_money(_dec(narx) * amount)}*"
        unit = "qadoq" if it.get("unit_type") == "kg" else "dona"
        lines.append(f"{i}. {it['name']} — {qty} {unit} / {float(it['weight']):g} kg · {price_part}")
        lines.append(_source_line(it))
    total_qty, total_kg, total_sum, missing = _cart_totals(cart, prices)
    package_count = sum(
        (int(it["quantity"]) + int(it["pieces_per_box"]) - 1) // int(it["pieces_per_box"])
        for it in cart
        if int(it.get("pieces_per_box") or 0) > 0
    )
    lines += ["", f"📦 Jami: {len(cart)} tovar · ⚖️ {total_kg:g} kg",
              f"💰 *Jami summa (savdo narxlari): {_money(total_sum)}*"]
    if package_count:
        lines.append(f"🏷️ Kutilayotgan etiketka: *{package_count} ta*")
    if missing:
        lines.append(f"⚠️ Narxi yo‘q (jamiga kirmadi): {', '.join(missing)}")
    lines += ["", "Tasdiqlaysizmi?"]
    token = state["token"]
    return "\n".join(lines), _buttons([
        [InlineKeyboardButton("✅ Tayyorlash", callback_data=f"vh:{token}:create")],
        [InlineKeyboardButton("⬅️ Savatga qaytish", callback_data=f"vh:{token}:back")],
        [InlineKeyboardButton("❌ Bekor qilish", callback_data=f"vh:{token}:cancel")],
    ])


async def _reject(query, text="❌ Ruxsat yo‘q yoki tugma eskirgan."):
    await query.answer(text, show_alert=True)


async def start(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    if not _admin(update.effective_user.id):
        await update.message.reply_text("❌ Bu amal faqat admin uchun.")
        return ConversationHandler.END
    token = _token(update)
    user_id = update.effective_user.id
    local = context.user_data.get("vh")
    local_pending = _has_draft_content(local) and "create" not in (local.get("done") or set())
    ok, payload, _status = get_vehicle_handoff_draft(_operator_ref(user_id))
    notes: list[str] = []
    state = None
    server_rev = 0
    if ok and isinstance(payload, dict):
        server_rev = int(payload.get("revision") or 0)
        draft = payload.get("draft")
        local_rev = int(((local or {}).get("draft") or {}).get("revision") or 0)
        if draft and (draft.get("items") or draft.get("recoveredEntries")):
            state = _state_from_draft(draft, token)
        elif local_pending and local_rev == server_rev:
            # Cart that exists only in this bot's session (saved by an older
            # release, or its last save failed): move it to the server now.
            state = local
            state["token"] = token
            state["draft"] = {"revision": server_rev, "operation_key": None}
            _split_legacy(state)
            warn = _persist(user_id, state)
            if warn:
                notes.append(warn.strip())
        elif payload.get("finalizedHandoffId") and local_pending:
            notes.append(f"ℹ️ Oldingi savat #{int(payload['finalizedHandoffId'])} "
                         "topshirish sifatida allaqachon yaratilgan.")
    elif local_pending:
        state = local
        _split_legacy(state)
        notes.append("⚠️ Server bilan aloqa yo‘q — savat faqat shu sessiyadan tiklandi.")
    if state is not None:
        if _has_draft_content(state):
            state["done"] = set()
            state["token"] = token
            context.user_data["vh"] = state
            text, markup = _draft_view(state)
            prefix = ("\n".join(notes) + "\n\n") if notes else ""
            await update.message.reply_text(prefix + text, parse_mode="Markdown", reply_markup=markup)
            return MENU
    context.user_data["vh"] = {"token": token, "done": set(), "cart": [],
                               "draft": {"revision": server_rev, "operation_key": None}}
    prefix = ("\n".join(notes) + "\n\n") if notes else ""
    await update.message.reply_text(
        prefix + "🚚 *DM-001 mashinasi*\n\nAmalni tanlang:",
        parse_mode="Markdown",
        reply_markup=_buttons([
            [InlineKeyboardButton("➕ Yangi yuklash", callback_data=f"vh:{token}:new")],
            [InlineKeyboardButton("📋 Mavjud topshirishlar", callback_data=f"vh:{token}:list")],
            [InlineKeyboardButton("📥 To‘ldirish so‘rovlari", callback_data=f"vh:{token}:repl")],
            [InlineKeyboardButton("❌ Bekor qilish", callback_data=f"vh:{token}:cancel")],
        ]),
    )
    return MENU


def _valid(query, context, parts: int = 3) -> tuple[dict | None, list[str]]:
    data = query.data.split(":")
    state = context.user_data.get("vh")
    if (len(data) < parts or not state or data[0] != "vh"
            or data[1] != state.get("token") or not _admin(query.from_user.id)):
        return None, data
    return state, data


async def menu_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    state, data = _valid(q, context)
    if not state:
        await _reject(q)
        return MENU
    await q.answer()
    if data[2] == "cancel":
        if _has_draft_content(state) and "create" not in state.get("done", set()):
            await q.edit_message_text(
                "❌ Yopildi. Savat draft sifatida saqlangan — «🚚 Mashinani to‘ldirish» "
                "orqali davom ettirasiz yoki o‘chirasiz.")
        else:
            context.user_data.pop("vh", None)
            await q.edit_message_text("❌ Bekor qilindi.")
        await q.message.reply_text("Asosiy menyu:", reply_markup=_reply_keyboard(q.from_user.id))
        return ConversationHandler.END
    if data[2] in ("dcont", "ddel", "ddelok", "dview"):
        return await _draft_action(q, context, state, data[2])
    if data[2] == "list":
        return await _show_handoffs(q, context)
    if data[2] == "repl":
        return await _show_replenishment_requests(q, context)
    if data[2] == "rp":
        return await _show_replenishment_detail(q, context, data)
    if data[2] == "rok":
        return await _approve_replenishment(q, context, data)
    if data[2] != "new":
        await _reject(q)
        return MENU
    warehouses = [
        w for w in get_vehicle_handoff_source_warehouses()
        if str(w.get("name") or "").strip().upper() == "C-03"
    ]
    eligible = [w for w in warehouses if w["eligible"]]
    hidden = [w for w in warehouses if not w["eligible"]]
    hidden_note = _hidden_lines("Tanlab bo‘lmaydiganlar", hidden, "name")
    if not eligible:
        await q.edit_message_text(
            "❌ C-03 omborida yuklash mumkin bo‘lgan qoldiq yo‘q." + hidden_note
        )
        return ConversationHandler.END
    state["warehouses"] = {str(w["id"]): w for w in eligible}
    if not state.get("cart"):
        state["cart"] = []
    rows = [[InlineKeyboardButton(w["name"], callback_data=f"vh:{state['token']}:src:{w['id']}")]
            for w in eligible]
    rows.append([InlineKeyboardButton("❌ Bekor qilish", callback_data=f"vh:{state['token']}:cancel")])
    await q.edit_message_text(
        "🏬 *Manba omborni tanlang:*" + hidden_note,
        parse_mode="Markdown", reply_markup=_buttons(rows),
    )
    return SOURCE


async def _draft_action(q, context, state: dict, action: str) -> int:
    """View / continue / confirm-delete the operator's saved draft."""
    token = state["token"]
    if action == "dview":
        text, markup = _draft_view(state)
        await q.edit_message_text(text, parse_mode="Markdown", reply_markup=markup)
        return MENU
    if action == "dcont":
        if state.get("cart") and state.get("warehouse"):
            text, markup = _cart_view(state)
            await q.edit_message_text(text, parse_mode="Markdown", reply_markup=markup)
            return CART
        if state.get("warehouse"):
            return await _show_products(q, state)
        await q.edit_message_text(
            "Manba ombor tanlanmagan. «➕ Yangi yuklash» orqali C-03 ni tanlang:",
            reply_markup=_buttons([[InlineKeyboardButton("➕ Yangi yuklash", callback_data=f"vh:{token}:new")]]))
        return MENU
    if action == "ddel":
        await q.edit_message_text(
            "🗑 *Draftni o‘chirasizmi?*\n\nSavatdagi barcha tovarlar va qayta kiritish "
            "ro‘yxati o‘chadi. Zaxira o‘zgarmaydi. Bu amalni qaytarib bo‘lmaydi.",
            parse_mode="Markdown",
            reply_markup=_buttons([
                [InlineKeyboardButton("✅ Ha, o‘chirish", callback_data=f"vh:{token}:ddelok")],
                [InlineKeyboardButton("⬅️ Yo‘q, qaytish", callback_data=f"vh:{token}:dview")],
            ]))
        return MENU
    # ddelok — explicit confirmation given
    d = state.get("draft") or {}
    rev = int(d.get("revision") or 0)
    if rev > 0:
        ok, body, status = discard_vehicle_handoff_draft(_operator_ref(q.from_user.id), rev)
        if not ok:
            if status == 409:
                await q.edit_message_text(
                    "⚠️ Draft boshqa joyda o‘zgargan yoki yakunlangan. «🚚 Mashinani "
                    "to‘ldirish» ni qayta oching.")
            else:
                await q.edit_message_text(
                    "❌ Draft o‘chirilmadi (server javob bermadi). Savat saqlanib qoldi, "
                    "keyinroq qayta urinib ko‘ring.")
            return ConversationHandler.END
    context.user_data.pop("vh", None)
    await q.edit_message_text("🗑 Draft o‘chirildi. Hech qanday zaxira o‘zgarmadi.")
    await q.message.reply_text("Asosiy menyu:", reply_markup=_reply_keyboard(q.from_user.id))
    return ConversationHandler.END


async def _show_products(q, state) -> int:
    """(Re)render the product selector for the chosen warehouse, excluding
    products already in the cart and listing hidden products with reasons."""
    warehouse = state["warehouse"]
    products = get_vehicle_handoff_products(int(warehouse["id"]))
    in_cart = {int(it["mahsulot_id"]) for it in state.get("cart") or []}
    available = [p for p in products if int(p["mahsulot_id"]) not in in_cart]
    hidden_note = _hidden_lines(
        "Ko‘rinmaydigan tovarlar", get_vehicle_handoff_hidden_products(int(warehouse["id"])), "name"
    )
    if not available:
        if state.get("cart"):
            text, markup = _cart_view(state)
            await q.edit_message_text(
                text + "\n\n⚠️ Qo‘shish uchun boshqa mos tovar qolmadi.",
                parse_mode="Markdown", reply_markup=markup,
            )
            return CART
        await q.edit_message_text(
            "❌ Bu omborda faol, moslangan va qoldiqli mahsulot yo‘q." + hidden_note
        )
        return ConversationHandler.END
    state["products"] = {str(i): p for i, p in enumerate(available)}
    rows = [[InlineKeyboardButton(
        (f"{p['name']} — {float(p.get('available_weight_kg', 0)):g} kg"
         if p.get("unit_type") == "kg" else f"{p['name']} — {float(p['available_quantity']):g} dona"),
        callback_data=f"vh:{state['token']}:prod:{i}",
    )] for i, p in enumerate(available)]
    rows.append([InlineKeyboardButton("❌ Bekor qilish", callback_data=f"vh:{state['token']}:cancel")])
    cart_line = f"\n🧺 Savatda: {len(in_cart)} tovar" if in_cart else ""
    await q.edit_message_text(
        f"🏬 *{warehouse['name']}*{cart_line}\n\n📦 Faol, moslangan mahsulotni tanlang:"
        + hidden_note,
        parse_mode="Markdown", reply_markup=_buttons(rows),
    )
    return PRODUCT


async def choose_source(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    state, data = _valid(q, context, 4)
    if not state or data[2] != "src" or data[3] not in state.get("warehouses", {}):
        await _reject(q)
        return SOURCE
    await q.answer()
    state["warehouse"] = state["warehouses"][data[3]]
    state["cart"] = []
    return await _show_products(q, state)


async def choose_product(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    state, data = _valid(q, context, 4)
    if not state or data[2] != "prod" or data[3] not in state.get("products", {}):
        await _reject(q)
        return PRODUCT
    await q.answer()
    state["pending_product"] = state["products"][data[3]]
    state.pop("pending_weight", None)
    state.pop("pending_qty", None)
    p = state["pending_product"]
    if p.get("unit_type") != "kg":
        await q.edit_message_text(
            f"📦 {p['name']}\nQoldiq: {float(p['available_quantity']):g} dona\n\n"
            f"Jami nechta DONA yuklaysiz?\n"
            f"1 quti: {int(p.get('pieces_per_box') or 1)} dona. "
            "Kg kirimga moslangan dona vaznidan, etiketkalar qutidagi dona sonidan hisoblanadi.")
        return QUANTITY
    await q.edit_message_text(
        f"📦 *{p['name']}*\nQoldiq: *{float(p.get('available_weight_kg', 0)):g} kg / {float(p['available_quantity']):g} dona*\n\n"
        "Jami og‘irlikni kg da kiriting (masalan: 20.55):", parse_mode="Markdown",
    )
    return WEIGHT


def _piece_load_kg(warehouse_id, product, qty):
    return _piece_load_plan(warehouse_id, product, qty).kg


def _piece_load_plan(warehouse_id, product, qty) -> LoadPlan:
    """Read-only: kg for `qty` pieces plus its source (count, receipt, profile)."""
    # Always replay confirmed lots, including when a mixture happens to have
    # the same average weight as the global profile.
    if uses_confirmed_count(warehouse_id, product.get("sku")):
        return get_receipt_load_plan(warehouse_id, product["name"], qty,
                                     confirmed_sku=product["sku"])
    try:
        unit = Decimal(str(product.get("unit_weight_kg")))
        if not unit.is_finite() or unit <= 0:
            raise ValueError
    except (ValueError, InvalidOperation, TypeError):
        raise ValueError("Avtomatik dona vazni aniqlanmagan. Haqiqiy dona vaznini tekshirtiring.")
    if product.get("available_weight_kg") is not None:
        stock = Decimal(str(product["available_weight_kg"]))
        if abs(stock - unit * Decimal(str(product["available_quantity"]))) > Decimal("0.001"):
            return get_receipt_load_plan(warehouse_id, product["name"], qty)
    return LoadPlan((unit * qty).quantize(Decimal("0.0001")),
                    f"Mahsulot profili — 1 dona {unit.normalize():f} kg")


async def enter_quantity(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    if not _admin(update.effective_user.id) or "vh" not in context.user_data:
        await update.message.reply_text("❌ Sessiya eskirgan.")
        return ConversationHandler.END
    text = update.message.text.strip()
    state = context.user_data["vh"]
    p = state.get("pending_product", {})
    if p.get("unit_type") != "kg" and "pending_weight" in state:
        state.pop("pending_weight", None)
        await update.message.reply_text("Donali mahsulot uchun kg/qadoq emas, haqiqiy jami DONA sonini qayta kiriting:")
        return QUANTITY
    if p.get("unit_type") != "kg" and "pending_weight" not in state:
        if not text.isdigit() or not 0 < int(text) <= int(float(p.get("available_quantity", 0))):
            await update.message.reply_text("Mavjud qoldiqdan oshmaydigan musbat butun DONA sonini kiriting:")
            return QUANTITY
        qty = int(text)
        try:
            pieces = int(p.get("pieces_per_box") or 1)
            if pieces <= 0:
                raise ValueError
        except (ValueError, InvalidOperation, TypeError):
            await update.message.reply_text("Qutidagi dona soni noto‘g‘ri, mahsulot kartasini tekshiring.")
            return QUANTITY
        count = (qty + pieces - 1) // pieces
        if count > 100:
            await update.message.reply_text("Bir yuklashda ko‘pi bilan 100 ta etiketka. Dona sonini kamaytiring.")
            return QUANTITY
        try:
            plan = _piece_load_plan(int(state["warehouse"]["id"]), p, qty)
            total = plan.kg
        except ValueError as exc:
            await update.message.reply_text(str(exc))
            return QUANTITY
        state.setdefault("cart", []).append({
            "mahsulot_id": int(p["mahsulot_id"]), "name": p["name"],
            "quantity": qty, "weight": float(total), "pieces_per_box": pieces,
            "unit_type": "dona", "weight_source": plan.source,
        })
        state.pop("pending_product", None)
        warn = _persist(update.effective_user.id, state)
        text_view, markup = _cart_view(state)
        await update.message.reply_text(
            f"Qo‘shildi: {qty} dona · {total:g} kg · {count} ta etiketka.\n"
            f"Vazn manbasi: {plan.source}\n\n" + text_view + warn,
            parse_mode="Markdown", reply_markup=markup)
        return CART
    if "pending_weight" not in state:
        await update.message.reply_text("Avval jami og‘irlikni kg da kiriting:")
        return WEIGHT
    if not text.isdigit() or int(text) <= 0:
        await update.message.reply_text("⚠️ Qadoq sonini musbat butun son bilan kiriting (1–100):")
        return QUANTITY
    if int(text) > 100 or Decimal(str(state["pending_weight"])) < Decimal(text) * Decimal("0.0001"):
        await update.message.reply_text("1–100 ta qadoq kiriting. Har qadoq kamida 0.0001 kg bo‘lishi kerak:")
        return QUANTITY
    if state["pending_product"].get("unit_type") != "kg" and int(text) > int(float(state["pending_product"]["available_quantity"])):
        await update.message.reply_text("⚠️ Miqdor mavjud qoldiqdan oshmasligi kerak:")
        return QUANTITY
    state["pending_qty"] = int(text)
    return await _append_measured_weight(update, context)


async def enter_weight(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    """Collect the measured total before asking for physical package count."""
    if not _admin(update.effective_user.id) or "vh" not in context.user_data:
        await update.message.reply_text("❌ Sessiya eskirgan.")
        return ConversationHandler.END
    state = context.user_data["vh"]
    if not state.get("pending_product"):
        await update.message.reply_text("Sessiya eskirgan. /start orqali qaytadan boshlang.")
        return ConversationHandler.END
    try:
        weight = Decimal(update.message.text.strip().replace(",", "."))
        if not weight.is_finite() or not 0 < weight <= Decimal("999999999.9999") or weight != weight.quantize(Decimal("0.0001")):
            raise ValueError
    except (InvalidOperation, ValueError):
        await update.message.reply_text("Musbat kg kiriting, ko‘pi bilan 4 kasr xonasi (masalan: 20.55):")
        return WEIGHT
    state["pending_weight"] = str(weight)
    available = state["pending_product"].get("available_weight_kg")
    if available is not None and weight > Decimal(str(available)):
        state.pop("pending_weight", None)
        await update.message.reply_text(f"Kg mavjud qoldiqdan oshmasligi kerak: {available} kg. Qayta kiriting:")
        return WEIGHT
    state.pop("pending_qty", None)
    await update.message.reply_text(f"Jami: {weight:g} kg. Nechta qadoq? (1–100)\nHar qadoqqa bitta etiketka chiqariladi:")
    return QUANTITY


async def _append_measured_weight(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    state = context.user_data["vh"]
    p = state.get("pending_product")
    qty = state.get("pending_qty")
    if not p or not isinstance(qty, int) or qty <= 0:
        await update.message.reply_text("Sessiya eskirgan. /start orqali yuklashni qaytadan boshlang.")
        return ConversationHandler.END
    try:
        total = Decimal(state["pending_weight"])
        if not total.is_finite() or total <= 0:
            raise ValueError
        unit_weight = total / qty
        if total > Decimal("999999999.9999"):
            raise ValueError
    except (InvalidOperation, ValueError, TypeError):
        state.pop("pending_qty", None)
        await update.message.reply_text(
            "Kiritilgan jami kg yaroqsiz yoki hisob chegaradan oshdi. "
            "Musbat kg (4 kasr xonasigacha) kiriting, "
            "so'ng /start orqali yuklashni qaytadan boshlang. Tovar savatga qo'shilmadi."
        )
        return ConversationHandler.END
    weight = float(total)
    profile_line = f"Hisob: *{total:g} kg ÷ {qty} qadoq ≈ {unit_weight:.4f} kg*\n{qty} ta etiketka. Yaxlitlash farqi etiketkalarga taqsimlanadi, jami kg saqlanadi.\n"
    item = {
        "mahsulot_id": int(p["mahsulot_id"]),
        "name": p["name"],
        "quantity": qty,
        "weight": weight,
        "pieces_per_box": 1,
        "measured_packages": True,
        **({"unit_type": "kg"} if p.get("unit_type") == "kg" else {}),
    }
    state.setdefault("cart", []).append(item)
    state.pop("pending_product", None)
    state.pop("pending_qty", None)
    state.pop("pending_weight", None)
    warn = _persist(update.effective_user.id, state)
    text, markup = _cart_view(state)
    await update.message.reply_text(
        f"➕ Qo‘shildi: *{p['name']}* — {qty} qadoq / {weight:g} kg\n"
        + profile_line + "\n" + text + warn,
        parse_mode="Markdown", reply_markup=markup,
    )
    return CART


def _refresh_sources(state: dict) -> None:
    """Re-label each piece row's weight source for review. Display only: the
    row's quantity/kg are never rewritten here (confirm_create still blocks a
    row whose weight no longer matches its source)."""
    try:
        fresh = {int(p["mahsulot_id"]): p
                 for p in get_vehicle_handoff_products(int(state["warehouse"]["id"]))}
    except Exception:  # noqa: BLE001 - labels are informational
        return
    for it in state.get("cart") or []:
        if it.get("unit_type") == "kg" or it.get("measured_packages"):
            continue
        product = fresh.get(int(it["mahsulot_id"]))
        try:
            plan = _piece_load_plan(int(state["warehouse"]["id"]), product,
                                    int(it["quantity"])) if product else None
        except ValueError as exc:
            it["weight_source"] = f"⚠️ {str(exc).splitlines()[0]}"
            continue
        if plan is None:
            it["weight_source"] = "⚠️ mahsulot manbada topilmadi"
        elif plan.kg != Decimal(str(it["weight"])).quantize(Decimal("0.0001")):
            it["weight_source"] = (f"⚠️ manba o‘zgargan ({plan.source} → {plan.kg:g} kg). "
                                   "Qatorni o‘chirib qayta qo‘shing")
        else:
            it["weight_source"] = plan.source


async def cart_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    state, data = _valid(q, context)
    if not state or data[2] not in ("more", "finish", "drop", "back", "edit", "rm"):
        await _reject(q)
        return CART
    cart = state.get("cart") or []
    rm_index = None
    if data[2] == "rm":
        try:
            rm_index = int(data[3]) if len(data) > 3 else -1
        except ValueError:
            rm_index = -1
        if not 0 <= rm_index < len(cart):
            await _reject(q)
            return CART
    await q.answer()
    if data[2] == "more":
        return await _show_products(q, state)
    if data[2] == "edit":
        if not cart:
            return await _show_products(q, state)
        text, markup = _edit_view(state)
        await q.edit_message_text(text, parse_mode="Markdown", reply_markup=markup)
        return CART
    if data[2] in ("drop", "rm"):
        if cart:
            cart.pop(rm_index if rm_index is not None else -1)
        state["cart"] = cart
        warn = _persist(q.from_user.id, state)
        if not cart:
            return await _show_products(q, state)
        text, markup = _cart_view(state)
        await q.edit_message_text(text + warn, parse_mode="Markdown", reply_markup=markup)
        return CART
    if data[2] == "back":
        if not cart:
            return await _show_products(q, state)
        text, markup = _cart_view(state)
        await q.edit_message_text(text, parse_mode="Markdown", reply_markup=markup)
        return CART
    # finish → priced review
    if not cart:
        await _reject(q, "Savat bo‘sh — avval tovar qo‘shing.")
        return CART
    _refresh_sources(state)
    state["prices"] = get_mahsulot_prices([it["mahsulot_id"] for it in cart])
    text, markup = _review_view(state)
    await q.edit_message_text(text, parse_mode="Markdown", reply_markup=markup)
    return REVIEW


async def confirm_create(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    state, data = _valid(q, context)
    if not state or data[2] != "create":
        await _reject(q)
        return REVIEW
    if "create" in state["done"]:
        await _reject(q, "Bu so‘rov allaqachon bajarilgan.")
        return REVIEW
    if any(it.get("measured_packages") and it.get("unit_type") != "kg"
           for it in state.get("cart", [])):
        await q.answer("Eski donali qator bor. Mashinani to‘ldirish menyusini qayta oching; savat saqlanadi.", show_alert=True)
        return REVIEW
    cart = state.get("cart") or []
    if not cart:
        await _reject(q, "Savat bo‘sh.")
        return REVIEW
    # Re-read the source before committing: a receipt/profile correction may
    # have happened while this conversation's product list was cached.
    fresh = {int(p["mahsulot_id"]): p
             for p in get_vehicle_handoff_products(int(state["warehouse"]["id"]))}
    for item in cart:
        if item.get("unit_type") == "kg" or item.get("measured_packages"):
            continue
        product = fresh.get(int(item["mahsulot_id"]))
        try:
            expected = _piece_load_kg(int(state["warehouse"]["id"]), product,
                                      item["quantity"]) if product else None
        except ValueError:
            expected = None
        if (not product or expected != Decimal(str(item["weight"])).quantize(Decimal("0.0001"))
                or item["quantity"] > float(product.get("available_quantity", 0))):
            await q.answer(
                "Kirim/vazn yoki qoldiq o‘zgargan. Orqaga qaytib, shu tovarni savatdan o‘chiring va qayta qo‘shing.",
                show_alert=True,
            )
            return REVIEW
    # The handoff key comes from the saved draft revision, so a repeat tap —
    # even after a bot restart — replays the same handoff instead of a new one.
    # No successfully saved draft revision → no create. Never fall back to a
    # session key: that would bypass the draft's idempotency and allow a
    # second handoff from the same cart later.
    d = state.setdefault("draft", {"revision": 0, "operation_key": None})
    if d.get("dirty") or not d.get("operation_key"):
        _persist(q.from_user.id, state)
        if d.get("dirty") or not d.get("operation_key"):
            msg = ("Savat boshqa joyda o‘zgargan yoki allaqachon yakunlangan. Menyuni qayta oching."
                   if d.get("conflict") else
                   "Savat serverga saqlanmadi — topshirish yaratilmadi. Birozdan so‘ng qayta urinib ko‘ring.")
            await q.answer(msg, show_alert=True)
            return REVIEW
    op_key = d["operation_key"]
    draft_rev = int(d.get("revision") or 0)
    await q.answer()
    state["done"].add("create")
    total_qty, total_kg, total_sum, missing = _cart_totals(cart, state.get("prices"))
    notes = f"Telegram factory bot; {len(cart)} ta tovar; jami kg: {total_kg:g}"
    ok, result = create_vehicle_handoff(
        state["warehouse"]["id"],
        [{"mahsulot_id": it["mahsulot_id"], "quantity": it["quantity"],
          "weight": it["weight"], **({"measured_packages": True} if it.get("measured_packages") else {})} for it in cart],
        op_key, notes,
    )
    if not ok:
        state["done"].discard("create")
        await q.edit_message_text(
            f"❌ Topshirish yaratilmadi: {result}\n\n"
            "Savat saqlangan — «🚚 Mashinani to‘ldirish» orqali tekshirib, qayta urinib ko‘ring.")
        return ConversationHandler.END
    handoff_id = int(result["id"])
    if draft_rev:
        # Best effort: if this fails the server self-heals the draft to
        # "finalized" on the next read because the handoff carries its key.
        fok, fbody, _ = finalize_vehicle_handoff_draft(
            _operator_ref(q.from_user.id), draft_rev, handoff_id)
        if fok and isinstance(fbody, dict):
            d.update(revision=int(fbody.get("revision") or draft_rev), operation_key=None)
    ok, labels = prepare_handoff_labels(
        handoff_id, _operation("prepare-labels", handoff_id, state["token"])
    )
    if not ok:
        await q.edit_message_text(f"⚠️ Topshirish #{handoff_id} yaratildi, etiketka tayyorlanmadi: {labels}")
        return ConversationHandler.END
    # Fetch the persisted payload rather than trusting a transient prepare response.
    ok, labels = get_handoff_labels(handoff_id)
    if not ok:
        await q.edit_message_text(f"⚠️ Topshirish #{handoff_id} yaratildi, etiketka olinmadi: {labels}")
        return ConversationHandler.END
    pdf = build_batch_session_pdf(labels)
    sum_line = f"💰 Jami (savdo narxlari): *{_money(total_sum)}*\n"
    if missing:
        sum_line += f"⚠️ Narxi yo‘q: {', '.join(missing)}\n"
    await q.edit_message_text(
        f"✅ Topshirish *#{handoff_id}* tayyorlandi.\n"
        f"📦 {len(cart)} tovar · ⚖️ {total_kg:g} kg · "
        f"🏷️ {labels['totalLabels']} ta etiketka\n"
        + sum_line +
        "⚠️ PDF yuborildi, lekin “chop etildi” hali tasdiqlanmadi.",
        parse_mode="Markdown",
    )
    await q.message.reply_document(
        document=pdf, filename=f"VH-{handoff_id}.pdf",
        caption=f"🏷️ VH-{handoff_id} · {labels['totalLabels']} ta 100×80 etiketka",
    )
    await _send_actions(q.message, state, handoff_id, "prepared")
    return EXISTING


async def _show_handoffs(q, context) -> int:
    state = context.user_data["vh"]
    ok, payload = list_vehicle_handoffs()
    if not ok:
        await q.edit_message_text(f"❌ Ro‘yxat olinmadi: {payload}")
        return ConversationHandler.END
    handoffs = payload.get("handoffs", payload if isinstance(payload, list) else [])
    if not handoffs:
        await q.edit_message_text("📭 Mavjud topshirishlar yo‘q.")
        return ConversationHandler.END
    rows = [[InlineKeyboardButton(
        f"#{h['id']} · {h['status']}",
        callback_data=f"vh:{state['token']}:open:{h['id']}",
    )] for h in handoffs[:30]]
    await q.edit_message_text("📋 *DM-001 topshirishlari:*", parse_mode="Markdown",
                              reply_markup=_buttons(rows))
    return EXISTING


def _fmt_qty_int(value) -> str:
    try:
        return str(int(float(value)))
    except Exception:
        return str(value)


async def _show_replenishment_requests(q, context) -> int:
    """F11: ochiq (pending) avto to'ldirish so'rovlari ro'yxati."""
    state = context.user_data["vh"]
    ok, payload = list_vehicle_replenishment_requests()
    if not ok:
        await q.edit_message_text(f"❌ So‘rovlar olinmadi: {payload}")
        return ConversationHandler.END
    requests = payload.get("requests", payload if isinstance(payload, list) else [])
    pending = [r for r in requests if r.get("status") == "pending"]
    state["repl"] = {str(r["id"]): r for r in pending}
    if not pending:
        await q.edit_message_text("📭 Ochiq to‘ldirish so‘rovlari yo‘q.")
        return ConversationHandler.END
    rows = [[InlineKeyboardButton(
        f"#{r['id']} · {r.get('productName', '?')} — {_fmt_qty_int(r.get('requestedQuantity'))} dona",
        callback_data=f"vh:{state['token']}:rp:{r['id']}",
    )] for r in pending[:30]]
    rows.append([InlineKeyboardButton("❌ Bekor qilish",
                                      callback_data=f"vh:{state['token']}:cancel")])
    await q.edit_message_text(
        "📥 *Ochiq to‘ldirish so‘rovlari*\n\n"
        "Mashina zaxirasi kamaygan mahsulotlar. Tasdiqlasangiz, yuklash "
        "topshirig‘i avtomatik ochiladi (zaxira faqat odatdagi qadamlar "
        "bilan ko‘chadi).",
        parse_mode="Markdown", reply_markup=_buttons(rows))
    return MENU


async def _show_replenishment_detail(q, context, data) -> int:
    state = context.user_data["vh"]
    r = (state.get("repl") or {}).get(data[3]) if len(data) > 3 else None
    if not r:
        await _reject(q)
        return MENU
    lines = [f"📥 *To‘ldirish so‘rovi #{r['id']}*", ""]
    lines.append(f"📦 {r.get('productName', '?')}")
    lines.append(f"📊 So‘ralgan: *{_fmt_qty_int(r.get('requestedQuantity'))} dona*")
    if (r.get("currentQuantitySnapshot") is not None
            and r.get("targetQuantitySnapshot") is not None):
        lines.append(
            f"🚚 Mashinada: {_fmt_qty_int(r['currentQuantitySnapshot'])} dona · "
            f"maqsad: {_fmt_qty_int(r['targetQuantitySnapshot'])} dona")
    if r.get("sourceWarehouseName"):
        lines.append(f"🏬 Manba ombor: {r['sourceWarehouseName']}")
    if r.get("requestedAt"):
        lines.append(f"🕐 So‘ralgan: {str(r['requestedAt'])[:16].replace('T', ' ')}")
    lines += ["", "Tasdiqlaysizmi? Topshiriq ochilgach «📋 Mavjud topshirishlar» "
                  "orqali PDF stiker chop etiladi."]
    rows = [
        [InlineKeyboardButton("✅ Tasdiqlash — topshiriq ochish",
                              callback_data=f"vh:{state['token']}:rok:{r['id']}")],
        [InlineKeyboardButton("⬅️ Ro‘yxatga qaytish",
                              callback_data=f"vh:{state['token']}:repl")],
    ]
    await q.edit_message_text("\n".join(lines), parse_mode="Markdown",
                              reply_markup=_buttons(rows))
    return MENU


async def _approve_replenishment(q, context, data) -> int:
    """F11: so'rovni tasdiqlash — server approved + handoff'ni o'zi yaratadi."""
    state = context.user_data["vh"]
    rid = data[3] if len(data) > 3 else ""
    if rid not in (state.get("repl") or {}):
        await _reject(q)
        return MENU
    ok, payload = approve_vehicle_replenishment_request(int(rid))
    if not ok:
        await q.edit_message_text(
            f"❌ Tasdiqlanmadi: {payload}\n\n"
            "So‘rov holati o‘zgargan bo‘lishi mumkin — «📥 To‘ldirish "
            "so‘rovlari»ni qayta oching.")
        return ConversationHandler.END
    state.get("repl", {}).pop(rid, None)
    handoff_id = None
    if isinstance(payload, dict):
        handoff_id = payload.get("handoffId")
        if handoff_id is None and isinstance(payload.get("request"), dict):
            handoff_id = payload["request"].get("handoffId")
    suffix = f" (№{handoff_id})" if handoff_id else ""
    rows = [
        [InlineKeyboardButton("📋 Mavjud topshirishlar",
                              callback_data=f"vh:{state['token']}:list")],
        [InlineKeyboardButton("📥 So‘rovlar ro‘yxati",
                              callback_data=f"vh:{state['token']}:repl")],
    ]
    await q.edit_message_text(
        f"✅ Topshiriq yaratildi{suffix}.\n\n"
        "Endi «📋 Mavjud topshirishlar» orqali PDF stikerni chop etib, "
        "odatdagi qadamlar bilan mashinaga topshiring — zaxira faqat "
        "«Zaxirani o‘tkazish» bosqichida ko‘chadi.",
        reply_markup=_buttons(rows))
    return MENU


async def _send_actions(message, state, handoff_id: int, status: str):
    rows = [[InlineKeyboardButton("📄 PDFni olish", callback_data=f"vh:{state['token']}:pdf:{handoff_id}")]]
    if status == "prepared":
        rows.append([InlineKeyboardButton("⚠️ Chop etilganini tasdiqlash",
                                          callback_data=f"vh:{state['token']}:warn:printed:{handoff_id}")])
    elif status == "labels_printed":
        rows.append([InlineKeyboardButton("⚠️ Mashinaga topshirildi",
                                          callback_data=f"vh:{state['token']}:warn:handed:{handoff_id}")])
    elif status == "handed_over":
        rows.append([InlineKeyboardButton("⚠️ Zaxirani o‘tkazish",
                                          callback_data=f"vh:{state['token']}:warn:stock:{handoff_id}")])
    await message.reply_text(
        f"Topshirish #{handoff_id} · holat: *{status}*", parse_mode="Markdown",
        reply_markup=_buttons(rows),
    )


async def existing_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    state, data = _valid(q, context, 4)
    if not state or data[2] not in ("open", "pdf"):
        await _reject(q)
        return EXISTING
    try:
        handoff_id = int(data[3])
    except ValueError:
        await _reject(q)
        return EXISTING
    await q.answer()
    ok, detail = get_vehicle_handoff(handoff_id)
    if not ok:
        await q.edit_message_text(f"❌ Topshirish olinmadi: {detail}")
        return EXISTING
    if data[2] == "pdf":
        ok, labels = get_handoff_labels(handoff_id)
        if not ok:
            await q.message.reply_text(f"❌ PDF olinmadi: {labels}")
            return EXISTING
        await q.message.reply_document(build_batch_session_pdf(labels),
                                       filename=f"VH-{handoff_id}.pdf")
    await _send_actions(q.message, state, handoff_id, detail["status"])
    return EXISTING


async def warning_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    state, data = _valid(q, context, 5)
    if not state or data[2] != "warn" or data[3] not in ("printed", "handed", "stock"):
        await _reject(q)
        return EXISTING
    try:
        handoff_id = int(data[4])
    except ValueError:
        await _reject(q)
        return EXISTING
    await q.answer()
    labels = {
        "printed": "etiketkalar haqiqatda chop etilganini",
        "handed": "yuk haqiqatda mashinaga topshirilganini",
        "stock": "zaxira haqiqatda mashinaga o‘tishini",
    }
    await q.edit_message_text(
        f"⚠️ *Ogohlantirish*\n\n#{handoff_id}: {labels[data[3]]} tasdiqlaysizmi?",
        parse_mode="Markdown",
        reply_markup=_buttons([
            [InlineKeyboardButton("✅ Ha, tasdiqlayman",
                                  callback_data=f"vh:{state['token']}:do:{data[3]}:{handoff_id}")],
            [InlineKeyboardButton("❌ Yo‘q", callback_data=f"vh:{state['token']}:open:{handoff_id}")],
        ]),
    )
    return WARNING


async def action_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    state, data = _valid(q, context, 5)
    if not state or data[2] != "do" or data[3] not in ("printed", "handed", "stock"):
        await _reject(q)
        return WARNING
    try:
        handoff_id = int(data[4])
    except ValueError:
        await _reject(q)
        return WARNING
    dedupe = f"{data[3]}:{handoff_id}"
    if dedupe in state["done"]:
        await _reject(q, "Bu amal allaqachon yuborilgan.")
        return EXISTING
    await q.answer()
    state["done"].add(dedupe)
    if data[3] == "printed":
        ok, result = confirm_handoff_labels_printed(
            handoff_id, _operation("confirm-printed", handoff_id, state["token"])
        )
    elif data[3] == "handed":
        ok, result = mark_handoff_handed_over(handoff_id)
    else:
        ok, result = mark_handoff_stock_transferred(handoff_id)
    if not ok:
        state["done"].discard(dedupe)
        await q.edit_message_text(f"❌ Amal bajarilmadi: {result}")
        return ConversationHandler.END
    detail = result.get("handoff", result)
    await q.edit_message_text(f"✅ #{handoff_id} holati: *{detail['status']}*",
                              parse_mode="Markdown")
    await _send_actions(q.message, state, handoff_id, detail["status"])
    return EXISTING


async def cancel(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    state = context.user_data.get("vh")
    if _has_draft_content(state) and "create" not in state.get("done", set()):
        text = ("❌ Yopildi. Savat draft sifatida saqlangan — «🚚 Mashinani to‘ldirish» "
                "orqali davom ettirasiz.")
    else:
        context.user_data.pop("vh", None)
        text = "❌ Bekor qilindi."
    await update.effective_message.reply_text(text,
                                              reply_markup=_reply_keyboard(update.effective_user.id))
    return ConversationHandler.END


async def stale_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    await _reject(update.callback_query)
    return ConversationHandler.END


def build_vehicle_handoff_handler() -> ConversationHandler:
    return ConversationHandler(
        entry_points=[MessageHandler(filters.Regex(r"^🚚 Mashinani to‘ldirish$"), start)],
        states={
            MENU: [CallbackQueryHandler(menu_callback, pattern=r"^vh:")],
            SOURCE: [
                CallbackQueryHandler(choose_source, pattern=r"^vh:[^:]+:src:"),
                CallbackQueryHandler(menu_callback, pattern=r"^vh:[^:]+:cancel$"),
            ],
            PRODUCT: [
                CallbackQueryHandler(choose_product, pattern=r"^vh:[^:]+:prod:"),
                CallbackQueryHandler(menu_callback, pattern=r"^vh:[^:]+:cancel$"),
            ],
            QUANTITY: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, enter_quantity),
                CallbackQueryHandler(stale_callback, pattern=r"^vh:"),
            ],
            WEIGHT: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, enter_weight),
                CallbackQueryHandler(stale_callback, pattern=r"^vh:"),
            ],
            CART: [
                CallbackQueryHandler(cart_callback, pattern=r"^vh:[^:]+:(?:more|finish|drop|back|edit|rm:\d+)$"),
                CallbackQueryHandler(menu_callback, pattern=r"^vh:[^:]+:cancel$"),
                CallbackQueryHandler(stale_callback, pattern=r"^vh:"),
            ],
            REVIEW: [
                CallbackQueryHandler(confirm_create, pattern=r"^vh:[^:]+:create$"),
                CallbackQueryHandler(cart_callback, pattern=r"^vh:[^:]+:back$"),
                CallbackQueryHandler(menu_callback, pattern=r"^vh:[^:]+:cancel$"),
            ],
            EXISTING: [
                CallbackQueryHandler(warning_callback, pattern=r"^vh:[^:]+:warn:"),
                CallbackQueryHandler(existing_callback, pattern=r"^vh:"),
            ],
            WARNING: [
                CallbackQueryHandler(action_callback, pattern=r"^vh:[^:]+:do:"),
                CallbackQueryHandler(existing_callback, pattern=r"^vh:"),
            ],
        },
        fallbacks=[MessageHandler(filters.COMMAND, cancel)],
        name="vehicle_handoff_dm001", persistent=True, allow_reentry=True,
    )
