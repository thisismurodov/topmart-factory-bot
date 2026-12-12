"""Ishchi narxi 0 mahsulot: bot partiyada jim 0 so'm yozmasin.

Tekshiradi:
  • qoida (SQL) API'dagi dashboard filtri bilan aynan bir xil;
  • qoida haqiqiy PostgreSQL'da to'g'ri mahsulotlarni tanlaydi (liniya
    stavkasi bilan to'lanadiganlar kirmaydi, product_rate_pooled kiradi);
  • narxi 0 mahsulot tanlanganda ogohlantirish + tasdiq so'raladi, narxli
    mahsulot to'g'ridan-to'g'ri miqdorga o'tadi;
  • «Boshqa mahsulot» ro'yxatga qaytaradi, «Baribir davom etish» belgilaydi;
  • savat, ishchi va admin xabarlarida «ishchi narxi yo'q» aniq ko'rinadi.
"""

import os
import re
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from unittest.mock import AsyncMock

import psycopg2

from tests._db_isolation import point_db_to_schema, restore_db_url
from bot import database as db
from bot.handlers import input_handler as ih

_API_PRODUCTS_TS = (
    Path(__file__).resolve().parents[2] / "api-server" / "src" / "routes" / "products.ts"
)


def _norm(sql: str) -> str:
    return re.sub(r"\s+", " ", sql).strip()


class RuleParityTest(unittest.TestCase):
    def test_bot_rule_matches_api_rule(self):
        src = _API_PRODUCTS_TS.read_text(encoding="utf-8")
        m = re.search(r"export const WORKER_RATE_MISSING_SQL = `(.*?)`;", src, re.S)
        self.assertIsNotNone(m, "API WORKER_RATE_MISSING_SQL topilmadi")
        self.assertEqual(_norm(m.group(1)), _norm(db.WORKER_RATE_MISSING_SQL))


SCHEMA = f"topmart_zero_rate_test_{os.getpid()}_{int(time.time())}"


class RuleSqlTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        conn = psycopg2.connect(os.environ["DATABASE_URL"])
        conn.autocommit = True
        with conn.cursor() as cur:
            cur.execute(f'CREATE SCHEMA "{SCHEMA}"')
            cur.execute(f'SET search_path TO "{SCHEMA}"')
            cur.execute("""
                CREATE TABLE products (
                    name TEXT PRIMARY KEY, rate NUMERIC(12,2) NOT NULL DEFAULT 0,
                    payroll_method TEXT NOT NULL DEFAULT 'PRODUCT_RATE',
                    line_id INTEGER, active BOOLEAN NOT NULL DEFAULT TRUE,
                    in_production BOOLEAN NOT NULL DEFAULT TRUE)
            """)
            cur.execute("""
                CREATE TABLE line_role_config (
                    line_id INTEGER NOT NULL, role_key TEXT NOT NULL,
                    rate NUMERIC(12,2) NOT NULL DEFAULT 0,
                    pay_mode TEXT NOT NULL DEFAULT 'pooled')
            """)
            cur.execute("""
                INSERT INTO line_role_config VALUES
                  (1, 'producer', 1350, 'pooled'),
                  (2, 'reja_ip', 0, 'product_rate_pooled'),
                  (3, 'eshish', 0, 'product_rate_individual')
            """)
            cur.execute("""
                INSERT INTO products (name, rate, payroll_method, line_id, active, in_production) VALUES
                  ('narxsiz dona',        0,   'PRODUCT_RATE',  NULL, TRUE,  TRUE),
                  ('narxli dona',         100, 'PRODUCT_RATE',  NULL, TRUE,  TRUE),
                  ('liniya stavkasi',     0,   'ROLE_BASED_KG', 1,    TRUE,  TRUE),
                  ('liniyada product',    0,   'PRODUCT_RATE',  1,    TRUE,  TRUE),
                  ('legacy role',         0,   'ROLE_BASED_KG', 9,    TRUE,  TRUE),
                  ('reja narxsiz',        0,   'ROLE_BASED_KG', 2,    TRUE,  TRUE),
                  ('personal zero', 0, 'ROLE_BASED_KG', 3, TRUE, TRUE),
                  ('reja narxli',         150, 'ROLE_BASED_KG', 2,    TRUE,  TRUE),
                  ('arxiv',               0,   'PRODUCT_RATE',  NULL, FALSE, TRUE),
                  ('faqat ombor',         0,   'PRODUCT_RATE',  NULL, TRUE,  FALSE)
            """)
        conn.close()
        cls._old = point_db_to_schema(SCHEMA)

    @classmethod
    def tearDownClass(cls):
        restore_db_url(cls._old)
        conn = psycopg2.connect(os.environ["DATABASE_URL"])
        conn.autocommit = True
        with conn.cursor() as cur:
            cur.execute(f'DROP SCHEMA IF EXISTS "{SCHEMA}" CASCADE')
        conn.close()

    def test_rule_selects_exactly_rate_dependent_zero_products(self):
        expected = {
            "narxsiz dona": True,
            "narxli dona": False,
            "liniya stavkasi": False,   # liniya stavkasi bilan to'lanadi
            "liniyada product": True,   # PRODUCT_RATE — products.rate dan
            "legacy role": True,        # config'siz liniya — products.rate dan
            "reja narxsiz": True,       # product_rate_pooled — products.rate dan
            "personal zero": True,
            "reja narxli": False,
            "arxiv": False,
            "faqat ombor": False,
            "yo'q mahsulot": False,
        }
        got = {name: db.product_worker_rate_missing(name) for name in expected}
        self.assertEqual(got, expected)


def _callback_update(data: str):
    query = SimpleNamespace(
        data=data,
        answer=AsyncMock(),
        edit_message_text=AsyncMock(),
        edit_message_reply_markup=AsyncMock(),
        message=SimpleNamespace(reply_text=AsyncMock()),
    )
    update = SimpleNamespace(
        callback_query=query,
        effective_message=query.message,
        effective_chat=SimpleNamespace(id=1),
    )
    return update, query


def _buttons(markup):
    return [b.callback_data for row in markup.inline_keyboard for b in row]


class ChooseProductWarningTest(unittest.IsolatedAsyncioTestCase):
    async def test_zero_rate_product_asks_confirmation(self):
        update, query = _callback_update("product:Leska 65 gramm")
        ctx = SimpleNamespace(user_data={"worker": "Gullola"})
        with mock.patch.object(ih, "product_worker_rate_missing", return_value=True):
            state = await ih.choose_product(update, ctx)
        self.assertEqual(state, ih.CONFIRM_ZERO_RATE)
        text = query.edit_message_text.await_args.args[0]
        self.assertIn("ishchi narxi kiritilmagan", text)
        self.assertIn("0 so'm", text)
        self.assertEqual(
            _buttons(query.edit_message_text.await_args.kwargs["reply_markup"]),
            ["zerorate_ok", "zerorate_back", "cancel"],
        )
        self.assertNotIn("zero_rate_ack", ctx.user_data)

    async def test_priced_product_goes_straight_to_quantity(self):
        update, query = _callback_update("product:Reja ip 100 gr / Oq")
        ctx = SimpleNamespace(user_data={"worker": "Gullola", "zero_rate_ack": True})
        with mock.patch.object(ih, "product_worker_rate_missing", return_value=False):
            state = await ih.choose_product(update, ctx)
        self.assertEqual(state, ih.ENTER_QUANTITY)
        self.assertIn("Necha dona", query.edit_message_text.await_args.args[0])
        self.assertNotIn("zero_rate_ack", ctx.user_data)

    async def test_back_returns_to_product_list(self):
        update, query = _callback_update("zerorate_back")
        ctx = SimpleNamespace(user_data={"worker": "Gullola", "product": "Leska 65 gramm"})
        with mock.patch.object(ih, "products_inline_keyboard", return_value="KB"):
            state = await ih.confirm_zero_rate(update, ctx)
        self.assertEqual(state, ih.CHOOSE_PRODUCT)
        self.assertNotIn("product", ctx.user_data)
        self.assertEqual(query.edit_message_text.await_args.kwargs["reply_markup"], "KB")

    async def test_continue_marks_acknowledged_and_asks_quantity(self):
        update, query = _callback_update("zerorate_ok")
        ctx = SimpleNamespace(user_data={"worker": "Gullola", "product": "Leska 65 gramm"})
        state = await ih.confirm_zero_rate(update, ctx)
        self.assertEqual(state, ih.ENTER_QUANTITY)
        self.assertTrue(ctx.user_data["zero_rate_ack"])

    def test_conversation_registers_zero_rate_state(self):
        handler = ih.build_conversation_handler()
        patterns = [h.pattern.pattern for h in handler.states[ih.CONFIRM_ZERO_RATE]]
        self.assertIn(r"^zerorate_(ok|back)$", patterns)


class CartAndNoticeTest(unittest.IsolatedAsyncioTestCase):
    async def test_cart_line_flags_zero_rate_item(self):
        message = SimpleNamespace(reply_text=AsyncMock())
        update = SimpleNamespace(effective_message=message)
        ctx = SimpleNamespace(user_data={
            "worker": "Gullola", "product": "Leska 65 gramm", "quantity": 10,
            "weight_kg": 0.0, "zero_rate_ack": True, "items": [],
        })
        with mock.patch.object(ih, "get_product_method", return_value="PRODUCT_RATE"), \
             mock.patch.object(ih, "calc_earnings", return_value=0.0), \
             mock.patch.object(ih, "get_product_pieces_per_box", return_value=1), \
             mock.patch.object(ih, "get_product_label_info",
                               return_value={"sku": "", "profile_kg": 0.0, "roll_length_m": 0.0}):
            state = await ih._add_item(update, ctx)
        self.assertEqual(state, ih.AFTER_ITEM)
        self.assertTrue(ctx.user_data["items"][0]["zero_rate"])
        self.assertNotIn("zero_rate_ack", ctx.user_data)
        self.assertIn("ishchi narxi yo'q", message.reply_text.await_args.args[0])

    async def test_admin_and_worker_notices_name_zero_rate_products(self):
        items = [
            {"product": "Leska 65 gramm", "quantity": 10, "weight_kg": 0.0, "zero_rate": True},
            {"product": "Reja ip 100 gr / Oq", "quantity": 5, "weight_kg": 0.0},
        ]
        ctx = SimpleNamespace(bot=SimpleNamespace(send_message=AsyncMock()))
        await ih._notify_admin(ctx, "Gullola", "GU-1", items, 937.5)
        admin_text = ctx.bot.send_message.await_args.kwargs["text"]
        self.assertIn("Ishchi narxi yo'q", admin_text)
        self.assertIn("Leska 65 gramm", admin_text.split("Ishchi narxi yo'q")[1])
        self.assertNotIn("Reja ip", admin_text.split("Ishchi narxi yo'q")[1])

        with mock.patch.object(ih, "get_worker_chat_id", return_value=42), \
             mock.patch.object(ih, "get_worker_monthly", return_value=[]):
            await ih._notify_worker(ctx, "Gullola", "GU-1", items, 937.5)
        self.assertIn("Ishchi narxi yo'q", ctx.bot.send_message.await_args.kwargs["text"])

    def test_no_note_when_all_items_priced(self):
        self.assertEqual(ih._zero_rate_note([{"product": "X", "zero_rate": False}]), "")


if __name__ == "__main__":
    unittest.main()
