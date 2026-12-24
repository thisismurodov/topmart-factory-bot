from ..machines import options, validate_scan, batch_machines, machine_title, manual_scan
from telegram.ext import CommandHandler
from datetime import date, datetime
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
import uuid
import math
from telegram.ext import (
    ContextTypes, ConversationHandler,
    CallbackQueryHandler, MessageHandler, filters,
)
from ..keyboards import (
    workers_inline_keyboard, products_inline_keyboard, cancel_keyboard,
    main_menu_keyboard, packer_menu_keyboard, weight_confirm_keyboard,
    batch_cart_keyboard, containers_inline_keyboard, stock_confirm_keyboard,
)
from ..production_ledger import LedgerError
from ..database import (
    create_batch_session, get_worker_chat_id, get_workers,
    get_conn, get_active_label_brands, get_departments_with_members, get_label_brand,
    get_products, get_product_weight, get_user_role, get_worker_monthly,
    get_product_method, get_containers, get_product_pieces_per_box,
    get_product_label_info, get_product_names,
    mark_batch_labels_printed,
    get_worker_production_role, RawStockError, ClosedPayrollDayError,
    product_worker_rate_missing,
)
from ..config import calc_earnings, SUPERADMIN_CHAT_ID
from ..label_generator import TASHKENT_TZ, generate_batch_session_pdf

(CHOOSE_WORKER, CHOOSE_PRODUCT, ENTER_QUANTITY, ENTER_WEIGHT,
 AFTER_ITEM, CHOOSE_CONTAINER, CONFIRM_STOCK, CONFIRM_CREDIT, CREDIT_WEIGHT,
 CHOOSE_BRAND, CONFIRM_ZERO_RATE) = range(11)

# Profil og'irligidan ruxsat etilgan chetlanish (±kg)
WEIGHT_TOLERANCE_KG = 0.2

MONTHS_UZ = {
    1: "Yanvar", 2: "Fevral", 3: "Mart", 4: "Aprel",
    5: "May", 6: "Iyun", 7: "Iyul", 8: "Avgust",
    9: "Sentabr", 10: "Oktabr", 11: "Noyabr", 12: "Dekabr",
}


QR_PRODUCT, QR_WORKER, QR_CONFIRM, MACHINE_PICK = range(11, 15)


def qr_choices(data, field):
    nonce = uuid.uuid4().hex[:12]
    data['qr_keyboard'] = nonce
    rows = [[InlineKeyboardButton(name, callback_data=f'pick:{nonce}:{i}')]
            for i, name in enumerate(data['scan'][field])]
    rows.append([InlineKeyboardButton('Bekor qilish', callback_data='cancel')])
    return InlineKeyboardMarkup(rows)


async def start_scan(update, context):
    data = context.user_data
    data.clear()
    actor = update.effective_user.id
    if actor != update.effective_chat.id:
        await update.message.reply_text('Botning shaxsiy chatida oching.')
        return ConversationHandler.END
    token = context.args[0][2:]
    try:
        with get_conn() as (_, cur):
            m, products, workers = options(cur, actor, token)
    except ValueError as exc:
        await update.message.reply_text(str(exc))
        return ConversationHandler.END
    title = machine_title(m)
    data.update(scan=dict(token=token, revision=m['revision'], zone=m['zone'], actor=actor,
                          products=products, workers=workers, title=title, start=update.message.message_id),
                line_id=m['line_id'], line_name=m['name'], items=[], batch_operation_key=str(uuid.uuid4()))
    await update.message.reply_text(title + '\nMahsulotni tanlang:', reply_markup=qr_choices(data, 'products'))
    return QR_PRODUCT


async def qr_pick(update, context):
    q, data = update.callback_query, context.user_data
    _, nonce, index = q.data.split(':')
    scan = data.get('scan')
    if not scan or nonce != data.get('qr_keyboard'):
        await q.answer('Tanlov eskirgan.')
        return None
    choosing = 'product' not in data
    names = list(scan['products'] if choosing else scan['workers'])
    if int(index) >= len(names):
        await q.answer('Tanlov eskirgan.')
        return None
    await q.answer()
    data['product' if choosing else 'worker'] = names[int(index)]
    try:
        with get_conn() as (_, cur):
            validate_scan(cur, update.effective_user.id, scan, data['line_id'], data.get('worker'),
                          [{'product': data['product']}])
    except ValueError as exc:
        data.clear()
        await q.edit_message_text(str(exc))
        return ConversationHandler.END
    if 'worker' not in data:
        await q.edit_message_text(scan['title'] + '\n' + data['product'] + '\nKim ishlab chiqardi?',
                                  reply_markup=qr_choices(data, 'workers'))
        return QR_WORKER
    return await selected_product(q, data['product'], context)


async def confirm_scan(update, context):
    q, data = update.callback_query, context.user_data
    if not data.get('scan') or q.data != 'save:' + data.get('qr_save', ''):
        await q.answer('Tasdiq eskirgan.')
        return None
    await q.answer()
    data['qr_confirmed'] = True
    return await _finalize(update, context)


def guarded(handler):
    async def run(update, context):
        scan = context.user_data.get('scan')
        if scan and (update.effective_message.message_id <= scan['start'] or
                     update.effective_chat.id != scan['actor'] or update.effective_user.id != scan['actor']):
            if update.callback_query:
                await update.callback_query.answer('Eski tanlov. Joriy stanok tugmalarini bosing.')
            return None
        return await handler(update, context)
    return run


async def start_input(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    if context.user_data.get("scan"):
        context.user_data.clear()
    chat_id = update.effective_chat.id
    user_row = get_user_role(chat_id)
    if user_row and user_row["role"] == "packer":
        context.user_data["_packer_name"] = user_row["worker_name"]
        kb = workers_inline_keyboard(packer_chat_id=chat_id)
    else:
        context.user_data.pop("_packer_name", None)
        kb = workers_inline_keyboard()
    # Yangi sessiya — savatni tozalaymiz
    context.user_data["items"] = []
    for key in ("machine_menu", "qr_confirmed", "line_id", "line_name", "dept_members", "credit_quote", "pending_credit_quote", "credit_operation_key", "batch_operation_key",
                "allow_negative_stock", "warehouse_id", "warehouse_name"):
        context.user_data.pop(key, None)
    # Admin/omborchi: avval bo'lim (xomashyo o'sha bo'limdan yechiladi, maosh o'sha bo'limga).
    if not context.user_data.get("_packer_name"):
        depts = get_departments_with_members()
        if depts:
            context.user_data["_depts"] = {d["id"]: d for d in depts}
            rows = [[InlineKeyboardButton(f"🏭 {d['name']}", callback_data=f"dept:{d['id']}")] for d in depts]
            rows.append([InlineKeyboardButton("👷 Ishchi ismi bo‘yicha", callback_data="dept:all")])
            await update.message.reply_text(
                "🏭 *Qaysi bo‘lim ishlab chiqardi?*",
                parse_mode="Markdown",
                reply_markup=InlineKeyboardMarkup(rows),
            )
            return CHOOSE_WORKER
    await update.message.reply_text(
        "👷 *Kim ishlab chiqardi?*",
        parse_mode="Markdown",
        reply_markup=kb,
    )
    return CHOOSE_WORKER


async def choose_department(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    key = query.data.split(":", 1)[1]
    if key == "all":
        context.user_data.pop("line_id", None)
        context.user_data.pop("line_name", None)
        context.user_data.pop("dept_members", None)
        await query.edit_message_text("👷 *Kim ishlab chiqardi?*", parse_mode="Markdown",
                                      reply_markup=workers_inline_keyboard())
        return CHOOSE_WORKER
    dept = (context.user_data.get("_depts") or {}).get(int(key)) if key.isdigit() else None
    if not dept:
        await query.edit_message_text("⚠️ Bo‘lim topilmadi. «🏭 Tovar kiritish» ni qaytadan bosing.")
        return ConversationHandler.END
    context.user_data["line_id"] = dept["id"]
    context.user_data["line_name"] = dept["name"]
    members = dept["members"]
    if len(members) == 1 or dept.get("shared"):
        # Bitta a'zo yoki maosh bo'linadigan bo'lim — ishchi so'ralmaydi. Partiya bo'lim
        # nomidan yoziladi (texnik egasi — birinchi a'zo), maosh bo'lim a'zolariga bo'linadi.
        context.user_data["worker"] = members[0]
        if len(members) > 1:
            context.user_data["dept_members"] = members
            who = f"👥 {', '.join(members)}\n_Maosh a’zolarga teng bo‘linadi._"
        else:
            who = f"👷 {members[0]}"
        await query.edit_message_text(
            f"🏭 *{dept['name']}* · {who}{_line_products_note(dept['id'])}\n\n📦 *Mahsulotni tanlang:*",
            parse_mode="Markdown", reply_markup=products_inline_keyboard(line_id=dept["id"]),
        )
        return CHOOSE_PRODUCT
    rows = [[InlineKeyboardButton(m, callback_data=f"worker:{m}")] for m in members]
    rows.append([InlineKeyboardButton("❌ Bekor qilish", callback_data="cancel")])
    await query.edit_message_text(
        f"🏭 *{dept['name']}*\n\n👷 *Partiya kimning nomiga yozilsin?*",
        parse_mode="Markdown", reply_markup=InlineKeyboardMarkup(rows),
    )
    return CHOOSE_WORKER


def _line_products_note(line_id: int) -> str:
    if get_product_names(line_id):
        return ""
    return "\n⚠️ _Bu bo‘limga mahsulot biriktirilmagan — barcha mahsulotlar ko‘rsatildi._"


def _who_label(context: ContextTypes.DEFAULT_TYPE) -> str:
    members = context.user_data.get("dept_members")
    if members:
        return f"{context.user_data.get('line_name', '')} ({', '.join(members)})"
    return context.user_data.get("worker", "")


async def choose_worker(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    worker = query.data.split(":", 1)[1]
    context.user_data["worker"] = worker
    packer_name = context.user_data.get("_packer_name")
    if packer_name:
        kb = products_inline_keyboard(packer_name=packer_name)
    else:
        kb = products_inline_keyboard(line_id=context.user_data.get("line_id"))
    dept = context.user_data.get("line_name")
    note = _line_products_note(context.user_data["line_id"]) if context.user_data.get("line_id") else ""
    await query.edit_message_text(
        (f"🏭 *{dept}* · 👷 {worker}" if dept else f"👷 *{worker}*") + note + "\n\n📦 *Mahsulotni tanlang:*",
        parse_mode="Markdown",
        reply_markup=kb,
    )
    return CHOOSE_PRODUCT


def zero_rate_keyboard() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([
        [InlineKeyboardButton("⚠️ Baribir davom etish (0 so'm)", callback_data="zerorate_ok")],
        [InlineKeyboardButton("↩️ Boshqa mahsulot", callback_data="zerorate_back")],
        [InlineKeyboardButton("❌ Bekor qilish", callback_data="cancel")],
    ])


def _product_keyboard(context: ContextTypes.DEFAULT_TYPE) -> InlineKeyboardMarkup:
    packer_name = context.user_data.get("_packer_name")
    if packer_name:
        return products_inline_keyboard(packer_name=packer_name)
    return products_inline_keyboard(line_id=context.user_data.get("line_id"))


async def choose_product(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    product = query.data.split(":", 1)[1]
    context.user_data["product"] = product
    return await selected_product(query, product, context)


async def selected_product(query, product, context):
    # Ishchi narxi 0 bo'lsa maosh jim 0 so'm yozilmasin — aniq ogohlantiramiz.
    context.user_data.pop("zero_rate_ack", None)
    if product_worker_rate_missing(product):
        await query.edit_message_text(
            f"⚠️ *{product}* — ishchi narxi kiritilmagan (0 so'm).\n\n"
            "Davom etsangiz, bu mahsulot uchun ishchiga *0 so'm* yoziladi. "
            "Narxni admin dashboardda («Mahsulotlar → Ishchi narxi yo'q») kiritadi.\n\n"
            "Baribir davom etasizmi?",
            parse_mode="Markdown",
            reply_markup=zero_rate_keyboard(),
        )
        return CONFIRM_ZERO_RATE
    return await _ask_quantity(query, product)


async def _ask_quantity(query, product: str) -> int:
    await query.edit_message_text(
        f"📦 *{product}*\n\n🔢 *Necha dona?*",
        parse_mode="Markdown",
        reply_markup=cancel_keyboard(),
    )
    return ENTER_QUANTITY


async def confirm_zero_rate(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    """Narxi 0 mahsulot: [Baribir davom etish] yoki [Boshqa mahsulot]."""
    query = update.callback_query
    await query.answer()
    if query.data == "zerorate_back" and context.user_data.get('scan'):
        data = context.user_data
        data.pop('product', None)
        if not data['items']:
            data.pop('worker', None)
        await query.edit_message_text('Mahsulotni tanlang:', reply_markup=qr_choices(data, 'products'))
        return QR_PRODUCT
    if query.data == "zerorate_back":
        context.user_data.pop("product", None)
        context.user_data.pop("zero_rate_ack", None)
        await query.edit_message_text(
            f"👷 *{_who_label(context)}*\n\n📦 *Mahsulotni tanlang:*",
            parse_mode="Markdown",
            reply_markup=_product_keyboard(context),
        )
        return CHOOSE_PRODUCT
    product = context.user_data.get("product")
    if not product:
        await query.edit_message_text("Tanlov eskirgan. Mahsulotni qayta tanlang:",
                                      reply_markup=_product_keyboard(context))
        return CHOOSE_PRODUCT
    context.user_data["zero_rate_ack"] = True
    return await _ask_quantity(query, product)


async def enter_quantity(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    text = update.message.text.strip()
    if not text.isdigit() or int(text) <= 0:
        await update.message.reply_text("⚠️ Musbat butun son kiriting:", reply_markup=cancel_keyboard())
        return ENTER_QUANTITY

    context.user_data["quantity"] = int(text)
    product = context.user_data["product"]

    rate_type = "dona"
    for name, rt, rate in get_products():
        if name == product:
            rate_type = rt
            break

    payroll_method = get_product_method(product)

    if rate_type == "kg":
        await update.message.reply_text(
            "⚖️ *Jami og'irlik (kg):*\n_Masalan: 205.5_",
            parse_mode="Markdown",
            reply_markup=cancel_keyboard(),
        )
        return ENTER_WEIGHT

    # ROLE_BASED_KG + dona: weight_kg = quantity × dona_og'irligi (avtomatik)
    if payroll_method == "ROLE_BASED_KG":
        unit_weight = get_product_weight(product)  # kg/dona
        quantity = context.user_data["quantity"]
        context.user_data["weight_kg"] = unit_weight * quantity
    else:
        context.user_data["weight_kg"] = 0.0
    return await _add_item(update, context)


async def enter_weight(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    text = update.message.text.strip().replace(",", ".")
    try:
        weight = float(text)
        if not math.isfinite(weight) or weight <= 0:
            raise ValueError
    except ValueError:
        await update.message.reply_text("⚠️ To'g'ri og'irlik kiriting:", reply_markup=cancel_keyboard())
        return ENTER_WEIGHT

    context.user_data["weight_kg"] = weight

    product  = context.user_data["product"]
    quantity = context.user_data["quantity"]
    profile  = get_product_weight(product)
    unit_w   = (weight / quantity) if quantity > 0 else 0.0
    # Profil og'irligi "ma'noli" bo'lsa (>0 va standart 1.0 emas) sifat nazorati
    meaningful = profile > 0 and abs(profile - 1.0) > 0.001

    if meaningful and abs(unit_w - profile) > WEIGHT_TOLERANCE_KG:
        context.user_data["weight_qc"] = "warn"
        await update.message.reply_text(
            f"⚠️ *Og'irlik mos kelmadi!*\n\n"
            f"📦 {product}\n"
            f"📋 Profil: *{profile:.3f} kg/dona*\n"
            f"⚖️ Hozir: *{unit_w:.3f} kg/dona*  ({weight:g} kg ÷ {quantity})\n"
            f"📐 Farq: *{abs(unit_w - profile):.3f} kg*  (ruxsat: ±{WEIGHT_TOLERANCE_KG:g} kg)\n\n"
            f"To'g'ri og'irlikni qayta kiriting yoki baribir qabul qiling:",
            parse_mode="Markdown",
            reply_markup=weight_confirm_keyboard(),
        )
        return ENTER_WEIGHT

    context.user_data["weight_qc"] = "ok" if meaningful else "none"
    return await _add_item(update, context)


async def accept_weight_anyway(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    context.user_data["weight_qc"] = "override"
    try:
        await query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass
    return await _add_item(update, context)


# ── Savat (cart) ───────────────────────────────────────────────────────────────

_ZERO_RATE_MARK = " ⚠️ ishchi narxi yo'q"


def _zero_rate_note(items: list[dict]) -> str:
    names = [it["product"] for it in items if it.get("zero_rate")]
    if not names:
        return ""
    return (
        "\n\n⚠️ *Ishchi narxi yo'q (0 so'm yozildi):* " + ", ".join(names)
        + "\nNarxni dashboardda kiriting: Mahsulotlar → Ishchi narxi yo'q."
    )


def _item_detail(it: dict) -> str:
    w = it.get("weight_kg") or 0.0
    return f"{w:g} kg" if w > 0 else f"{it['quantity']} dona"


async def _add_item(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    """Joriy mahsulotni vaqtinchalik savatga qo'shadi va sessiya tugmalarini ko'rsatadi."""
    message   = update.effective_message
    product   = context.user_data["product"]
    quantity  = context.user_data["quantity"]
    weight_kg = context.user_data.get("weight_kg", 0.0)
    qc        = context.user_data.get("weight_qc")
    worker    = context.user_data.get("worker", "")
    # Usulni daromad bilan bir paytda (bir o'qishda) qayd etamiz — keyin partiyaga
    # shu usul saqlanadi, shunda ishlab chiqaruvchi to'lovi va snapshot mos bo'ladi.
    method        = get_product_method(product)
    worker_role   = get_worker_production_role(worker, product) if method == "ROLE_BASED_KG" else None
    earnings      = calc_earnings(product, quantity, weight_kg, method=method, worker_role=worker_role, worker_name=worker)
    pieces_per_box = get_product_pieces_per_box(product)
    try:
        label_info = get_product_label_info(product)
    except Exception:
        # Profil o'qilmasa ham etiketka chiqishi shart
        label_info = {"sku": "", "profile_kg": 0.0, "roll_length_m": 0.0}
    sku = label_info["sku"]

    items = context.user_data.setdefault("items", [])
    items.append({
        "product":        product,
        "quantity":       quantity,
        "weight_kg":      weight_kg,
        "earnings":       earnings,
        "payroll_method": method,
        "worker_role":    worker_role,
        "qc":             qc,
        "pieces_per_box": pieces_per_box,
        "sku":            sku,
        "profile_kg":     label_info["profile_kg"],
        "metr":           label_info["roll_length_m"],
        "zero_rate":      bool(context.user_data.get("zero_rate_ack")),
    })

    # Faqat joriy mahsulotning vaqtinchalik maydonlarini tozalaymiz (savat saqlanadi)
    for k in ("product", "quantity", "weight_kg", "weight_qc", "zero_rate_ack"):
        context.user_data.pop(k, None)

    lines = []
    total = 0.0
    for idx, it in enumerate(items, 1):
        total += it["earnings"]
        lines.append(f"{idx}. {it['product']} — {_item_detail(it)} · {it['earnings']:,.0f} so'm"
                     + (_ZERO_RATE_MARK if it.get("zero_rate") else ""))

    await message.reply_text(
        f"➕ *Qo'shildi:* {product} ({_item_detail(items[-1])})\n\n"
        f"🧾 *Joriy partiya ({len(items)} ta mahsulot):*\n"
        + "\n".join(lines)
        + f"\n\n💰 Jami haq: *{total:,.0f} so'm*\n\n"
        f"Yana mahsulot qo'shasizmi yoki tugatasizmi?",
        parse_mode="Markdown",
        reply_markup=batch_cart_keyboard(),
    )
    return AFTER_ITEM


async def add_more_product(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    """[➕ Yana mahsulot] — mahsulot tanlashga qaytadi (ishchi o'zgarmaydi)."""
    query = update.callback_query
    await query.answer()
    if context.user_data.get('scan'):
        await query.edit_message_text('Keyingi mahsulotni tanlang:', reply_markup=qr_choices(context.user_data, 'products'))
        return QR_PRODUCT
    kb = _product_keyboard(context)
    try:
        await query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass
    await query.message.reply_text(
        f"👷 *{_who_label(context)}*\n\n📦 *Keyingi mahsulotni tanlang:*",
        parse_mode="Markdown",
        reply_markup=kb,
    )
    return CHOOSE_PRODUCT


def label_brand_keyboard(brands: list[dict]) -> InlineKeyboardMarkup:
    """Oddiy birinchi, keyin faol brendlar (dashboarddagi tartib bo'yicha)."""
    rows = [[InlineKeyboardButton("🏷 Oddiy (brendsiz)", callback_data="lbrand:0")]]
    for b in brands:
        rows.append([InlineKeyboardButton(f"🏷 {b['name']}", callback_data=f"lbrand:{int(b['id'])}")])
    rows.append([InlineKeyboardButton("❌ Bekor qilish", callback_data="cancel")])
    return InlineKeyboardMarkup(rows)


async def finalize_batches(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    """[✅ Tugatish] — avval etiketka turi, keyin konteyner tanlanadi."""
    query = update.callback_query
    await query.answer()
    try:
        await query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass

    context.user_data.pop("label_brand", None)
    brands = get_active_label_brands()
    if brands:
        await query.message.reply_text(
            "🏷 *Mahsulot etiketkasi qanday bo'lsin?*",
            parse_mode="Markdown",
            reply_markup=label_brand_keyboard(brands),
        )
        return CHOOSE_BRAND
    return await _ask_container(update, context)


async def choose_label_brand(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    raw = (query.data or "").split(":", 1)[-1]
    brand = None
    if raw.isdigit() and int(raw) > 0:
        brand = get_label_brand(int(raw))
        if brand is None:
            await query.edit_message_text(
                "⚠️ Bu brend o'chirilgan. Qaytadan tanlang:",
                reply_markup=label_brand_keyboard(get_active_label_brands()),
            )
            return CHOOSE_BRAND
    context.user_data["label_brand"] = brand
    await query.edit_message_text(
        f"🏷 Etiketka: *{brand['name'] if brand else 'Oddiy (brendsiz)'}*",
        parse_mode="Markdown",
    )
    return await _ask_container(update, context)


async def _ask_container(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    containers = get_containers()
    if not containers:
        # Konteynerlar yo'q bo'lsa to'g'ridan-to'g'ri saqlash
        return await _finalize(update, context)

    items = context.user_data.get("items", [])
    total = sum(it["earnings"] for it in items)
    lines = "\n".join(
        f"{i+1}. {it['product']} — {_item_detail(it)}"
        for i, it in enumerate(items)
    )

    await query.message.reply_text(
        f"🧾 *Partiya:* {len(items)} ta mahsulot\n"
        f"{lines}\n"
        f"💰 Jami: *{total:,.0f} so'm*\n\n"
        f"📦 *Qaysi konteynerga joylashtirasiz?*",
        parse_mode="Markdown",
        reply_markup=containers_inline_keyboard(containers),
    )
    return CHOOSE_CONTAINER


async def choose_container(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    """Konteyner tanlanadi va partiya saqlanadi."""
    query = update.callback_query
    await query.answer()
    try:
        await query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass

    # callback_data = "container:{id}:{name}"
    parts = query.data.split(":", 2)
    wh_id   = int(parts[1])
    wh_name = parts[2] if len(parts) > 2 else f"Konteyner #{wh_id}"

    context.user_data["warehouse_id"]   = wh_id
    context.user_data["warehouse_name"] = wh_name
    context.user_data.pop("credit_quote", None)
    context.user_data.pop("credit_operation_key", None)
    return await _prepare_credit(update, context)


async def _prepare_credit(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    message = update.effective_message
    wh_id = context.user_data["warehouse_id"]
    # Read the identity from the DB, not the callback's editable display name.
    with get_conn() as (_, cur):
        cur.execute("SELECT name FROM warehouses WHERE id=%s AND active=TRUE", (wh_id,))
        warehouse = cur.fetchone()
    if warehouse and str(warehouse["name"]).strip().upper() == "C-08":
        for index, item in enumerate(context.user_data["items"]):
            if not math.isfinite(float(item.get("weight_kg") or 0)) or float(item.get("weight_kg") or 0) <= 0:
                context.user_data["credit_weight_index"] = index
                await message.reply_text(
                    f"C-08 kirimi uchun haqiqiy vazn kerak.\n{item['product']} — "
                    f"{item['quantity']} dona.\nShu mahsulotning JAMI vaznini kg da kiriting:",
                    reply_markup=cancel_keyboard())
                return CREDIT_WEIGHT
    from ..production_credit import quote_credit
    try:
        with get_conn() as (_, cur):
            quote = quote_credit(cur, wh_id, context.user_data.get("items", []))
    except ValueError as exc:
        await message.reply_text(str(exc), reply_markup=containers_inline_keyboard(get_containers()))
        return CHOOSE_CONTAINER
    if quote is not None:
        context.user_data["pending_credit_quote"] = quote
        context.user_data["credit_operation_key"] = str(uuid.uuid4())
        lines = "\n".join(
            f"{line['product']}: {line['quantity']} {line['unit']} × "
            f"{line['price']} = {line['total']} {line['currency']}"
            for line in quote["lines"])
        await message.reply_text(
            "C-08 — Top Mart ombori.\n"
            "Tasdiqlasangiz, ishlab chiqarish bilan birga Top Mart’ga nasiya savdo yoziladi.\n"
            "Qarz xodimga emas, Top Mart’ga yoziladi.\n\n" + lines +
            f"\n\nJami nasiya: {quote['total']} {quote['currency']}",
            reply_markup=InlineKeyboardMarkup([
                [InlineKeyboardButton("Tasdiqlash — nasiya savdo", callback_data="credit_ok")],
                [InlineKeyboardButton("Boshqa ombor", callback_data="credit_back")],
                [InlineKeyboardButton("Bekor qilish", callback_data="cancel")],
            ]))
        return CONFIRM_CREDIT
    return await _finalize(update, context)


async def enter_credit_weight(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    try:
        weight = float(update.message.text.strip().replace(",", "."))
        if not math.isfinite(weight) or weight <= 0 or round(weight, 4) != weight:
            raise ValueError
    except (ValueError, AttributeError):
        await update.message.reply_text("Musbat jami kg kiriting (ko‘pi bilan 4 kasr xona).")
        return CREDIT_WEIGHT
    index = context.user_data.pop("credit_weight_index")
    context.user_data["items"][index]["weight_kg"] = weight
    return await _prepare_credit(update, context)


async def confirm_credit(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    await query.edit_message_reply_markup(reply_markup=None)
    if query.data == "credit_back":
        context.user_data.pop("pending_credit_quote", None)
        context.user_data.pop("credit_operation_key", None)
        await query.message.reply_text("Omborni tanlang:",
            reply_markup=containers_inline_keyboard(get_containers()))
        return CHOOSE_CONTAINER
    quote = context.user_data.pop("pending_credit_quote", None)
    if quote is None:
        await query.message.reply_text("Tasdiqlash eskirgan. Omborni qayta tanlang.",
            reply_markup=containers_inline_keyboard(get_containers()))
        return CHOOSE_CONTAINER
    context.user_data["credit_quote"] = quote
    return await _finalize(update, context)


async def pick_machine(update, context):
    q, data = update.callback_query, context.user_data
    menu = data.get('machine_menu')
    _, nonce, index = q.data.split(':')
    if (not menu or nonce != menu['nonce'] or int(index) >= len(menu['choices']) or
            update.effective_user.id != menu['actor'] or update.effective_chat.id != menu['actor']):
        await q.answer('Tanlov eskirgan.')
        return None
    await q.answer()
    data.pop('machine_menu')
    try:
        with get_conn() as (_, cur):
            data['scan'] = manual_scan(cur, menu['actor'], menu['line'], menu['choices'][int(index)],
                                       data['worker'], data['items'], menu['start'])
    except ValueError as exc:
        data.clear()
        await q.edit_message_text('Saqlanmadi: ' + str(exc))
        return ConversationHandler.END
    await q.edit_message_text(data['scan']['title'])
    return await _finalize(update, context)


async def _prepare_machine(update, data):
    actor = update.effective_user.id
    if actor != update.effective_chat.id:
        raise ValueError('Botning shaxsiy chatida oching.')
    message = update.effective_message
    with get_conn() as (_, cur):
        line, choices = batch_machines(cur, data['worker'], data['items'], data.get('line_id'))
        if not choices:  # Department without registered equipment
            return None
        if len(choices) == 1:
            data['scan'] = manual_scan(cur, actor, line, choices[0], data['worker'], data['items'], message.message_id)
            return None
    nonce = uuid.uuid4().hex[:12]
    data['machine_menu'] = dict(nonce=nonce, choices=choices, line=line, actor=actor, start=message.message_id)
    rows = [[InlineKeyboardButton(f"{m['kind']} №{m['number']:02d} · {m['zone'] or 'Joy belgilanmagan'}",
                                  callback_data=f'mach:{nonce}:{i}')] for i, m in enumerate(choices)]
    rows.append([InlineKeyboardButton('Bekor qilish', callback_data='cancel')])
    await message.reply_text('Partiya qaysi uskunada ishlab chiqarildi?', reply_markup=InlineKeyboardMarkup(rows))
    return MACHINE_PICK


async def _finalize(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    message = update.effective_message
    worker  = context.user_data.get("worker")
    items   = context.user_data.get("items", [])

    chat_id  = update.effective_chat.id
    user_row = get_user_role(chat_id)
    kb = packer_menu_keyboard() if (user_row and user_row["role"] == "packer") else main_menu_keyboard()

    if not items:
        await message.reply_text(
            "⚠️ Hech qanday mahsulot kiritilmadi.",
            reply_markup=kb,
        )
        context.user_data.clear()
        return ConversationHandler.END

    data = context.user_data
    if not data.get('scan'):
        try:
            state = await _prepare_machine(update, data)
        except ValueError as exc:
            data.clear()
            await message.reply_text('Saqlanmadi: ' + str(exc), reply_markup=kb)
            return ConversationHandler.END
        if state is not None:
            return state
    if data.get('scan') and not data.pop('qr_confirmed', False):
        data['qr_save'] = uuid.uuid4().hex[:16]
        lines = '\n'.join(f"{it['product']} · {_item_detail(it)}" for it in items)
        await message.reply_text(f"{data['scan']['title']}\nIshlab chiqaruvchi: {worker}\n{lines}\n"
                                 f"Ombor: {data.get('warehouse_name', 'Avtomatik')}",
                                 reply_markup=InlineKeyboardMarkup([
                                     [InlineKeyboardButton('Partiyani tasdiqlash', callback_data='save:' + data['qr_save'])],
                                     [InlineKeyboardButton('Bekor qilish', callback_data='cancel')]]))
        return QR_CONFIRM
    workers      = get_workers()
    prefix       = workers.get(worker, worker[:2].upper())
    # Etiketkadagi sana/soat doim Toshkent bo'yicha (server UTC'da ishlaydi)
    created      = datetime.now(TASHKENT_TZ).replace(tzinfo=None)
    warehouse_id = context.user_data.get("warehouse_id")
    wh_name      = context.user_data.get("warehouse_name", "")

    try:
        result = create_batch_session(
            worker, prefix, items, warehouse_id=warehouse_id,
            allow_negative_stock=context.user_data.get("allow_negative_stock", False),
            credit_quote=context.user_data.get("credit_quote"),
            credit_operation_key=context.user_data.get("credit_operation_key"),
            # Bitta suhbat = bitta partiya: qayta urinishda ham shu kalit (#283).
            operation_key=context.user_data.setdefault("batch_operation_key", str(uuid.uuid4())),
            label_brand=context.user_data.get("label_brand"),
            line_id=context.user_data.get("line_id"),
            **({'scan': data['scan'], 'operator_id': update.effective_user.id} if data.get('scan') else {}),
        )
    except ClosedPayrollDayError as e:
        line_names = ", ".join(e.line_names)
        await message.reply_text(
            "❌ *Bu liniyaning bugungi kuni yopilgan.*\n\n"
            f"📦 Liniya: *{line_names}*\n"
            "Yangi ROLE_BASED_KG partiyasi kiritib bo'lmaydi. "
            "Admin bilan bog'laning.",
            parse_mode="Markdown",
            reply_markup=kb,
        )
        context.user_data.clear()
        return ConversationHandler.END
    except RawStockError as e:
        # Zahira yetmasa — ayirish bajarilmadi (tranzaksiya bekor). Operator
        # ogohlantirishni ko'radi va davom etish yoki bekor qilishni tanlaydi.
        lines = "\n".join(
            f"• {s['name']}: kerak *{s['required']:g} {s['unit']}*, "
            f"mavjud *{s['available']:g} {s['unit']}*"
            for s in e.shortages
        )
        await message.reply_text(
            f"⚠️ *Xom ashyo zahirasi yetarli emas!*\n\n{lines}\n\n"
            f"Davom etilsa zahira *minusga* tushadi. "
            f"Baribir davom etasizmi yoki bekor qilasizmi?",
            parse_mode="Markdown",
            reply_markup=stock_confirm_keyboard(),
        )
        return CONFIRM_STOCK
    except LedgerError as e:
        # Yagona ledger (#283): bo'limda komponent yetmasa yoki bo'lim topilmasa —
        # partiya yozilmadi, minusga tushirish yo'q (omborchi avval chiqim qiladi).
        hint = ("" if getattr(e, "code", "") == "AMOUNT" else
                "\n\nAvval omborchi «➖ Chiqim → Ishlab chiqarish» orqali bo‘limga xomashyo bersin.")
        await message.reply_text(f"❌ Partiya saqlanmadi.\n\n{e}{hint}", reply_markup=kb)
        context.user_data.clear()
        return ConversationHandler.END
    except ValueError as exc:
        if data.get('scan'):
            data.clear()
            await message.reply_text('Saqlanmadi: ' + str(exc) + ' QR kodni qayta o‘qing.')
            return ConversationHandler.END
        context.user_data.pop("credit_quote", None)
        await message.reply_text(
            "Saqlanmadi: " + str(exc),
            reply_markup=containers_inline_keyboard(get_containers()))
        return CHOOSE_CONTAINER
    batch_code    = result["batch_code"]
    if result.get("replayed"):
        await message.reply_text(
            f"ℹ️ Bu partiya allaqachon saqlangan: {batch_code}. Qayta yozilmadi.",
            reply_markup=kb,
        )
        context.user_data.clear()
        return ConversationHandler.END
    # Avtomatik kunlik maosh: kech partiya → qayta hisob; hamma kiritdi → tasdiq so'rovi
    from ..payroll_auto import after_batch_saved
    await after_batch_saved(context, result)

    if result.get("credit_sale_id"):
        quote = context.user_data["credit_quote"]
        await message.reply_text(
            f"Top Mart nasiya savdosi №{result['credit_sale_id']} saqlandi.\n"
            f"Qarz: {quote['total']} {quote['currency']}. C-08 kirimi yozildi.")
    total         = result["total_earnings"]
    low_materials = result["low_materials"]
    label_items   = result["label_items"]
    produced_at   = result.get("created_at")
    if isinstance(produced_at, datetime):
        created = (
            produced_at.astimezone(TASHKENT_TZ).replace(tzinfo=None)
            if produced_at.tzinfo is not None else produced_at
        )

    today_str = date.today().strftime("%d.%m.%Y")

    lines = []
    for idx, it in enumerate(items, 1):
        qc = it.get("qc")
        w  = it.get("weight_kg") or 0.0
        qmark = ""
        if w > 0 and qc == "ok":
            qmark = " ✅"
        elif w > 0 and qc == "override":
            qmark = " ⚠️"
        lines.append(
            f"{idx}. {it['product']} — {_item_detail(it)}{qmark}\n"
            f"   💰 {it['earnings']:,.0f} so'm"
            + (_ZERO_RATE_MARK if it.get("zero_rate") else "")
        )

    low_line = ""
    if low_materials:
        mtxt = "\n".join(
            f"  • {m['name']}: {m['current_stock']:.0f} {m['unit']} (min {m['minimum_stock']:.0f})"
            for m in low_materials
        )
        low_line = f"\n\n⚠️ *Xom ashyo kam qoldi — to'ldiring!*\n{mtxt}"

    container_line = f"\n📦 Konteyner: *{wh_name}*" if wh_name else ""

    await message.reply_text(
        f"✅ *Partiya yaratildi!*\n\n"
        f"📌 Partiya: `{batch_code}`\n"
        f"👷 Ishchi: {_who_label(context)}\n"
        f"📅 Sana: {today_str}"
        + container_line
        + f"\n📦 Mahsulotlar: *{len(items)} ta*\n\n"
        + "\n".join(lines)
        + f"\n\n💰 *Jami haq: {total:,.0f} so'm*"
        + _zero_rate_note(items)
        + low_line,
        parse_mode="Markdown",
        reply_markup=kb,
    )

    total_stickers = sum(len(it["labels"]) for it in label_items)
    total_qty = sum(int(it["quantity"]) for it in items)
    qty_note = f" ({total_qty} dona)" if total_stickers != total_qty else ""
    gen_msg = await message.reply_text(f"🖨️ {total_stickers} ta stiker tayyorlanmoqda…")

    pdf_buf = generate_batch_session_pdf(
        batch_code, worker, label_items, created,
        brand=context.user_data.get("label_brand"),
    )
    await message.reply_document(
        document=pdf_buf,
        filename=f"{batch_code}.pdf",
        caption=(
            f"🏷️ *{batch_code}* — {worker}\n"
            f"{len(items)} ta mahsulot · {total_stickers} ta stiker{qty_note}"
        ),
        parse_mode="Markdown",
    )
    marked = mark_batch_labels_printed(batch_code)
    if marked != total_stickers:
        raise RuntimeError(
            f"{batch_code}: {total_stickers} label chop etildi, "
            f"lekin {marked} passport metadata yangilandi"
        )
    await gen_msg.delete()

    await _notify_worker(context, worker, batch_code, items, total)
    await _notify_admin(context, _who_label(context), batch_code, items, total, wh_name)
    # ROLE_BASED_KG: boshqa roldagi ishchilarga ham xabarnoma
    line_entries = result.get("line_entries", [])
    if line_entries:
        total_qty_str = ", ".join(
            f"{it['product']} — {_item_detail(it)}" for it in items
        )
        await _notify_line_workers(context, batch_code, total_qty_str, line_entries)

    # AI maslahat — keyingi galda nima ishlab chiqarish foydali (xato bo'lsa jim o'tadi)
    try:
        import asyncio
        from ..ai_client import get_packer_tip
        tip = await asyncio.to_thread(get_packer_tip, worker, items)
        if tip:
            await message.reply_text(f"🤖 {tip}")
    except Exception:
        pass

    context.user_data.clear()
    return ConversationHandler.END


async def _notify_worker(
    context: ContextTypes.DEFAULT_TYPE,
    worker: str, batch_code: str, items: list[dict], total: float,
) -> None:
    chat_id = get_worker_chat_id(worker)
    if not chat_id:
        return

    today = date.today()
    month_name = MONTHS_UZ.get(today.month, str(today.month))
    month_rows  = get_worker_monthly(worker, today.year, today.month)
    month_total = sum(r["total_earnings"] for r in month_rows)

    prod_lines = "\n".join(f"• {it['product']} — {_item_detail(it)}" for it in items)

    try:
        await context.bot.send_message(
            chat_id=chat_id,
            text=(
                f"✅ *Yangi partiya!* (`{batch_code}`)\n\n"
                f"{prod_lines}\n\n"
                f"💰 Bu partiya: *{total:,.0f} so'm*\n"
                f"📊 {month_name} jami: *{month_total:,.0f} so'm*"
                + _zero_rate_note(items)
            ),
            parse_mode="Markdown",
        )
    except Exception:
        pass


async def _notify_admin(
    context: ContextTypes.DEFAULT_TYPE,
    worker: str, batch_code: str, items: list[dict], total: float,
    wh_name: str = "",
) -> None:
    prod_lines = "\n".join(f"• {it['product']} — {_item_detail(it)}" for it in items)
    container_line = f"\n📦 Konteyner: *{wh_name}*" if wh_name else ""
    try:
        await context.bot.send_message(
            chat_id=SUPERADMIN_CHAT_ID,
            text=(
                f"🏭 *Yangi partiya kiritildi*\n\n"
                f"👷 Ishchi: *{worker}*\n"
                f"📌 `{batch_code}`  ({len(items)} ta mahsulot)"
                + container_line
                + f"\n\n{prod_lines}\n\n"
                f"💰 Jami haq: *{total:,.0f} so'm*"
                + _zero_rate_note(items)
            ),
            parse_mode="Markdown",
        )
    except Exception:
        pass


ROLE_UZ = {
    "producer":    "Ishlab chiqaruvchi",
    "preparation": "Tayyorlash",
    "packaging":   "Upakovka",
    "packer":      "Upakovka",
    "o'rash":      "O'rash",
}


async def _notify_line_workers(
    context: ContextTypes.DEFAULT_TYPE,
    batch_code: str,
    prod_summary: str,
    line_entries: list[dict],
) -> None:
    """Liniyaning boshqa roldagi ishchilariga darhol maosh haqida xabar yuboradi."""
    for e in line_entries:
        chat_id = get_worker_chat_id(e["worker"])
        if not chat_id:
            continue
        role_label = ROLE_UZ.get(e["role"], e["role"])
        qty_val  = e.get("qty_val", 0)
        qty_unit = e.get("qty_unit", "kg")
        rate     = e.get("rate", 0)
        amount   = e.get("amount", 0)
        try:
            await context.bot.send_message(
                chat_id=chat_id,
                text=(
                    f"💵 *Maosh hisoblandi!*\n\n"
                    f"📌 Partiya: `{batch_code}`\n"
                    f"📦 {prod_summary}\n"
                    f"🧩 Rol: {role_label}\n"
                    f"📐 {qty_val:g} {qty_unit} × {rate:,.0f} so'm\n"
                    f"💰 Haq: *{amount:,.0f} so'm*"
                ),
                parse_mode="Markdown",
            )
        except Exception:
            pass


async def confirm_stock_shortage(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    """[✅ Baribir davom etish] — zahira minusga tushishiga rozilik bilan saqlash."""
    query = update.callback_query
    await query.answer()
    try:
        await query.edit_message_reply_markup(reply_markup=None)
    except Exception:
        pass
    context.user_data["allow_negative_stock"] = True
    return await _finalize(update, context)


async def cancel_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    query = update.callback_query
    await query.answer()
    context.user_data.clear()
    await query.edit_message_text("❌ Bekor qilindi.")
    await query.message.reply_text("Asosiy menyu:", reply_markup=main_menu_keyboard())
    return ConversationHandler.END


async def cancel_command(update: Update, context: ContextTypes.DEFAULT_TYPE) -> int:
    context.user_data.clear()
    await update.message.reply_text("❌ Bekor qilindi.", reply_markup=main_menu_keyboard())
    return ConversationHandler.END


def build_conversation_handler() -> ConversationHandler:
    return ConversationHandler(
        entry_points=[
            CommandHandler('start', start_scan, filters=filters.Regex(r'^/start(?:@\w+)?\s+m_[a-f0-9]{32}$')),
            MessageHandler(filters.Regex(r"^🏭 Tovar kiritish$"), start_input),
        ],
        states={
            MACHINE_PICK: [CallbackQueryHandler(pick_machine, pattern=r'^mach:[a-f0-9]+:\d+$'),
                           CallbackQueryHandler(cancel_callback, pattern='^cancel$')],
            QR_PRODUCT: [CallbackQueryHandler(guarded(qr_pick), pattern=r'^pick:[a-f0-9]+:\d+$'), CallbackQueryHandler(guarded(cancel_callback), pattern='^cancel$')],
            QR_WORKER: [CallbackQueryHandler(guarded(qr_pick), pattern=r'^pick:[a-f0-9]+:\d+$'), CallbackQueryHandler(guarded(cancel_callback), pattern='^cancel$')],
            QR_CONFIRM: [CallbackQueryHandler(guarded(confirm_scan), pattern='^save:'), CallbackQueryHandler(guarded(cancel_callback), pattern='^cancel$')],
            CHOOSE_WORKER: [
                CallbackQueryHandler(guarded(choose_worker), pattern=r"^worker:"),
                CallbackQueryHandler(guarded(choose_department), pattern=r"^dept:(\d+|all)$"),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            CHOOSE_PRODUCT: [
                CallbackQueryHandler(guarded(choose_product), pattern=r"^product:"),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            CONFIRM_ZERO_RATE: [
                CallbackQueryHandler(guarded(confirm_zero_rate), pattern=r"^zerorate_(ok|back)$"),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            ENTER_QUANTITY: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, guarded(enter_quantity)),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            ENTER_WEIGHT: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, guarded(enter_weight)),
                CallbackQueryHandler(guarded(accept_weight_anyway), pattern=r"^weight_ok$"),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            AFTER_ITEM: [
                CallbackQueryHandler(guarded(add_more_product), pattern=r"^add_more$"),
                CallbackQueryHandler(guarded(finalize_batches), pattern=r"^finish$"),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            CHOOSE_BRAND: [
                CallbackQueryHandler(guarded(choose_label_brand), pattern=r"^lbrand:\d+$"),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            CHOOSE_CONTAINER: [
                CallbackQueryHandler(guarded(choose_container), pattern=r"^container:"),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            CONFIRM_CREDIT: [
                CallbackQueryHandler(guarded(confirm_credit), pattern=r"^credit_(ok|back)$"),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            CREDIT_WEIGHT: [
                MessageHandler(filters.TEXT & ~filters.COMMAND, guarded(enter_credit_weight)),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
            CONFIRM_STOCK: [
                CallbackQueryHandler(guarded(confirm_stock_shortage), pattern=r"^stock_ok$"),
                CallbackQueryHandler(guarded(cancel_callback), pattern=r"^cancel$"),
            ],
        },
        fallbacks=[MessageHandler(filters.COMMAND, cancel_command)],
        name="tovar_kiritish",
        persistent=True,
        per_message=False,
        allow_reentry=True,
    )
