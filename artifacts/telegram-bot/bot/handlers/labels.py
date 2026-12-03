from datetime import datetime

from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import ContextTypes, CallbackQueryHandler, MessageHandler, filters

from ..database import (
    get_batch_label_brand,
    get_production_labels,
    get_today_batches,
    mark_batch_labels_printed,
)
from ..keyboards import main_menu_keyboard
from ..label_generator import TASHKENT_TZ, generate_batch_session_pdf


def _group_by_code(rows: list[dict]) -> dict[str, list[dict]]:
    """Bugungi qatorlarni batch_code bo'yicha guruhlaydi (tartibni saqlaydi)."""
    grouped: dict[str, list[dict]] = {}
    for r in rows:
        grouped.setdefault(r["batch_code"], []).append(r)
    return grouped


async def show_label_menu(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    rows = get_today_batches()

    if not rows:
        await update.message.reply_text(
            "📋 Bugun hali partiya kiritilmagan.",
            reply_markup=main_menu_keyboard(),
        )
        return

    grouped = _group_by_code(rows)
    buttons = []
    for code, items in grouped.items():
        if len(items) == 1:
            label = f"{code} | {items[0]['product']} | {items[0]['quantity']} dona"
        else:
            total_qty = sum(int(i["quantity"]) for i in items)
            label = f"{code} | {len(items)} mahsulot | {total_qty} dona"
        buttons.append([InlineKeyboardButton(label, callback_data=f"label:{code}")])

    await update.message.reply_text(
        "🏷️ *Qaysi partiyaning stikerlarini chiqarish kerak?*",
        parse_mode="Markdown",
        reply_markup=InlineKeyboardMarkup(buttons),
    )


async def send_label_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    query = update.callback_query
    await query.answer()

    batch_code = query.data.split(":", 1)[1]
    rows = get_today_batches()
    items = [r for r in rows if r["batch_code"] == batch_code]

    if not items:
        await query.edit_message_text("❌ Partiya topilmadi.")
        return

    worker = items[0]["worker"]
    total_qty = sum(int(i["quantity"]) for i in items)
    passports = get_production_labels(batch_code)
    by_batch: dict[int, list[dict]] = {}
    for label in passports:
        if label["batch_id"] is not None:
            by_batch.setdefault(int(label["batch_id"]), []).append(label)

    missing = [r["product"] for r in items if int(r["id"]) not in by_batch]
    if missing:
        await query.edit_message_text(
            "❌ Bu eski partiyada fizik label passport yaratilmagan.\n"
            "Yangi barcode uydirib qayta chop etilmadi.\n\n"
            f"Mahsulotlar: {', '.join(missing)}"
        )
        return

    total_labels = len(passports)
    label_note = "" if total_labels == total_qty else f" ({total_labels} ta etiketika)"
    await query.edit_message_text(
        f"🖨️ *{batch_code}* — {total_qty} dona{label_note}, tayyorlanmoqda…",
        parse_mode="Markdown",
    )

    pdf_items = [
        {
            "product":       r["product"],
            "quantity":      r["quantity"],
            "weight_kg":     r["weight_kg"] or 0.0,
            "pieces_per_box": int(r.get("pieces_per_box") or 1),
            "sku":            r.get("sku") or "",
            "profile_kg":     float(r.get("profile_kg") or 0.0),
            "metr":           float(r.get("roll_length_m") or 0.0),
            "labels":          by_batch[int(r["id"])],
        }
        for r in items
    ]
    # Qayta chop etishda partiyaning ASL vaqti ishlatiladi (Toshkent bo'yicha) —
    # aks holda har reprint boshqa sana/shtrix-kod bilan chiqadi.
    created = items[0].get("created_at")
    if isinstance(created, datetime):
        if created.tzinfo is not None:
            created = created.astimezone(TASHKENT_TZ).replace(tzinfo=None)
    else:
        created = None
    # Partiyaga tanlangan brend (yo'q bo'lsa Oddiy) — qayta chop etishda ham o'sha.
    pdf_buf = generate_batch_session_pdf(
        batch_code, worker, pdf_items, created,
        brand=get_batch_label_brand(batch_code),
    )
    await query.message.reply_document(
        document=pdf_buf,
        filename=f"{batch_code}.pdf",
        caption=(
            f"🏷️ *{batch_code}* — {worker}\n"
            f"{len(items)} ta mahsulot · {total_labels} ta stiker"
        ),
        parse_mode="Markdown",
        reply_markup=main_menu_keyboard(),
    )
    marked = mark_batch_labels_printed(batch_code)
    if marked != total_labels:
        raise RuntimeError(
            f"{batch_code}: {total_labels} label qayta chop etildi, "
            f"lekin {marked} passport metadata yangilandi"
        )


def register(app) -> None:
    app.add_handler(
        MessageHandler(filters.Regex(r"^🏷️ Etiketka$"), show_label_menu)
    )
    app.add_handler(
        CallbackQueryHandler(send_label_callback, pattern=r"^label:")
    )
