"""Cutover yozishni to'xtatish rejimi (agent/distribution bot tomoni).

`public.system_mode` faqat cutover runbookidagi
`scripts/cutover/sql/maintenance-on.sql` bilan yaratiladi; jadval yo'q bo'lsa
rejim `active`. Bazadagi guard trigger yozuvni baribir rad etadi.
"""
from __future__ import annotations

import logging
import time

from database import get_db

_log = logging.getLogger("distribution.system_mode")

DEFAULT_MESSAGE = (
    "🛠 Tizim yangilanmoqda. Hozircha ma'lumot kiritib bo'lmaydi — "
    "birozdan keyin qayta urinib ko'ring."
)
_CACHE_SECONDS = 3.0
_cache = None


def read_system_mode() -> dict:
    with get_db() as conn:
        cur = conn.cursor()
        cur.execute("SELECT to_regclass('public.system_mode') IS NOT NULL")
        if not cur.fetchone()[0]:
            return {"mode": "active", "message": None}
        cur.execute("SELECT mode, message FROM public.system_mode WHERE id = 1")
        row = cur.fetchone()
    if not row or row[0] != "maintenance":
        return {"mode": "active", "message": None}
    msg = (row[1] or "").strip()
    return {"mode": "maintenance", "message": f"🛠 {msg}" if msg else DEFAULT_MESSAGE}


def get_system_mode() -> dict:
    global _cache
    now = time.monotonic()
    if _cache and now - _cache[0] < _CACHE_SECONDS:
        return _cache[1]
    try:
        value = read_system_mode()
    except Exception as exc:
        _log.warning("system_mode o'qilmadi: %s", exc)
        return _cache[1] if _cache else {"mode": "active", "message": None}
    _cache = (now, value)
    return value


def reset_cache_for_tests() -> None:
    global _cache
    _cache = None
