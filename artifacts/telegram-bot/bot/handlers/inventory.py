"""
Ombor (Inventory) handlers for Telegram bot.
Menu: ➕ Kirim | ➖ Chiqim | 🔄 O'tkazish | 📋 Qoldiqlar | 📜 Tarix
Kirimda kategoriya tanlanadi: 📦 Tayyor mahsulot | 🧵 Xom ashyo
"""
import re
import secrets
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from functools import wraps
from ..config import SUPERADMIN_CHAT_ID

from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup, ReplyKeyboardMarkup
from telegram.ext import (
    ContextTypes, ConversationHandler, MessageHandler,
    CallbackQueryHandler, filters,
)
from ..database import (
    get_user_role, get_warehouses, get_warehouse_by_name,
    get_stock_by_warehouse, get_stock_for_warehouse, get_stock_by_warehouse_typed,
    record_movement, get_recent_movements, get_product_names,
    get_sale_products, get_raw_material_names, get_store_product_names,
    get_containers, get_inventory_line,
    get_raw_materials_full, get_raw_material_by_id,
    get_stock_locations, get_unit_for_item,
)
from ..production_ledger import is_catalog_ready, stock_for_warehouse as ledger_stock_for_warehouse
from ..api_client import (
    adjust_inventory, adjust_raw_material, list_external_purchase_products,
    receive_external_purchase,
)

# ── States ─────────────────────────────────────────────────────────────────────
(
    INV_MAIN,
    INV_IN_CATEGORY, INV_IN_PRODUCT, INV_IN_QTY, INV_IN_WAREHOUSE, INV_IN_CONFIRM,
    INV_OUT_WAREHOUSE, INV_OUT_PRODUCT, INV_OUT_QTY, INV_OUT_CONFIRM,
    INV_TR_FROM, INV_TR_PRODUCT, INV_TR_QTY, INV_TR_TO, INV_TR_CONFIRM,
    INV_ADJ_CONTAINER, INV_ADJ_PRODUCT, INV_ADJ_QTY, INV_ADJ_WEIGHT, INV_ADJ_CONFIRM,
    INV_RADJ_MATERIAL, INV_RADJ_STOCK, INV_RADJ_CONFIRM,
    INV_EXT_PRODUCT, INV_EXT_SUPPLIER, INV_EXT_QTY, INV_EXT_WEIGHT,
    INV_EXT_COST, INV_EXT_REFERENCE, INV_EXT_CONFIRM,
) = range(30)
# Yagona ledger (#283, cutoverdan keyin): kg so'ralganda qop soni ham so'raladi.
INV_IN_BAGS, INV_TR_BAGS = 110, 111
# #290: cutoverdan keyin kirimda avval joy tanlanadi.
INV_IN_LOCATION = 112


def _new_op_key(ctx, prefix: str) -> str:
    """Tasdiq klaviaturasi uchun idempotency kaliti: tugma ikki marta bosilsa ham bitta yozuv."""
    key = f"bot-{prefix}:{secrets.token_hex(10)}"
    ctx.user_data["inv_op_key"] = key
    return key


def _parse_bags(text: str) -> int | None:
    t = (text or "").strip()
    return int(t) if t.isdigit() else None


# ── Keyboards ──────────────────────────────────────────────────────────────────

def _inv_main_kb(chat_id=None) -> ReplyKeyboardMarkup:
    return ReplyKeyboardMarkup(
        [
            ["➕ Kirim", "➖ Chiqim"],
            ["🛒 Tashqi xarid kirimi"],
            ["🔄 Skladlararo o'tkazish"],
            *([["✏️ Konteynerni to'g'rilash"], ["🧵 Xom ashyoni to'g'rilash"]]
              if chat_id == SUPERADMIN_CHAT_ID else []),
            ["📋 Qoldiqlar", "📜 Harakatlar tarixi"],
            ["🔙 Asosiy menyu"],
        ],
        resize_keyboard=True,
    )


def _warehouse_inline(warehouses: list[dict], prefix: str) -> InlineKeyboardMarkup:
    buttons = [
        [InlineKeyboardButton(w["name"], callback_data=f"{prefix}:{w['id']}:{w['name']}")]
        for w in warehouses
    ]
    buttons.append([InlineKeyboardButton("❌ Bekor", callback_data=f"{prefix}:cancel")])
    return InlineKeyboardMarkup(buttons)


def _product_inline(products: list[str], prefix: str, token: str) -> InlineKeyboardMarkup:
    """Har bir mahsulot ALOHIDA qatorda — uzun nomlar to'liq ko'rinadi.
    callback_data = '{prefix}:{token}:{indeks}' — 64-bayt limitiga har doim
    sig'adi; token callbackni AYNAN shu klaviaturaga bog'laydi (eski xabar
    tugmasi yangi ro'yxatga adashib tushmasligi uchun). Ro'yxat chaqiruvchi
    tomonidan ctx.user_data['inv_plist'] = (token, ro'yxat) qilib saqlanadi."""
    rows = [
        [InlineKeyboardButton(p, callback_data=f"{prefix}:{token}:{i}")]
        for i, p in enumerate(products)
    ]
    rows.append([InlineKeyboardButton("❌ Bekor", callback_data=f"{prefix}:cancel")])
    return InlineKeyboardMarkup(rows)


def _new_plist_token() -> str:
    return secrets.token_hex(3)  # 6 ta hex belgi


_PLIST_CB_RE = re.compile(r"^([0-9a-f]{6}):(\d+)$")


def _resolve_product_cb(q_data: str, ctx: ContextTypes.DEFAULT_TYPE) -> str | None:
    """'kp:a1b2c3:3' callbackdan mahsulot nomini topadi. Token joriy
    klaviaturanikiga mos kelmasa — None (eskirgan tugma). Eski (publishgacha
    yuborilgan) nom-asosli callbacklar nomning o'zini qaytaradi; sof raqamli
    nomlar ham token talabi tufayli indeks bilan adashmaydi."""
    raw = q_data.split(":", 1)[1]
    m = _PLIST_CB_RE.fullmatch(raw)
    if not m:
        return raw  # eski xabar: callbackda nomning o'zi
    stored = ctx.user_data.get("inv_plist")
    if not (isinstance(stored, tuple) and len(stored) == 2 and stored[0] == m.group(1)):
        return None  # boshqa klaviaturaning tugmasi — eskirgan
    plist = stored[1]
    idx = int(m.group(2))
    return plist[idx] if 0 <= idx < len(plist) else None


def _is_allowed(chat_id: int) -> bool:
    row = get_user_role(chat_id)
    return row is not None and row["role"] in ("admin", "packer", "omborchi")


def _is_external_purchase_allowed(chat_id: int) -> bool:
    row = get_user_role(chat_id)
    return row is not None and row["role"] in ("admin", "omborchi")


def _superadmin_only(handler):
    @wraps(handler)
    async def guarded(update, ctx):
        user_id = update.effective_user.id if update.effective_user else None
        if user_id != SUPERADMIN_CHAT_ID:
            if update.callback_query:
                await update.callback_query.answer("Faqat Superadmin uchun.", show_alert=True)
            else:
                await update.message.reply_text("❌ Faqat Superadmin uchun.")
            return INV_MAIN
        return await handler(update, ctx)
    return guarded


def _fmt_amt(v) -> str:
    """837.7 → '837.7', 61080 → '61 080', 4572.25 → '4 572.3'."""
    s = f"{float(v):,.1f}".replace(",", " ")
    return s[:-2] if s.endswith(".0") else s


def _fmt_exact_decimal(v: str) -> str:
    """Canonical decimalni floatga aylantirmay, kasr aniqligini saqlab guruhlaydi."""
    integer, dot, fraction = str(v).partition(".")
    grouped = f"{int(integer):,}".replace(",", " ")
    return f"{grouped}.{fraction}" if dot else grouped


def _stock_line(r: dict) -> str:
    """Inventar qatori uchun 'X dona · Y kg' ko'rinishidagi matn."""
    parts = []
    if float(r.get("quantity") or 0) > 0:
        parts.append(f"{_fmt_amt(r['quantity'])} dona")
    if float(r.get("weight_kg") or 0) > 0:
        parts.append(f"{_fmt_amt(r['weight_kg'])} kg")
    return " · ".join(parts) if parts else "0"


def _md(s) -> str:
    """Telegram legacy-Markdown maxsus belgilarini ekranlash (_ * ` [)."""
    return re.sub(r"([_*`\[])", r"\\\1", str(s))


def _stock_list_text(items: list[dict], key: str = "product", max_lines: int = 25) -> str:
    lines = [f"  • {_md(i[key])} — {_stock_line(i)}" for i in items[:max_lines]]
    if len(items) > max_lines:
        lines.append(f"  … yana {len(items) - max_lines} ta")
    return "\n".join(lines)


# ── Entry ──────────────────────────────────────────────────────────────────────

async def ombor_entry(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    if not (_is_allowed(update.effective_chat.id) or
            _is_external_purchase_allowed(update.effective_chat.id)):
        await update.message.reply_text("❌ Ruxsat yo'q.")
        return ConversationHandler.END
    if not _is_allowed(update.effective_chat.id):
        await update.message.reply_text(
            "🏬 *Ombor Boshqaruvi*\n\nAmalni tanlang:",
            parse_mode="Markdown",
            reply_markup=ReplyKeyboardMarkup(
                [["🛒 Tashqi xarid kirimi"], ["🔙 Asosiy menyu"]],
                resize_keyboard=True,
            ),
        )
        return INV_MAIN
    await update.message.reply_text(
        "🏬 *Ombor Boshqaruvi*\n\nAmalni tanlang:",
        parse_mode="Markdown",
        reply_markup=_inv_main_kb(update.effective_chat.id),
    )
    return INV_MAIN


# ══════════════════════════════════════════════════════════════════════════════
# 🛒 TOP MART TASHQI XARID KIRIMI — only server mutates canonical C-03
# ══════════════════════════════════════════════════════════════════════════════

def _external_state(ctx: ContextTypes.DEFAULT_TYPE) -> dict:
    return ctx.user_data.setdefault("external_purchase", {})


async def external_purchase_start(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    if not _is_external_purchase_allowed(update.effective_chat.id):
        await update.message.reply_text("❌ Faqat omborchi yoki admin uchun.")
        return INV_MAIN
    ok, data = list_external_purchase_products(update.effective_chat.id)
    if not ok:
        await update.message.reply_text(f"❌ Mahsulotlar olinmadi: {data}")
        return INV_MAIN
    products = data if isinstance(data, list) else []
    if not products:
        await update.message.reply_text(
            "❌ Faol Top Mart-only tashqi mahsulot topilmadi."
        )
        return INV_MAIN
    token = _new_plist_token()
    state = {"token": token, "products": products}
    ctx.user_data["external_purchase"] = state
    rows = [
        [InlineKeyboardButton(
            str(product["name"]), callback_data=f"extp:{token}:{index}"
        )]
        for index, product in enumerate(products)
    ]
    rows.append([InlineKeyboardButton("❌ Bekor", callback_data=f"extp:{token}:cancel")])
    await update.message.reply_text(
        "🛒 *Tashqi xarid kirimi*\n\nMahsulotni tanlang:",
        parse_mode="Markdown",
        reply_markup=InlineKeyboardMarkup(rows),
    )
    return INV_EXT_PRODUCT


async def external_product_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if not _is_external_purchase_allowed(update.effective_chat.id):
        await q.edit_message_text("❌ Ruxsat yo'q.")
        return ConversationHandler.END
    state = _external_state(ctx)
    parts = (q.data or "").split(":")
    if len(parts) != 3 or parts[1] != state.get("token"):
        await q.edit_message_text("⚠️ Tugma eskirgan. Jarayonni qaytadan boshlang.")
        return INV_MAIN
    if parts[2] == "cancel":
        await q.edit_message_text("❌ Bekor qilindi.")
        return INV_MAIN
    try:
        product = state["products"][int(parts[2])]
    except (ValueError, IndexError, KeyError, TypeError):
        await q.edit_message_text("⚠️ Noto'g'ri mahsulot. Qaytadan boshlang.")
        return INV_MAIN
    state["product"] = product
    await q.edit_message_text(
        f"📦 *{_md(product['name'])}*\n\nYetkazib beruvchi nomini kiriting:",
        parse_mode="Markdown",
    )
    return INV_EXT_SUPPLIER


async def external_supplier(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    value = (update.message.text or "").strip()
    if not value or len(value) > 200:
        await update.message.reply_text("⚠️ Yetkazib beruvchi nomini kiriting (200 belgigacha):")
        return INV_EXT_SUPPLIER
    _external_state(ctx)["supplier"] = value
    await update.message.reply_text("📊 Dona miqdorini kiriting (musbat butun son):")
    return INV_EXT_QTY


async def external_quantity(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    value = (update.message.text or "").strip()
    try:
        quantity = int(value)
        if quantity <= 0 or str(quantity) != value:
            raise ValueError
    except ValueError:
        await update.message.reply_text("⚠️ Musbat butun dona sonini kiriting:")
        return INV_EXT_QTY
    _external_state(ctx)["quantity"] = quantity
    await update.message.reply_text("⚖️ Jami og'irlikni kiriting (kg, musbat son):")
    return INV_EXT_WEIGHT


def _parse_decimal(text: str, *, positive: bool, scale: int) -> str | None:
    normalized = text.strip().replace(",", ".")
    if not re.fullmatch(rf"\d+(?:\.\d{{1,{scale}}})?", normalized):
        return None
    integer, _, fraction = normalized.partition(".")
    integer = integer.lstrip("0") or "0"
    fraction = fraction.rstrip("0")
    canonical = f"{integer}.{fraction}" if fraction else integer
    if (positive and canonical == "0"):
        return None
    return canonical


async def external_weight(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    weight = _parse_decimal(update.message.text or "", positive=True, scale=3)
    if weight is None:
        await update.message.reply_text("⚠️ Musbat kg kiriting (3 kasr xonasigacha):")
        return INV_EXT_WEIGHT
    state = _external_state(ctx)
    state["total_weight_kg"] = weight
    state.pop("suggested_cost", None)
    state.pop("cost_token", None)
    product = state.get("product", {})
    currency = product.get("currencyType", "UZS")
    unit = product.get("unitType")
    try:
        price = Decimal(str(product.get("costPrice", "0")))
        amount = Decimal(weight if unit == "kg" else str(state.get("quantity", 0)))
        valid = price.is_finite() and price > 0 and amount > 0 and unit in ("kg", "dona") and currency == "UZS"
        total = (price * amount).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if valid else None
        if total is not None and total > Decimal("999999999999.99"):
            total = None
    except (InvalidOperation, ValueError):
        total = None
    if total is not None:
        state["suggested_cost"] = str(total)
        token = secrets.token_hex(4)
        state["cost_token"] = token
        await update.message.reply_text(
            "Dashboarddagi tan narx bo‘yicha:\n"
            f"{_fmt_exact_decimal(str(amount))} {unit} × {_fmt_exact_decimal(str(price))} so'm"
            f" = {_fmt_exact_decimal(str(total))} so'm.\n\n"
            "Bu xaridning jami qiymati, sotuv narxi yoki to‘langan pul emas.\n"
            "Tasdiqlang yoki haqiqiy jami summani so‘mda yozing:",
            reply_markup=InlineKeyboardMarkup([[
                InlineKeyboardButton("✅ Shu summani olish", callback_data=f"extcost:{token}:yes"),
                InlineKeyboardButton("✏️ O‘zgartirish", callback_data=f"extcost:{token}:edit"),
            ]]),
        )
    else:
        reason = ("Tan narx chet el valyutasida. Jami xarid qiymatini so‘mda kiriting."
                  if currency != "UZS" else
                  "Dashboardda mos tan narx kiritilmagan yoki hisoblash uchun yaroqsiz.")
        await update.message.reply_text(reason + "\n💰 Jami xarid qiymatini kiriting (0 yoki musbat, so'm):")
    return INV_EXT_COST


async def external_cost_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if not _is_external_purchase_allowed(update.effective_chat.id):
        await q.edit_message_text("❌ Ruxsat yo'q.")
        return ConversationHandler.END
    state = _external_state(ctx)
    parts = (q.data or "").split(":")
    if len(parts) != 3 or not state.get("cost_token") or parts[1] != state["cost_token"]:
        await q.message.reply_text("Bu tugma eskirgan. Joriy summani kiriting yoki joriy tugmadan foydalaning.")
        return INV_EXT_COST
    if parts[2] == "edit":
        state.pop("cost_token", None)
        await q.edit_message_text("Jami xarid qiymatini so‘mda kiriting (0 yoki musbat):")
        return INV_EXT_COST
    if parts[2] != "yes" or "suggested_cost" not in state:
        return INV_EXT_COST
    state["total_cost"] = state.pop("suggested_cost")
    state.pop("cost_token", None)
    await q.edit_message_text(
        f"Jami xarid qiymati: {_fmt_exact_decimal(state['total_cost'])} so'm.\n"
        "🧾 Xarid hujjati raqamini kiriting (takrorlanmas reference):"
    )
    return INV_EXT_REFERENCE


async def external_cost(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    cost = _parse_decimal(update.message.text or "", positive=False, scale=2)
    if cost is None:
        await update.message.reply_text("⚠️ 0 yoki musbat jami xarajat kiriting:")
        return INV_EXT_COST
    _external_state(ctx)["total_cost"] = cost
    _external_state(ctx).pop("cost_token", None)
    _external_state(ctx).pop("suggested_cost", None)
    await update.message.reply_text(
        "🧾 Xarid hujjati raqamini kiriting (takrorlanmas reference):"
    )
    return INV_EXT_REFERENCE


async def external_reference(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    reference = (update.message.text or "").strip()
    if not reference or len(reference) > 200:
        await update.message.reply_text("⚠️ Hujjat raqami majburiy (200 belgigacha):")
        return INV_EXT_REFERENCE
    state = _external_state(ctx)
    state["receipt_reference"] = reference
    await update.message.reply_text(
        "✅ *Tasdiqlang:*\n\n"
        f"📦 {_md(state['product']['name'])}\n"
        f"🏭 Yetkazuvchi: {_md(state['supplier'])}\n"
        f"📊 {state['quantity']} dona\n"
        f"⚖️ {_fmt_exact_decimal(state['total_weight_kg'])} kg\n"
        f"💰 {_fmt_exact_decimal(state['total_cost'])} so'm\n"
        f"🧾 {_md(reference)}\n"
        "🏬 Qabul qiluvchi: C-03",
        parse_mode="Markdown",
        reply_markup=InlineKeyboardMarkup([[
            InlineKeyboardButton("✅ Tasdiqlash", callback_data="extconfirm:yes"),
            InlineKeyboardButton("❌ Bekor", callback_data="extconfirm:no"),
        ]]),
    )
    return INV_EXT_CONFIRM


async def external_confirm_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if not _is_external_purchase_allowed(update.effective_chat.id):
        await q.edit_message_text("❌ Ruxsat yo'q.")
        return ConversationHandler.END
    if q.data != "extconfirm:yes":
        await q.edit_message_text("❌ Bekor qilindi.")
        return INV_MAIN
    state = _external_state(ctx)
    ok, result = receive_external_purchase(
        product_id=int(state["product"]["id"]),
        supplier=state["supplier"],
        quantity=state["quantity"],
        total_weight_kg=state["total_weight_kg"],
        total_cost=state["total_cost"],
        receipt_reference=state["receipt_reference"],
        chat_id=update.effective_chat.id,
    )
    if not ok:
        await q.edit_message_text(f"❌ Kirim bajarilmadi: {result}")
        return INV_MAIN
    replayed = isinstance(result, dict) and result.get("replayed") is True
    await q.edit_message_text(
        ("✅ Bu hujjat avval qabul qilingan — zaxira qayta o'zgarmadi."
         if replayed else
         "✅ Tashqi xarid C-03 ga qabul qilindi.")
    )
    ctx.user_data.pop("external_purchase", None)
    return INV_MAIN


async def ombor_back(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    from ..keyboards import (
        admin_reply_keyboard, omborchi_reply_keyboard, packer_menu_keyboard,
        main_menu_keyboard,
    )
    user = get_user_role(update.effective_chat.id)
    role = user["role"] if user else ""
    keyboard = (
        omborchi_reply_keyboard() if role == "omborchi"
        else packer_menu_keyboard() if role == "packer"
        else admin_reply_keyboard() if role == "admin"
        else main_menu_keyboard()
    )
    await update.message.reply_text("Asosiy menyuga qaytdingiz.", reply_markup=keyboard)
    return ConversationHandler.END


# ══════════════════════════════════════════════════════════════════════════════
# ➕  KIRIM — 1. Kategoriya tanlash
# ══════════════════════════════════════════════════════════════════════════════

async def kirim_start(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    ctx.user_data.pop("inv_loc_first", None)
    ctx.user_data.pop("inv_loc_kinds", None)
    if is_catalog_ready():
        # #290: avval kirim bo'ladigan joy (konteyner) tanlanadi — amal to'liq o'sha joyda.
        await update.message.reply_text(
            "➕ *Kirim*\n\nQaysi joyga (konteynerga) kiritiladi?",
            parse_mode="Markdown",
            reply_markup=_warehouse_inline(get_warehouses(), "kl"),
        )
        return INV_IN_LOCATION
    await update.message.reply_text(
        "➕ *Kirim*\n\nQaysi kategoriya?",
        parse_mode="Markdown",
        reply_markup=InlineKeyboardMarkup([
            [
                InlineKeyboardButton("📦 Tayyor mahsulot", callback_data="kcat:finished"),
                InlineKeyboardButton("🧵 Xom ashyo",       callback_data="kcat:raw"),
            ],
            [InlineKeyboardButton("🏬 Ombor mahsuloti", callback_data="kcat:store")],
            [InlineKeyboardButton("❌ Bekor", callback_data="kcat:cancel")],
        ]),
    )
    return INV_IN_CATEGORY


async def kirim_category_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "kcat:cancel":
        await q.edit_message_text("❌ Bekor qilindi.")
        return INV_MAIN

    cat = q.data.split(":", 1)[1]  # 'finished' / 'store' / 'raw'
    # 'store' (ombor mahsuloti) inventar va harakat turi bo'yicha 'finished':
    # birlik products.unit_type dan olinadi, harakat product_type='finished' yoziladi.
    ctx.user_data["inv_product_type"] = "finished" if cat == "store" else cat

    if cat == "finished":
        # sotuv mahsulotlari — unified products jadvali
        prods = [p["name"] for p in get_sale_products()]
        label = "📦 Tayyor mahsulot tanlang:"
    elif cat == "store":
        # ombor mahsulotlari — katalogda bor, sotuv/ishlab chiqarishda yo'q
        prods = get_store_product_names()
        label = "🏬 Ombor mahsulotini tanlang:"
    else:
        # xom ashyo
        prods = get_raw_material_names()
        label = "🧵 Xom ashyo tanlang:"

    if not prods:
        await q.edit_message_text(
            "❌ Ro'yxat bo'sh.\n"
            + ("Admin panelidan sotuv mahsulotlari qo'shing." if cat == "finished"
               else "Ombor mahsulotlari topilmadi." if cat == "store"
               else "Admin panelidan xom ashyo qo'shing.")
        )
        return INV_MAIN

    token = _new_plist_token()
    ctx.user_data["inv_plist"] = (token, prods)
    await q.edit_message_text(
        label,
        reply_markup=_product_inline(prods, "kp", token),
    )
    return INV_IN_PRODUCT


def _kirim_category_kb() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([
        [
            InlineKeyboardButton("📦 Tayyor mahsulot", callback_data="kcat:finished"),
            InlineKeyboardButton("🧵 Xom ashyo",       callback_data="kcat:raw"),
        ],
        [InlineKeyboardButton("🏬 Ombor mahsuloti", callback_data="kcat:store")],
        [InlineKeyboardButton("❌ Bekor", callback_data="kcat:cancel")],
    ])


async def kirim_location_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    """Cutoverdan keyin: joy tanlandi → shu joydagi mahsulotlar (yagona manba)."""
    q = update.callback_query
    await q.answer()
    if q.data == "kl:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    parts = q.data.split(":", 2)
    ctx.user_data["inv_wh_id"] = int(parts[1])
    ctx.user_data["inv_wh_name"] = parts[2]
    ctx.user_data["inv_loc_first"] = True
    items = ledger_stock_for_warehouse(int(parts[1]))
    token = _new_plist_token()
    ctx.user_data["inv_plist"] = (token, [i["product"] for i in items])
    ctx.user_data["inv_loc_kinds"] = {i["product"]: (i.get("product_kind") or "") for i in items}
    rows = [[InlineKeyboardButton(i["product"], callback_data=f"kp:{token}:{n}")]
            for n, i in enumerate(items)]
    rows.append([InlineKeyboardButton("➕ Boshqa mahsulot (katalogdan)", callback_data="kother")])
    rows.append([InlineKeyboardButton("❌ Bekor", callback_data="kp:cancel")])
    body = _stock_list_text(items) if items else "Bu joyda hozircha mahsulot yo‘q."
    await q.edit_message_text(
        f"🏬 Joy: *{_md(parts[2])}*\n\n{body}\n\nQaysi mahsulot kiritiladi?",
        parse_mode="Markdown",
        reply_markup=InlineKeyboardMarkup(rows),
    )
    return INV_IN_PRODUCT


async def kirim_other_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    """Joyda hali yo'q mahsulot: katalogdan kategoriya bo'yicha tanlash (joy saqlanadi)."""
    q = update.callback_query
    await q.answer()
    await q.edit_message_text(
        f"🏬 Joy: *{_md(ctx.user_data.get('inv_wh_name', ''))}*\n\nQaysi kategoriya?",
        parse_mode="Markdown",
        reply_markup=_kirim_category_kb(),
    )
    return INV_IN_CATEGORY


_KIND_TO_TYPE = {"RAW_MATERIAL": "raw", "SEMI_FINISHED": "raw", "FINISHED_GOOD": "finished"}


# ── 2. Mahsulot tanlash ───────────────────────────────────────────────────────

async def kirim_product_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "kp:cancel":
        await q.edit_message_text("❌ Bekor qilindi.")
        return INV_MAIN
    product = _resolve_product_cb(q.data, ctx)
    if not product:
        await q.edit_message_text("⚠️ Tugma eskirgan. Kirimni qaytadan boshlang.")
        return INV_MAIN
    ctx.user_data["inv_product"] = product
    loc_kinds = ctx.user_data.get("inv_loc_kinds") or {}
    if ctx.user_data.get("inv_loc_first") and product in loc_kinds:
        # Joydagi ro'yxatdan tanlandi: tur katalog profilidan.
        ctx.user_data["inv_product_type"] = _KIND_TO_TYPE.get(loc_kinds[product], "finished")
    unit = get_unit_for_item(
        product,
        ctx.user_data.get("inv_product_type", "finished"),
    )
    ctx.user_data["inv_unit"] = unit
    # Mahsulot tanlangan zahoti: qaysi skladlarda borligini ogohlantiramiz
    locs = get_stock_locations(product)
    if locs:
        loc_txt = "📍 *Bu mahsulot hozir bor:*\n" + _stock_list_text(locs, key="warehouse") + "\n\n"
    else:
        loc_txt = "📍 Hozircha hech bir skladda yo'q.\n\n"
    prompt = "⚖️ Og'irlikni kiriting (kg):" if unit == "kg" else "📊 Miqdorni kiriting (dona):"
    await q.edit_message_text(
        f"📦 Mahsulot: *{_md(product)}*\n\n{loc_txt}{prompt}",
        parse_mode="Markdown",
    )
    return INV_IN_QTY


# ── 3. Miqdor ─────────────────────────────────────────────────────────────────

async def kirim_qty(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    try:
        qty = float(update.message.text.replace(",", "."))
        if qty <= 0:
            raise ValueError
    except ValueError:
        await update.message.reply_text("⚠️ Musbat son kiriting:")
        return INV_IN_QTY
    ctx.user_data["inv_qty"] = qty
    ctx.user_data["inv_bags"] = 0
    if ctx.user_data.get("inv_unit") == "kg" and is_catalog_ready():
        await update.message.reply_text("🧺 Necha qop/o‘ram? (yo‘q bo‘lsa 0)")
        return INV_IN_BAGS
    return await _kirim_ask_warehouse(update, ctx)


async def kirim_bags(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    bags = _parse_bags(update.message.text)
    if bags is None:
        await update.message.reply_text("⚠️ Qop sonini butun son bilan kiriting (0 yoki musbat):")
        return INV_IN_BAGS
    ctx.user_data["inv_bags"] = bags
    return await _kirim_ask_warehouse(update, ctx)


async def _kirim_ask_warehouse(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    if ctx.user_data.get("inv_loc_first"):
        # Joy boshida tanlangan — to'g'ridan-to'g'ri tasdiqlash.
        text, kb = _kirim_confirm_view(ctx)
        await update.message.reply_text(text, parse_mode="Markdown", reply_markup=kb)
        return INV_IN_CONFIRM
    warehouses = get_warehouses()
    product = ctx.user_data["inv_product"]
    locs = get_stock_locations(product)
    if locs:
        stock_txt = (
            f"📍 *{_md(product)}* hozir skladlarda:\n"
            + _stock_list_text(locs, key="warehouse")
            + "\n\n"
        )
    else:
        stock_txt = f"📍 *{_md(product)}* hozircha hech bir skladda yo'q.\n\n"
    await update.message.reply_text(
        stock_txt + "🏬 Qaysi skladga kiritiladi?",
        parse_mode="Markdown",
        reply_markup=_warehouse_inline(warehouses, "kw"),
    )
    return INV_IN_WAREHOUSE


# ── 4. Sklad ──────────────────────────────────────────────────────────────────

async def kirim_warehouse_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "kw:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    parts = q.data.split(":", 2)
    ctx.user_data["inv_wh_id"]   = int(parts[1])
    ctx.user_data["inv_wh_name"] = parts[2]
    text, kb = _kirim_confirm_view(ctx)
    await q.edit_message_text(text, parse_mode="Markdown", reply_markup=kb)
    return INV_IN_CONFIRM


def _kirim_confirm_view(ctx: ContextTypes.DEFAULT_TYPE) -> tuple[str, InlineKeyboardMarkup]:
    p   = ctx.user_data["inv_product"]
    qty = ctx.user_data["inv_qty"]
    wh  = ctx.user_data["inv_wh_name"]
    cat = ctx.user_data.get("inv_product_type", "finished")
    unit = ctx.user_data.get("inv_unit", "dona")
    cat_label = "📦 Tayyor mahsulot" if cat == "finished" else "🧵 Xom ashyo"
    amt_line = (
        f"⚖️ Og'irlik: *{_fmt_amt(qty)} kg*" if unit == "kg"
        else f"📊 Miqdor: *{_fmt_amt(qty)} dona*"
    )
    if unit == "kg" and is_catalog_ready():
        amt_line += f"\n🧺 Qop: *{int(ctx.user_data.get('inv_bags') or 0)}*"
    _new_op_key(ctx, "kirim")
    return (
        f"✅ *Tasdiqlang:*\n\n"
        f"Kategoriya: *{cat_label}*\n"
        f"📦 Mahsulot: *{_md(p)}*\n"
        f"{amt_line}\n"
        f"🏬 Sklad: *{_md(wh)}*",
        InlineKeyboardMarkup([[
            InlineKeyboardButton("✅ Tasdiqlash", callback_data="kconfirm:yes"),
            InlineKeyboardButton("❌ Bekor",      callback_data="kconfirm:no"),
        ]]),
    )


# ── 5. Tasdiqlash ─────────────────────────────────────────────────────────────

async def kirim_confirm_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data != "kconfirm:yes":
        await q.edit_message_text("❌ Bekor qilindi.")
        return INV_MAIN
    user       = get_user_role(update.effective_chat.id)
    created_by = user["worker_name"] if user else str(update.effective_chat.id)
    cat        = ctx.user_data.get("inv_product_type", "finished")
    unit       = ctx.user_data.get("inv_unit", "dona")
    qty        = ctx.user_data["inv_qty"]
    if unit == "kg":
        ok = record_movement(
            product=ctx.user_data["inv_product"],
            quantity=0,
            movement_type="IN",
            from_warehouse_id=None,
            to_warehouse_id=ctx.user_data["inv_wh_id"],
            note=f"Bot kirim: {qty} kg",
            created_by=created_by,
            chat_id=update.effective_chat.id,
            product_type=cat,
            weight_kg=qty,
            bags=int(ctx.user_data.get("inv_bags") or 0),
            idempotency_key=ctx.user_data.get("inv_op_key"),
        )
    else:
        ok = record_movement(
            product=ctx.user_data["inv_product"],
            quantity=qty,
            movement_type="IN",
            from_warehouse_id=None,
            to_warehouse_id=ctx.user_data["inv_wh_id"],
            note=f"Bot kirim: {qty} dona",
            created_by=created_by,
            chat_id=update.effective_chat.id,
            product_type=cat,
            idempotency_key=ctx.user_data.get("inv_op_key"),
        )
    cat_label = "📦 Tayyor mahsulot" if cat == "finished" else "🧵 Xom ashyo"
    if ok:
        await q.edit_message_text(
            f"✅ *Kirim qabul qilindi!*\n\n"
            f"{cat_label}\n"
            f"📦 {_md(ctx.user_data['inv_product'])} — {_fmt_amt(qty)} {unit}\n"
            f"🏬 {_md(ctx.user_data['inv_wh_name'])}",
            parse_mode="Markdown",
        )
    else:
        await q.edit_message_text("❌ Xatolik yuz berdi.")
    return INV_MAIN


# ══════════════════════════════════════════════════════════════════════════════
# ➖  CHIQIM
# ══════════════════════════════════════════════════════════════════════════════

async def chiqim_start(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    warehouses = get_warehouses()
    await update.message.reply_text(
        "➖ *Chiqim*\n\nQaysi skladdan chiqariladi?",
        parse_mode="Markdown",
        reply_markup=_warehouse_inline(warehouses, "cw"),
    )
    return INV_OUT_WAREHOUSE


async def chiqim_warehouse_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "cw:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    parts = q.data.split(":", 2)
    ctx.user_data["inv_from_id"]   = int(parts[1])
    ctx.user_data["inv_from_name"] = parts[2]
    if is_catalog_ready():
        # Yagona manba: joy × product_id (stock_by_location); tanlov ID bo'yicha.
        items = ledger_stock_for_warehouse(int(parts[1]))
        if not items:
            await q.edit_message_text("⚠️ Bu skladda mahsulot yo'q.")
            return INV_MAIN
        token = _new_plist_token()
        ctx.user_data["inv_plist"] = (token, [str(int(i["product_id"])) for i in items])
        await q.edit_message_text(
            f"🏬 Sklad: *{_md(parts[2])}*\n\n{_stock_list_text(items)}\n\nMahsulotni tanlang:",
            parse_mode="Markdown",
            reply_markup=InlineKeyboardMarkup(
                [[InlineKeyboardButton(i["product"], callback_data=f"cp:{token}:{n}")]
                 for n, i in enumerate(items)]
                + [[InlineKeyboardButton("❌ Bekor", callback_data="cp:cancel")]]),
        )
        return INV_OUT_PRODUCT
    items = get_stock_for_warehouse(int(parts[1]))
    if not items:
        await q.edit_message_text("⚠️ Bu skladda mahsulot yo'q.")
        return INV_MAIN
    products = [i["product"] for i in items]
    token = _new_plist_token()
    ctx.user_data["inv_plist"] = (token, products)
    await q.edit_message_text(
        f"🏬 Sklad: *{_md(parts[2])}*\n\n{_stock_list_text(items)}\n\nMahsulotni tanlang:",
        parse_mode="Markdown",
        reply_markup=_product_inline(products, "cp", token),
    )
    return INV_OUT_PRODUCT


async def chiqim_product_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "cp:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    product = _resolve_product_cb(q.data, ctx)
    if not product:
        await q.edit_message_text("⚠️ Tugma eskirgan. Chiqimni qaytadan boshlang.")
        return INV_MAIN
    if is_catalog_ready():
        from .production_issue import show_purposes
        if not product.isdigit():  # cutovergacha yuborilgan nom-asosli tugma
            await q.edit_message_text("⚠️ Tugma eskirgan. Chiqimni qaytadan boshlang.")
            return INV_MAIN
        return await show_purposes(q, ctx, ctx.user_data["inv_from_id"],
                                   ctx.user_data["inv_from_name"], int(product))
    ctx.user_data["inv_product"] = product
    line = get_inventory_line(ctx.user_data["inv_from_id"], ctx.user_data["inv_product"])
    qty_av = float(line["quantity"] or 0) if line else 0.0
    w_av   = float(line["weight_kg"] or 0) if line else 0.0
    unit = "kg" if (line and (line["unit_type"] == "kg" or (qty_av <= 0 and w_av > 0))) else "dona"
    ctx.user_data["inv_unit"]  = unit
    ctx.user_data["inv_avail"] = w_av if unit == "kg" else qty_av
    prompt = (
        f"⚖️ Og'irlik kiriting (bor: {_fmt_amt(w_av)} kg):" if unit == "kg"
        else f"📊 Miqdor kiriting (bor: {_fmt_amt(qty_av)} dona):"
    )
    await q.edit_message_text(
        f"📦 *{_md(ctx.user_data['inv_product'])}*\n\n{prompt}",
        parse_mode="Markdown",
    )
    return INV_OUT_QTY


async def chiqim_qty(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    try:
        qty = float(update.message.text.replace(",", "."))
        if qty <= 0:
            raise ValueError
    except ValueError:
        await update.message.reply_text("⚠️ Musbat son kiriting:")
        return INV_OUT_QTY
    unit  = ctx.user_data.get("inv_unit", "dona")
    avail = float(ctx.user_data.get("inv_avail") or 0)
    if qty > avail + 1e-9:
        await update.message.reply_text(
            f"⚠️ Skladda faqat {_fmt_amt(avail)} {unit} bor. Qaytadan kiriting:"
        )
        return INV_OUT_QTY
    ctx.user_data["inv_qty"] = qty
    p  = ctx.user_data["inv_product"]
    wh = ctx.user_data["inv_from_name"]
    await update.message.reply_text(
        f"✅ *Tasdiqlang:*\n\n📦 {_md(p)}\n📊 {_fmt_amt(qty)} {unit}\n🏬 {_md(wh)} dan chiqim",
        parse_mode="Markdown",
        reply_markup=InlineKeyboardMarkup([[
            InlineKeyboardButton("✅ Tasdiqlash", callback_data="cconfirm:yes"),
            InlineKeyboardButton("❌ Bekor",      callback_data="cconfirm:no"),
        ]]),
    )
    return INV_OUT_CONFIRM


async def chiqim_confirm_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data != "cconfirm:yes":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    user       = get_user_role(update.effective_chat.id)
    created_by = user["worker_name"] if user else str(update.effective_chat.id)
    # product_type ni inventory jadvalidan olamiz
    items = get_stock_for_warehouse(ctx.user_data["inv_from_id"])
    pt = "finished"
    for i in items:
        if i["product"] == ctx.user_data["inv_product"]:
            pt = i.get("product_type", "finished")
            break
    unit = ctx.user_data.get("inv_unit", "dona")
    qty  = ctx.user_data["inv_qty"]
    if unit == "kg":
        ok = record_movement(
            product=ctx.user_data["inv_product"],
            quantity=0,
            movement_type="OUT",
            from_warehouse_id=ctx.user_data["inv_from_id"],
            to_warehouse_id=None,
            note=f"Bot chiqim: {qty} kg",
            created_by=created_by,
            chat_id=update.effective_chat.id,
            product_type=pt,
            weight_kg=qty,
        )
    else:
        ok = record_movement(
            product=ctx.user_data["inv_product"],
            quantity=qty,
            movement_type="OUT",
            from_warehouse_id=ctx.user_data["inv_from_id"],
            to_warehouse_id=None,
            note=f"Bot chiqim: {qty} dona",
            created_by=created_by,
            chat_id=update.effective_chat.id,
            product_type=pt,
        )
    if ok:
        await q.edit_message_text(
            f"✅ *Chiqim amalga oshirildi!*\n\n"
            f"📦 {_md(ctx.user_data['inv_product'])} — {_fmt_amt(qty)} {unit}\n"
            f"🏬 {_md(ctx.user_data['inv_from_name'])}",
            parse_mode="Markdown",
        )
    else:
        line = get_inventory_line(ctx.user_data["inv_from_id"], ctx.user_data["inv_product"])
        avail_now = 0.0
        if line:
            avail_now = float(line["weight_kg"] or 0) if unit == "kg" else float(line["quantity"] or 0)
        await q.edit_message_text(
            f"❌ Bajarilmadi: skladda yetarli qoldiq yo'q.\n"
            f"Hozir bor: {_fmt_amt(avail_now)} {unit}, so'ralgan: {_fmt_amt(qty)} {unit}.\n"
            f"Qoldiq boshqa amal bilan o'zgargan bo'lishi mumkin — qaytadan urinib ko'ring."
        )
    return INV_MAIN


# ══════════════════════════════════════════════════════════════════════════════
# 🔄  SKLADLARARO O'TKAZISH
# ══════════════════════════════════════════════════════════════════════════════

async def transfer_start(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    warehouses = get_warehouses()
    await update.message.reply_text(
        "🔄 *Skladlararo o'tkazish*\n\nQayerdan?",
        parse_mode="Markdown",
        reply_markup=_warehouse_inline(warehouses, "tf"),
    )
    return INV_TR_FROM


async def transfer_from_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "tf:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    parts = q.data.split(":", 2)
    ctx.user_data["inv_from_id"]   = int(parts[1])
    ctx.user_data["inv_from_name"] = parts[2]
    items = get_stock_for_warehouse(int(parts[1]))
    if not items:
        await q.edit_message_text(f"⚠️ *{_md(parts[2])}* da mahsulot yo'q.", parse_mode="Markdown")
        return INV_MAIN
    products = [i["product"] for i in items]
    token = _new_plist_token()
    ctx.user_data["inv_plist"] = (token, products)
    await q.edit_message_text(
        f"🏬 Dan: *{_md(parts[2])}*\n\n{_stock_list_text(items)}\n\nMahsulot tanlang:",
        parse_mode="Markdown",
        reply_markup=_product_inline(products, "tp", token),
    )
    return INV_TR_PRODUCT


async def transfer_product_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "tp:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    product = _resolve_product_cb(q.data, ctx)
    if not product:
        await q.edit_message_text("⚠️ Tugma eskirgan. O'tkazishni qaytadan boshlang.")
        return INV_MAIN
    return await _transfer_ask_qty(q, ctx, product)


async def start_transfer_from_chiqim(q, ctx, wh_id: int, wh_name: str, product: str) -> int:
    """«➖ Chiqim → 🔄 Ko‘chirish»: mavjud o'tkazish oqimiga manba va mahsulot bilan kiradi."""
    ctx.user_data["inv_from_id"] = wh_id
    ctx.user_data["inv_from_name"] = wh_name
    return await _transfer_ask_qty(q, ctx, product)


async def _transfer_ask_qty(q, ctx, product: str) -> int:
    ctx.user_data["inv_product"] = product
    line = get_inventory_line(ctx.user_data["inv_from_id"], ctx.user_data["inv_product"])
    qty_av = float(line["quantity"] or 0) if line else 0.0
    w_av   = float(line["weight_kg"] or 0) if line else 0.0
    unit = "kg" if (line and (line["unit_type"] == "kg" or (qty_av <= 0 and w_av > 0))) else "dona"
    ctx.user_data["inv_unit"]  = unit
    ctx.user_data["inv_avail"] = w_av if unit == "kg" else qty_av
    ctx.user_data["inv_avail_bags"] = qty_av
    prompt = (
        f"⚖️ Og'irlik kiriting (bor: {_fmt_amt(w_av)} kg):" if unit == "kg"
        else f"📊 Miqdor kiriting (bor: {_fmt_amt(qty_av)} dona):"
    )
    await q.edit_message_text(
        f"📦 *{_md(ctx.user_data['inv_product'])}*\n\n{prompt}",
        parse_mode="Markdown",
    )
    return INV_TR_QTY


async def transfer_qty(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    try:
        qty = float(update.message.text.replace(",", "."))
        if qty <= 0:
            raise ValueError
    except ValueError:
        await update.message.reply_text("⚠️ Musbat son kiriting:")
        return INV_TR_QTY
    unit  = ctx.user_data.get("inv_unit", "dona")
    avail = float(ctx.user_data.get("inv_avail") or 0)
    if qty > avail + 1e-9:
        await update.message.reply_text(
            f"⚠️ Skladda faqat {_fmt_amt(avail)} {unit} bor. Qaytadan kiriting:"
        )
        return INV_TR_QTY
    ctx.user_data["inv_qty"] = qty
    ctx.user_data["inv_bags"] = 0
    if unit == "kg" and is_catalog_ready():
        await update.message.reply_text(
            f"🧺 Necha qop/o‘ram? (bor: {_fmt_amt(ctx.user_data.get('inv_avail_bags') or 0)}; yo‘q bo‘lsa 0)")
        return INV_TR_BAGS
    return await _transfer_ask_target(update, ctx)


async def transfer_bags(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    bags = _parse_bags(update.message.text)
    if bags is None or bags > float(ctx.user_data.get("inv_avail_bags") or 0) + 1e-9:
        await update.message.reply_text("⚠️ Qop soni butun son va mavjuddan oshmasin. Qaytadan kiriting:")
        return INV_TR_BAGS
    ctx.user_data["inv_bags"] = bags
    return await _transfer_ask_target(update, ctx)


async def _transfer_ask_target(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    warehouses = [w for w in get_warehouses() if w["id"] != ctx.user_data.get("inv_from_id")]
    await update.message.reply_text(
        "🏬 Qayerga o'tkaziladi?",
        reply_markup=_warehouse_inline(warehouses, "tt"),
    )
    return INV_TR_TO


async def transfer_to_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "tt:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    parts = q.data.split(":", 2)
    ctx.user_data["inv_to_id"]   = int(parts[1])
    ctx.user_data["inv_to_name"] = parts[2]
    p   = ctx.user_data["inv_product"]
    qty = ctx.user_data["inv_qty"]
    frm = ctx.user_data["inv_from_name"]
    to  = ctx.user_data["inv_to_name"]
    unit = ctx.user_data.get("inv_unit", "dona")
    bags_line = (f"\n🧺 Qop: {int(ctx.user_data.get('inv_bags') or 0)}"
                 if unit == "kg" and is_catalog_ready() else "")
    _new_op_key(ctx, "transfer")
    await q.edit_message_text(
        f"✅ *Tasdiqlang:*\n\n📦 {_md(p)}\n📊 {_fmt_amt(qty)} {unit}{bags_line}\n🏬 {_md(frm)} → {_md(to)}",
        parse_mode="Markdown",
        reply_markup=InlineKeyboardMarkup([[
            InlineKeyboardButton("✅ Tasdiqlash", callback_data="tconfirm:yes"),
            InlineKeyboardButton("❌ Bekor",      callback_data="tconfirm:no"),
        ]]),
    )
    return INV_TR_CONFIRM


async def transfer_confirm_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data != "tconfirm:yes":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    user       = get_user_role(update.effective_chat.id)
    created_by = user["worker_name"] if user else str(update.effective_chat.id)
    items = get_stock_for_warehouse(ctx.user_data["inv_from_id"])
    pt = "finished"
    for i in items:
        if i["product"] == ctx.user_data["inv_product"]:
            pt = i.get("product_type", "finished")
            break
    unit = ctx.user_data.get("inv_unit", "dona")
    qty  = ctx.user_data["inv_qty"]
    if unit == "kg":
        ok = record_movement(
            product=ctx.user_data["inv_product"],
            quantity=0,
            movement_type="TRANSFER",
            from_warehouse_id=ctx.user_data["inv_from_id"],
            to_warehouse_id=ctx.user_data["inv_to_id"],
            note=f"Bot o'tkazma: {qty} kg",
            created_by=created_by,
            chat_id=update.effective_chat.id,
            product_type=pt,
            weight_kg=qty,
            bags=int(ctx.user_data.get("inv_bags") or 0),
            idempotency_key=ctx.user_data.get("inv_op_key"),
        )
    else:
        ok = record_movement(
            product=ctx.user_data["inv_product"],
            quantity=qty,
            movement_type="TRANSFER",
            from_warehouse_id=ctx.user_data["inv_from_id"],
            to_warehouse_id=ctx.user_data["inv_to_id"],
            note=f"Bot o'tkazma: {qty} dona",
            created_by=created_by,
            chat_id=update.effective_chat.id,
            product_type=pt,
            idempotency_key=ctx.user_data.get("inv_op_key"),
        )
    if ok:
        await q.edit_message_text(
            f"✅ *O'tkazma amalga oshirildi!*\n\n"
            f"📦 {_md(ctx.user_data['inv_product'])} — {_fmt_amt(qty)} {unit}\n"
            f"🏬 {_md(ctx.user_data['inv_from_name'])} → {_md(ctx.user_data['inv_to_name'])}",
            parse_mode="Markdown",
        )
    else:
        line = get_inventory_line(ctx.user_data["inv_from_id"], ctx.user_data["inv_product"])
        avail_now = 0.0
        if line:
            avail_now = float(line["weight_kg"] or 0) if unit == "kg" else float(line["quantity"] or 0)
        await q.edit_message_text(
            f"❌ Bajarilmadi: skladda yetarli qoldiq yo'q.\n"
            f"Hozir bor: {_fmt_amt(avail_now)} {unit}, so'ralgan: {_fmt_amt(qty)} {unit}.\n"
            f"Qoldiq boshqa amal bilan o'zgargan bo'lishi mumkin — qaytadan urinib ko'ring."
        )
    return INV_MAIN


# ══════════════════════════════════════════════════════════════════════════════
# ✏️  KONTEYNERNI TO'G'RILASH (qayta sanash / to'kilish tuzatishi)
# Bot inventarni o'zi o'zgartirmaydi — Node API (/ombor/adjust) orqali o'tadi,
# shunda miqdor VA og'irlik (kg) bir amalda halol to'g'rilanadi.
# ══════════════════════════════════════════════════════════════════════════════

@_superadmin_only
async def adjust_start(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    containers = get_containers()
    if not containers:
        await update.message.reply_text("⚠️ Konteyner topilmadi.", reply_markup=_inv_main_kb())
        return INV_MAIN
    await update.message.reply_text(
        "✏️ *Konteynerni to'g'rilash*\n\nQaysi konteyner?",
        parse_mode="Markdown",
        reply_markup=_warehouse_inline(containers, "aw"),
    )
    return INV_ADJ_CONTAINER


@_superadmin_only
async def adjust_container_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "aw:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    parts = q.data.split(":", 2)
    ctx.user_data["adj_wh_id"]   = int(parts[1])
    ctx.user_data["adj_wh_name"] = parts[2]
    items = get_stock_for_warehouse(int(parts[1]))
    if not items:
        await q.edit_message_text(f"⚠️ *{parts[2]}* bo'sh.", parse_mode="Markdown")
        return INV_MAIN
    products = [i["product"] for i in items]
    token = _new_plist_token()
    ctx.user_data["inv_plist"] = (token, products)
    await q.edit_message_text(
        f"🏬 Konteyner: *{parts[2]}*\n\nMahsulotni tanlang:",
        parse_mode="Markdown",
        reply_markup=_product_inline(products, "ap", token),
    )
    return INV_ADJ_PRODUCT


@_superadmin_only
async def adjust_product_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "ap:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    product = _resolve_product_cb(q.data, ctx)
    if not product:
        await q.edit_message_text("⚠️ Tugma eskirgan. To'g'rilashni qaytadan boshlang.")
        return INV_MAIN
    line = get_inventory_line(ctx.user_data["adj_wh_id"], product)
    if not line:
        await q.edit_message_text("⚠️ Mahsulot bu konteynerda topilmadi.")
        return INV_MAIN
    unit = str(line.get("unit_type") or "dona").lower()
    ctx.user_data["adj_product"]    = product
    ctx.user_data["adj_unit"]       = unit
    ctx.user_data["adj_old_qty"]    = float(line["quantity"] or 0)
    ctx.user_data["adj_old_weight"] = float(line["weight_kg"] or 0)
    ctx.user_data.pop("adj_weight", None)

    txt = (
        f"📦 *{product}*\n"
        f"Joriy miqdor: *{ctx.user_data['adj_old_qty']:g}*"
    )
    txt += f"\nJoriy og'irlik: *{ctx.user_data['adj_old_weight']:g} kg*"
    txt += "\n\nTo'g'ri miqdorni kiriting:"
    await q.edit_message_text(txt, parse_mode="Markdown")
    return INV_ADJ_QTY


@_superadmin_only
async def adjust_qty(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    try:
        qty = float(update.message.text.replace(",", "."))
        if qty < 0:
            raise ValueError
    except ValueError:
        await update.message.reply_text("⚠️ 0 yoki musbat son kiriting:")
        return INV_ADJ_QTY
    ctx.user_data["adj_qty"] = qty
    if str(ctx.user_data.get("adj_wh_name", "")).strip().upper() == "C-03" and qty != ctx.user_data["adj_old_qty"]:
        await update.message.reply_text("C-03 da dona sonini o'zgartirmaymiz. Joriy dona sonini kiriting:")
        return INV_ADJ_QTY
    await update.message.reply_text("⚖️ To'g'ri JAMI og'irlikni kiriting (kg, 0 yoki musbat son):")
    return INV_ADJ_WEIGHT


@_superadmin_only
async def adjust_weight(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    parsed = _parse_decimal((update.message.text or "").replace(",", "."), positive=False, scale=3)
    if parsed is None:
        await update.message.reply_text("⚠️ 0 yoki musbat kg kiriting (3 kasr xonasigacha):")
        return INV_ADJ_WEIGHT
    w = float(parsed)
    ctx.user_data["adj_weight"] = w
    return await _adjust_show_confirm(update, ctx)


async def _adjust_show_confirm(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    unit = ctx.user_data.get("adj_unit", "dona")
    lines = [
        "✅ *Tasdiqlang:*\n",
        f"🏬 Konteyner: *{ctx.user_data['adj_wh_name']}*",
        f"📦 Mahsulot: *{ctx.user_data['adj_product']}*",
        f"📊 Miqdor: {ctx.user_data['adj_old_qty']:g} → *{ctx.user_data['adj_qty']:g}*",
    ]
    if "adj_weight" in ctx.user_data:
        lines.append(
            f"⚖️ Og'irlik: {ctx.user_data['adj_old_weight']:g} → *{ctx.user_data['adj_weight']:g} kg*"
        )
    await update.message.reply_text(
        "\n".join(lines),
        parse_mode="Markdown",
        reply_markup=InlineKeyboardMarkup([[
            InlineKeyboardButton("✅ Tasdiqlash", callback_data="aconfirm:yes"),
            InlineKeyboardButton("❌ Bekor",      callback_data="aconfirm:no"),
        ]]),
    )
    return INV_ADJ_CONFIRM


@_superadmin_only
async def adjust_confirm_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data != "aconfirm:yes":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    user = get_user_role(update.effective_chat.id)
    who  = user["worker_name"] if user else str(update.effective_chat.id)
    unit = ctx.user_data.get("adj_unit", "dona")
    weight = ctx.user_data.get("adj_weight")

    ok, err = adjust_inventory(
        warehouse_id=ctx.user_data["adj_wh_id"],
        product=ctx.user_data["adj_product"],
        qty=ctx.user_data["adj_qty"],
        weight_kg=weight,
        note=f"Bot orqali tuzatish: {who}",
        operator=who,
        chat_id=update.effective_chat.id,
        expected_weight_kg=ctx.user_data.get("adj_old_weight"),
    )
    if ok:
        msg = (
            f"✅ *To'g'rilandi!*\n\n"
            f"🏬 {ctx.user_data['adj_wh_name']}\n"
            f"📦 {ctx.user_data['adj_product']} — {ctx.user_data['adj_qty']:g}"
        )
        if weight is not None:
            msg += f"\n⚖️ {weight:g} kg"
        await q.edit_message_text(msg, parse_mode="Markdown")
    else:
        reason = err or "nomalum"
        await q.edit_message_text(f"❌ Xatolik: {reason}")
    return INV_MAIN


# ══════════════════════════════════════════════════════════════════════════════
# 🧵  XOM ASHYONI TO'G'RILASH (qayta sanash / to'kilish tuzatishi)
# Bot raw_materials ni o'zi o'zgartirmaydi — Node API (/ombor/raw-adjust) orqali
# o'tadi: yangi qiymat ABSOLYUT o'rnatiladi va delta IN/OUT log qilinadi.
# ══════════════════════════════════════════════════════════════════════════════

def _raw_material_inline(materials: list[dict], prefix: str) -> InlineKeyboardMarkup:
    """Har bir xom ashyo alohida qatorda — uzun nomlar to'liq ko'rinadi."""
    rows = [
        [InlineKeyboardButton(m["name"], callback_data=f"{prefix}:{m['id']}")]
        for m in materials
    ]
    rows.append([InlineKeyboardButton("❌ Bekor", callback_data=f"{prefix}:cancel")])
    return InlineKeyboardMarkup(rows)


@_superadmin_only
async def raw_adjust_start(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    materials = get_raw_materials_full()
    if not materials:
        await update.message.reply_text("⚠️ Xom ashyo topilmadi.", reply_markup=_inv_main_kb())
        return INV_MAIN
    await update.message.reply_text(
        "🧵 *Xom ashyoni to'g'rilash*\n\nQaysi xom ashyo?",
        parse_mode="Markdown",
        reply_markup=_raw_material_inline(materials, "rm"),
    )
    return INV_RADJ_MATERIAL


@_superadmin_only
async def raw_adjust_material_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data == "rm:cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    material_id = int(q.data.split(":", 1)[1])
    mat = get_raw_material_by_id(material_id)
    if not mat:
        await q.edit_message_text("⚠️ Xom ashyo topilmadi.")
        return INV_MAIN
    ctx.user_data["radj_id"]    = material_id
    ctx.user_data["radj_name"]  = mat["name"]
    ctx.user_data["radj_unit"]  = mat["unit"] or "kg"
    ctx.user_data["radj_old"]   = float(mat["current_stock"] or 0)
    await q.edit_message_text(
        f"🧵 *{mat['name']}*\n"
        f"Joriy zahira: *{ctx.user_data['radj_old']:g} {ctx.user_data['radj_unit']}*\n\n"
        f"To'g'ri zahirani kiriting:",
        parse_mode="Markdown",
    )
    return INV_RADJ_STOCK


@_superadmin_only
async def raw_adjust_stock(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    try:
        stock = float(update.message.text.replace(",", "."))
        if stock < 0:
            raise ValueError
    except ValueError:
        await update.message.reply_text("⚠️ 0 yoki musbat son kiriting:")
        return INV_RADJ_STOCK
    ctx.user_data["radj_stock"] = stock
    await update.message.reply_text(
        "✅ *Tasdiqlang:*\n\n"
        f"🧵 Xom ashyo: *{ctx.user_data['radj_name']}*\n"
        f"📊 Zahira: {ctx.user_data['radj_old']:g} → *{stock:g} {ctx.user_data['radj_unit']}*",
        parse_mode="Markdown",
        reply_markup=InlineKeyboardMarkup([[
            InlineKeyboardButton("✅ Tasdiqlash", callback_data="raconfirm:yes"),
            InlineKeyboardButton("❌ Bekor",      callback_data="raconfirm:no"),
        ]]),
    )
    return INV_RADJ_CONFIRM


@_superadmin_only
async def raw_adjust_confirm_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    if q.data != "raconfirm:yes":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    user = get_user_role(update.effective_chat.id)
    who  = user["worker_name"] if user else str(update.effective_chat.id)
    ok, err = adjust_raw_material(
        material_id=ctx.user_data["radj_id"],
        stock=ctx.user_data["radj_stock"],
        note=f"Bot orqali tuzatish: {who}",
        operator=who,
    )
    if ok:
        await q.edit_message_text(
            f"✅ *To'g'rilandi!*\n\n"
            f"🧵 {ctx.user_data['radj_name']} — "
            f"{ctx.user_data['radj_stock']:g} {ctx.user_data['radj_unit']}",
            parse_mode="Markdown",
        )
    else:
        reason = err or "nomalum"
        await q.edit_message_text(f"❌ Xatolik: {reason}")
    return INV_MAIN


# ══════════════════════════════════════════════════════════════════════════════
# 📋  QOLDIQLAR — kategoriya bo'yicha ajratilgan
# ══════════════════════════════════════════════════════════════════════════════

def _stock_message_chunks(text: str, limit: int = 3500) -> list[str]:
    """Keep every character; bound UTF-16 length even for emoji-heavy names."""
    chunks, current, size = [], "", 0
    for line in text.splitlines(keepends=True):
        units = len(line.encode("utf-16-le")) // 2
        if size + units > limit and current:
            chunks.append(current)
            current, size = "", 0
        for char in line:
            units = len(char.encode("utf-16-le")) // 2
            if size + units > limit:
                chunks.append(current)
                current, size = "", 0
            current += char
            size += units
    if current:
        chunks.append(current)
    return chunks


async def qoldiqlar(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    data = get_stock_by_warehouse_typed()
    finished = data.get("finished", [])
    raw      = data.get("raw", [])

    if not finished and not raw:
        await update.message.reply_text("📋 Ombor bo'sh.", reply_markup=_inv_main_kb())
        return INV_MAIN

    lines = ["📋 Ombor Qoldiqlari\n"]

    # Tayyor mahsulotlar
    if finished:
        lines.append("📦 Tayyor mahsulotlar")
        groups: dict = {}
        for r in finished:
            wh = r["warehouse_name"]
            groups.setdefault(wh, []).append(r)
        for wh, items in groups.items():
            lines.append(f"  🏬 {wh}")
            for i in items:
                lines.append(f"    • {i['product']} — {_stock_line(i)}")
        lines.append("")

    # Xom ashyo
    if raw:
        lines.append("🧵 Xom ashyo")
        groups2: dict = {}
        for r in raw:
            wh = r["warehouse_name"]
            groups2.setdefault(wh, []).append(r)
        for wh, items in groups2.items():
            lines.append(f"  🏬 {wh}")
            for i in items:
                lines.append(f"    • {i['product']} — {_stock_line(i)}")

    chunks = _stock_message_chunks("\n".join(lines))
    for index, text in enumerate(chunks):
        await update.message.reply_text(
            text,
            parse_mode=None,
            reply_markup=_inv_main_kb(update.effective_chat.id) if index == len(chunks) - 1 else None,
        )
    return INV_MAIN


# ══════════════════════════════════════════════════════════════════════════════
# 📜  HARAKATLAR TARIXI
# ══════════════════════════════════════════════════════════════════════════════

async def tarix(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    rows = get_recent_movements(15)
    if not rows:
        await update.message.reply_text("📜 Harakatlar yo'q.", reply_markup=_inv_main_kb())
        return INV_MAIN

    icons = {"IN": "➕", "OUT": "➖", "TRANSFER": "🔄"}
    lines = ["📜 *Oxirgi harakatlar*\n"]
    for r in rows:
        icon = icons.get(r["movement_type"], "•")
        t    = r["created_at"]
        time_str = t.strftime("%d/%m %H:%M") if hasattr(t, "strftime") else str(t)[:16]
        pt_icon = "📦" if r.get("product_type") == "finished" else "🧵"
        if r["movement_type"] == "IN":
            where = f"→ {r['to_wh']}"
        elif r["movement_type"] == "OUT":
            where = f"← {r['from_wh']}"
        else:
            where = f"{r['from_wh']} → {r['to_wh']}"
        qty_v = float(r["quantity"] or 0)
        w_v   = float(r.get("weight_kg") or 0)
        if r.get("product_type") == "raw":
            amount = f"{_fmt_amt(qty_v if qty_v > 0 else w_v)} kg"
        elif qty_v > 0:
            amount = f"{_fmt_amt(qty_v)} dona"
        elif w_v > 0:
            amount = f"{_fmt_amt(w_v)} kg"
        else:
            amount = "0"
        lines.append(f"{icon}{pt_icon} `{time_str}` | *{r['product']}* {amount} | {where}")

    await update.message.reply_text(
        "\n".join(lines),
        parse_mode="Markdown",
        reply_markup=_inv_main_kb(),
    )
    return INV_MAIN


# ══════════════════════════════════════════════════════════════════════════════
# BUILD
# ══════════════════════════════════════════════════════════════════════════════

def build_inventory_handler() -> ConversationHandler:
    from telegram.ext import filters as f

    OMBOR_TEXT = f.Regex(r"^🏬 Ombor$")
    from .production_issue import production_states

    return ConversationHandler(
        entry_points=[MessageHandler(OMBOR_TEXT, ombor_entry)],
        states={
            INV_MAIN: [
                MessageHandler(f.Regex(r"^🛒 Tashqi xarid kirimi$"),    external_purchase_start),
                MessageHandler(f.Regex(r"^➕ Kirim$"),                  kirim_start),
                MessageHandler(f.Regex(r"^➖ Chiqim$"),                 chiqim_start),
                MessageHandler(f.Regex(r"^🔄 Skladlararo o'tkazish$"), transfer_start),
                MessageHandler(f.Regex(r"^✏️ Konteynerni to'g'rilash$"), adjust_start),
                MessageHandler(f.Regex(r"^🧵 Xom ashyoni to'g'rilash$"), raw_adjust_start),
                MessageHandler(f.Regex(r"^📋 Qoldiqlar$"),              qoldiqlar),
                MessageHandler(f.Regex(r"^📜 Harakatlar tarixi$"),      tarix),
                MessageHandler(f.Regex(r"^🔙 Asosiy menyu$"),           ombor_back),
            ],
            INV_IN_CATEGORY:  [CallbackQueryHandler(kirim_category_cb,  pattern=r"^kcat:")],
            INV_IN_LOCATION:  [CallbackQueryHandler(kirim_location_cb,  pattern=r"^kl:")],
            INV_IN_PRODUCT:   [CallbackQueryHandler(kirim_product_cb,   pattern=r"^kp:"),
                               CallbackQueryHandler(kirim_other_cb,     pattern=r"^kother$")],
            INV_IN_QTY:       [MessageHandler(f.TEXT & ~f.COMMAND,      kirim_qty)],
            INV_IN_BAGS:      [MessageHandler(f.TEXT & ~f.COMMAND,      kirim_bags)],
            INV_IN_WAREHOUSE: [CallbackQueryHandler(kirim_warehouse_cb, pattern=r"^kw:")],
            INV_IN_CONFIRM:   [CallbackQueryHandler(kirim_confirm_cb,   pattern=r"^kconfirm:")],

            INV_OUT_WAREHOUSE: [CallbackQueryHandler(chiqim_warehouse_cb, pattern=r"^cw:")],
            INV_OUT_PRODUCT:   [CallbackQueryHandler(chiqim_product_cb,   pattern=r"^cp:")],
            INV_OUT_QTY:       [MessageHandler(f.TEXT & ~f.COMMAND,       chiqim_qty)],
            INV_OUT_CONFIRM:   [CallbackQueryHandler(chiqim_confirm_cb,   pattern=r"^cconfirm:")],

            INV_TR_FROM:    [CallbackQueryHandler(transfer_from_cb,    pattern=r"^tf:")],
            INV_TR_PRODUCT: [CallbackQueryHandler(transfer_product_cb, pattern=r"^tp:")],
            INV_TR_QTY:     [MessageHandler(f.TEXT & ~f.COMMAND,       transfer_qty)],
            INV_TR_BAGS:    [MessageHandler(f.TEXT & ~f.COMMAND,       transfer_bags)],
            INV_TR_TO:      [CallbackQueryHandler(transfer_to_cb,      pattern=r"^tt:")],
            INV_TR_CONFIRM: [CallbackQueryHandler(transfer_confirm_cb, pattern=r"^tconfirm:")],

            INV_ADJ_CONTAINER: [CallbackQueryHandler(adjust_container_cb, pattern=r"^aw:")],
            INV_ADJ_PRODUCT:   [CallbackQueryHandler(adjust_product_cb,   pattern=r"^ap:")],
            INV_ADJ_QTY:       [MessageHandler(f.TEXT & ~f.COMMAND,       adjust_qty)],
            INV_ADJ_WEIGHT:    [MessageHandler(f.TEXT & ~f.COMMAND,       adjust_weight)],
            INV_ADJ_CONFIRM:   [CallbackQueryHandler(adjust_confirm_cb,   pattern=r"^aconfirm:")],

            INV_RADJ_MATERIAL: [CallbackQueryHandler(raw_adjust_material_cb, pattern=r"^rm:")],
            INV_RADJ_STOCK:    [MessageHandler(f.TEXT & ~f.COMMAND,         raw_adjust_stock)],
            INV_RADJ_CONFIRM:  [CallbackQueryHandler(raw_adjust_confirm_cb, pattern=r"^raconfirm:")],
            INV_EXT_PRODUCT:   [CallbackQueryHandler(external_product_cb, pattern=r"^extp:")],
            INV_EXT_SUPPLIER:  [MessageHandler(f.TEXT & ~f.COMMAND, external_supplier)],
            INV_EXT_QTY:       [MessageHandler(f.TEXT & ~f.COMMAND, external_quantity)],
            INV_EXT_WEIGHT:    [MessageHandler(f.TEXT & ~f.COMMAND, external_weight)],
            INV_EXT_COST:      [CallbackQueryHandler(external_cost_cb, pattern=r"^extcost:"),
                                MessageHandler(f.TEXT & ~f.COMMAND, external_cost)],
            INV_EXT_REFERENCE: [MessageHandler(f.TEXT & ~f.COMMAND, external_reference)],
            INV_EXT_CONFIRM:   [CallbackQueryHandler(external_confirm_cb, pattern=r"^extconfirm:")],
            **production_states(),
        },
        fallbacks=[
            MessageHandler(f.Regex(r"^🔙 Asosiy menyu$"), ombor_back),
        ],
        allow_reentry=True,
    )
