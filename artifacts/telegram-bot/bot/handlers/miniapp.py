"""«📱 Ilovani ochish» — ombor Mini App'ni ochuvchi INLINE web_app tugmasi.

Reply-keyboard web_app tugmalari iOS/Telegram Web'da initData'ni yo'qotadi,
shuning uchun reply tugma bosilganda inline web_app tugmali xabar yuboriladi
(distribution botdagi send_field_btn naqshi). Faqat admin va omborchi.
"""
from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update, WebAppInfo
from telegram.ext import ContextTypes, MessageHandler, filters

from .. import config
from ..database import get_user_role
from ..keyboards import MINIAPP_BUTTON

ALLOWED_ROLES = ("admin", "omborchi")


def miniapp_keyboard(url: str) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        [[InlineKeyboardButton("📱 Ombor ilovasini ochish", web_app=WebAppInfo(url=url))]]
    )


async def open_miniapp(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> None:
    if update.message is None or update.effective_chat is None:
        return
    row = get_user_role(update.effective_chat.id)
    if row is None or row["role"] not in ALLOWED_ROLES:
        await update.message.reply_text("⛔ Ilova faqat admin va omborchilar uchun.")
        return
    url = config.OMBOR_APP_URL
    if not url:
        await update.message.reply_text("⚠️ Ilova manzili sozlanmagan (OMBOR_APP_URL).")
        return
    await update.message.reply_text(
        "Qoldiqlar va harakatlar tarixini ilovada ko'ring:",
        reply_markup=miniapp_keyboard(url),
    )


def register(app) -> None:
    # Boshqa conversation handlerlardan OLDIN — tugma har qanday holatda ishlaydi
    # va joriy suhbat holatini buzmaydi.
    app.add_handler(MessageHandler(filters.Regex(rf"^{MINIAPP_BUTTON}$"), open_miniapp))
