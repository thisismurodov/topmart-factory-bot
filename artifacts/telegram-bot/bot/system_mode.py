"""Cutover yozishni to'xtatish rejimi (bot tomoni).

`public.system_mode` jadvali faqat cutover runbookidagi
`scripts/cutover/sql/maintenance-on.sql` bilan yaratiladi; init_db() uni
yaratmaydi. Jadval yo'q bo'lsa — rejim `active`.

Rejim `maintenance` bo'lsa bot har qanday xabar yoki tugmaga «Tizim
yangilanmoqda» deb javob beradi va handlerlarni to'xtatadi. Bazadagi trigger
esa shunga qaramay yozuvni rad etadi (ikkinchi himoya qatlami).
"""
from __future__ import annotations

import logging
import time

from telegram.ext import ApplicationHandlerStop

from .database import get_conn

_log = logging.getLogger(__name__)

DEFAULT_MESSAGE = (
    "🛠 Tizim yangilanmoqda. Hozircha ma'lumot kiritib bo'lmaydi — "
    "birozdan keyin qayta urinib ko'ring."
)
_CACHE_SECONDS = 3.0
_cache: tuple[float, dict] | None = None


def read_system_mode() -> dict:
    with get_conn() as (_conn, cur):
        cur.execute("SELECT to_regclass('public.system_mode') IS NOT NULL AS present")
        if not cur.fetchone()["present"]:
            return {"mode": "active", "message": None}
        cur.execute("SELECT mode, message FROM public.system_mode WHERE id = 1")
        row = cur.fetchone()
    if not row or row["mode"] != "maintenance":
        return {"mode": "active", "message": None}
    msg = (row["message"] or "").strip()
    return {"mode": "maintenance", "message": f"🛠 {msg}" if msg else DEFAULT_MESSAGE}


def get_system_mode() -> dict:
    global _cache
    now = time.monotonic()
    if _cache and now - _cache[0] < _CACHE_SECONDS:
        return _cache[1]
    try:
        value = read_system_mode()
    except Exception as exc:  # baza vaqtincha javob bermasa — oxirgi ma'lum holat
        _log.warning("system_mode o'qilmadi: %s", exc)
        return _cache[1] if _cache else {"mode": "active", "message": None}
    _cache = (now, value)
    return value


def reset_cache_for_tests() -> None:
    global _cache
    _cache = None


async def reject_during_maintenance(update, context) -> None:
    mode = get_system_mode()
    if mode["mode"] != "maintenance":
        return
    text = mode["message"] or DEFAULT_MESSAGE
    if getattr(update, "callback_query", None):
        await update.callback_query.answer(text[:190], show_alert=True)
    elif getattr(update, "effective_message", None):
        await update.effective_message.reply_text(text)
    raise ApplicationHandlerStop
