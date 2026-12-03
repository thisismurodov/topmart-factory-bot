"""Kun yopish tugmasisiz avtomatik kunlik maosh tasdig'i.

1. Liniyaning hamma ishlab chiqaruvchilari (individual rol) shu kun partiya
   kiritgach, mas'ulga (liniya packeri, bo'lmasa admin) taqsimot jadvali va
   «✅ Tasdiqlash» tugmasi yuboriladi.
2. Tasdiqlanmagan kunlar 00:00 (Toshkent) da avtomatik tasdiqlanadi.
3. Tasdiqlangan kunga kech partiya kelsa, kun qayta hisoblanadi — ikki marta
   to'lanmaydi, partiya ham yo'qolmaydi.
"""
import asyncio
import logging
from datetime import date, datetime, timedelta, timezone

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import CallbackQueryHandler, ContextTypes

from .database import (
    AUTO_PAYROLL_CLOSED_BY,
    auto_confirm_day,
    can_confirm_line,
    close_day,
    get_line_confirmer_chat_ids,
    get_line_day_preview,
    get_worker_chat_id,
)

_log = logging.getLogger(__name__)
TASHKENT = timezone(timedelta(hours=5))  # slim imajda tzdata yo'q → qat'iy +5
# Avtomatik tasdiq shu sanadan boshlanadi: eski yopilmagan kunlar qayta
# hisoblanmaydi (egasi qarori, 2026-12-03).
AUTO_START_DATE = date(2026, 12, 3)
CATCH_UP_DAYS = 3

ROLE_UZ = {
    "producer": "Ishlab chiqaruvchi",
    "IShlabchiqaruvchi": "Chiqaruvchi",
    "preparation": "Tayyorlash",
    "packaging": "Upakovka",
    "packer": "Upakovka",
    "pock": "Pochkalash",
    "Uvopchi": "Ip O'rovchi",
    "o'rash": "O'rash",
    "reja_ip": "Reja ip",
}


def _role(role: str) -> str:
    return ROLE_UZ.get(role, role)


def _today() -> date:
    return datetime.now(TASHKENT).date()


def _distribution_text(preview: dict, heading: str) -> str:
    total = sum(float(e["amount"]) for e in preview["entries"])
    rows = [
        heading,
        "",
        f"📦 Liniya: {preview['line_name']}",
        f"📅 Sana: {preview['work_date']:%d.%m.%Y}",
        f"⚖️ Jami hajm: {preview['total_kg']:,.2f}",
        "",
        "💰 Taqsimot:",
    ]
    for e in preview["entries"]:
        rows.append(f"• {e['worker']} — {_role(e['role'])}: {float(e['amount']):,.0f} so'm")
    if not preview["entries"]:
        rows.append("• Maosh yozuvi yo'q.")
    rows.extend(["", f"💵 Jami: {total:,.0f} so'm"])
    return "\n".join(rows)


def _confirm_keyboard(line_id: int, work_date: date) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([[InlineKeyboardButton(
        "✅ Tasdiqlash",
        callback_data=f"pauto:ok:{line_id}:{work_date:%Y%m%d}",
    )]])


async def notify_salary_changes(bot, result: dict) -> None:
    """Yangi yoki o'zgargan kunlik maoshlar haqida xodimlarga bir martalik xabar."""
    for entry in result.get("new_entries", []):
        await _send_worker(bot, entry["worker"], (
            "💰 Kunlik maosh hisoblandi\n\n"
            f"📦 Liniya: {entry['line_name']}\n"
            f"👷 Rol: {_role(entry['role'])}\n"
            f"💵 Summa: {entry['amount']:,.0f} so'm"
        ))
    for entry in result.get("changed_entries", []):
        await _send_worker(bot, entry["worker"], (
            "🔄 Kunlik maosh yangilandi (kech partiya qo'shildi)\n\n"
            f"📦 Liniya: {entry['line_name']}\n"
            f"👷 Rol: {_role(entry['role'])}\n"
            f"💵 {entry['previous_amount']:,.0f} → {entry['amount']:,.0f} so'm"
        ))


async def _send_worker(bot, worker: str, text: str) -> None:
    chat_id = get_worker_chat_id(worker)
    if not chat_id:
        return
    try:
        await bot.send_message(chat_id=chat_id, text=text)
    except Exception as exc:
        _log.warning("Maosh xabari yuborilmadi (%s): %s", worker, exc)


async def after_batch_saved(context: ContextTypes.DEFAULT_TYPE, result: dict) -> None:
    """Partiya saqlangach: kech partiya → qayta hisob; hamma kiritdi → tasdiq so'rovi."""
    work_date = result.get("work_date")
    if work_date is None:
        return
    reopened = set(result.get("reopened_line_ids") or [])
    for line_id in result.get("role_line_ids") or []:
        try:
            if line_id in reopened:
                res = await asyncio.to_thread(
                    close_day, closed_by="late-batch", line_id=line_id,
                    work_date=work_date, recompute=True,
                )
                await notify_salary_changes(context.bot, res)
                continue
            preview = await asyncio.to_thread(get_line_day_preview, line_id, work_date)
            if preview["closed"] or not preview["all_entered"]:
                continue
            key = f"pauto_prompted:{line_id}:{work_date:%Y%m%d}"
            if context.application.bot_data.get(key):
                continue
            context.application.bot_data[key] = True
            text = _distribution_text(
                preview,
                "📋 Hamma ishlab chiqaruvchilar kg kiritdi.\n"
                "Taqsimotni tekshirib tasdiqlang. Tasdiqlanmasa 00:00 da "
                "avtomatik tasdiqlanadi.",
            )
            for chat_id in await asyncio.to_thread(get_line_confirmer_chat_ids, line_id):
                try:
                    await context.bot.send_message(
                        chat_id=chat_id, text=text,
                        reply_markup=_confirm_keyboard(line_id, work_date),
                    )
                except Exception as exc:
                    _log.warning("Tasdiq so'rovi yuborilmadi (%s): %s", chat_id, exc)
        except Exception as exc:
            _log.error("Avtomatik maosh tekshiruvi xatosi (liniya %s): %s", line_id, exc)


async def confirm_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    query = update.callback_query
    await query.answer()
    parts = (query.data or "").split(":")
    if len(parts) != 4 or parts[1] != "ok" or not parts[2].isdigit():
        await query.edit_message_text("⚠️ Noto'g'ri so'rov.")
        return
    line_id = int(parts[2])
    try:
        work_date = datetime.strptime(parts[3], "%Y%m%d").date()
    except ValueError:
        await query.edit_message_text("⚠️ Noto'g'ri sana.")
        return
    user_id = query.from_user.id
    if not await asyncio.to_thread(can_confirm_line, user_id, line_id):
        await query.edit_message_text("❌ Bu liniyani tasdiqlashga ruxsatingiz yo'q.")
        return
    res = await asyncio.to_thread(
        close_day, closed_by=f"telegram-confirm:{user_id}", line_id=line_id,
        work_date=work_date, recompute=True,
    )
    line = res["lines"][0] if res["lines"] else None
    if line is None:
        await query.edit_message_text("⚠️ Liniya topilmadi.")
        return
    preview = {**line, "work_date": work_date}
    heading = (
        "ℹ️ Bu kun avval tasdiqlangan." if line["already_closed"] and not line.get("updated")
        else "✅ Kunlik maosh tasdiqlandi."
    )
    await query.edit_message_text(_distribution_text(preview, heading))
    await notify_salary_changes(context.bot, res)


async def run_auto_confirm(bot, work_date: date) -> None:
    if work_date < AUTO_START_DATE:
        return
    results = await asyncio.to_thread(auto_confirm_day, work_date)
    for res in results:
        for line in res["lines"]:
            if not line["already_closed"] or line.get("updated"):
                _log.info(
                    "Avtomatik maosh: %s %s → %.2f", line["line_name"], work_date,
                    line["total_kg"],
                )
        await notify_salary_changes(bot, res)


async def _midnight_loop(app) -> None:
    # Ishga tushganda: o'tgan kunlar (bot o'chiq bo'lgan bo'lsa) — idempotent.
    for back in range(CATCH_UP_DAYS, 0, -1):
        try:
            await run_auto_confirm(app.bot, _today() - timedelta(days=back))
        except Exception as exc:
            _log.error("Avtomatik maosh (catch-up) xatosi: %s", exc)
    while True:
        now = datetime.now(TASHKENT)
        nxt = (now + timedelta(days=1)).replace(hour=0, minute=0, second=30, microsecond=0)
        await asyncio.sleep(max((nxt - now).total_seconds(), 30))
        try:
            await run_auto_confirm(app.bot, _today() - timedelta(days=1))
        except Exception as exc:
            _log.error("Avtomatik maosh (00:00) xatosi: %s", exc)


async def start_auto_payroll(app) -> None:
    """Application.post_init — 00:00 avtomatik tasdiq tsiklini ishga tushiradi."""
    app.create_task(_midnight_loop(app))
    _log.info("Avtomatik kunlik maosh tasdig'i ishga tushdi (00:00 Toshkent).")


def register_auto_payroll_handlers(app) -> None:
    app.add_handler(CallbackQueryHandler(confirm_callback, pattern=r"^pauto:"))


__all__ = [
    "AUTO_PAYROLL_CLOSED_BY", "after_batch_saved", "register_auto_payroll_handlers",
    "start_auto_payroll", "run_auto_confirm",
]
