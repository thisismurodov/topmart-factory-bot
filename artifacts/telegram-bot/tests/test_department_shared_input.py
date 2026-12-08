"""Bo'lim tanlanganda: maosh bo'linadigan bo'limda ishchi so'ralmaydi, faqat bo'lim mahsulotlari chiqadi."""

import unittest
from types import SimpleNamespace
from unittest import mock
from unittest.mock import AsyncMock

from bot.handlers import input_handler as ih


def _update(data: str):
    query = SimpleNamespace(data=data, answer=AsyncMock(), edit_message_text=AsyncMock())
    return SimpleNamespace(callback_query=query), query


def _buttons(markup) -> list[str]:
    return [b.text for row in markup.inline_keyboard for b in row]


class DepartmentSharedInputTest(unittest.IsolatedAsyncioTestCase):
    def _ctx(self, dept: dict):
        return SimpleNamespace(user_data={"_depts": {dept["id"]: dept}})

    async def test_shared_department_skips_worker_and_filters_products(self):
        dept = {"id": 207, "name": "Kurtka 2", "members": ["Munira", "Shohida"], "shared": True}
        ctx = self._ctx(dept)
        upd, query = _update("dept:207")

        def names(line_id=None):
            return ["Polipropilen ip 2 x 1500 / Oq"] if line_id == 207 else ["A", "B", "Polipropilen ip 2 x 1500 / Oq"]

        with mock.patch("bot.database.get_product_names", side_effect=names), \
             mock.patch.object(ih, "get_product_names", side_effect=names):
            state = await ih.choose_department(upd, ctx)

        self.assertEqual(state, ih.CHOOSE_PRODUCT)
        self.assertEqual(ctx.user_data["worker"], "Munira")
        self.assertEqual(ctx.user_data["dept_members"], ["Munira", "Shohida"])
        text = query.edit_message_text.call_args.args[0]
        self.assertIn("Munira, Shohida", text)
        self.assertNotIn("biriktirilmagan", text)
        markup = query.edit_message_text.call_args.kwargs["reply_markup"]
        self.assertEqual(_buttons(markup), ["Polipropilen ip 2 x 1500 / Oq"])
        self.assertEqual(ih._who_label(ctx), "Kurtka 2 (Munira, Shohida)")

    async def test_individual_department_still_asks_worker(self):
        dept = {"id": 5, "name": "Strupa", "members": ["Dildora 1", "Dildora 2"], "shared": False}
        ctx = self._ctx(dept)
        upd, query = _update("dept:5")
        state = await ih.choose_department(upd, ctx)
        self.assertEqual(state, ih.CHOOSE_WORKER)
        self.assertNotIn("worker", ctx.user_data)
        self.assertIn("Dildora 1", _buttons(query.edit_message_text.call_args.kwargs["reply_markup"]))

    async def test_department_without_linked_products_falls_back_with_warning(self):
        dept = {"id": 8, "name": "Yangi", "members": ["Ali"], "shared": False}
        ctx = self._ctx(dept)
        upd, query = _update("dept:8")

        def names(line_id=None):
            return [] if line_id == 8 else ["A", "B"]

        with mock.patch("bot.database.get_product_names", side_effect=names), \
             mock.patch.object(ih, "get_product_names", side_effect=names):
            await ih.choose_department(upd, ctx)
        text = query.edit_message_text.call_args.args[0]
        self.assertIn("biriktirilmagan", text)
        self.assertEqual(_buttons(query.edit_message_text.call_args.kwargs["reply_markup"]), ["A", "B"])


if __name__ == "__main__":
    unittest.main()
