"""Kun yopish tugmasi olib tashlandi; avtomatik tasdiq oqimining ruxsat va
xabarnoma testlari."""

import unittest
from datetime import date
from types import SimpleNamespace
from unittest import mock
from unittest.mock import AsyncMock

from bot import payroll_auto
from bot.handlers import packer
from bot.keyboards import packer_menu_keyboard


def _callback_update(user_id: int, data: str):
    query = SimpleNamespace(
        data=data,
        answer=AsyncMock(),
        edit_message_text=AsyncMock(),
        message=SimpleNamespace(reply_text=AsyncMock()),
        from_user=SimpleNamespace(id=user_id),
    )
    update = SimpleNamespace(
        effective_chat=SimpleNamespace(id=user_id, type="private"),
        effective_user=SimpleNamespace(id=user_id),
        callback_query=query,
    )
    return update, query


def _context():
    return SimpleNamespace(
        bot=SimpleNamespace(send_message=AsyncMock()),
        application=SimpleNamespace(bot_data={}),
    )


_PREVIEW = {
    "line_id": 6, "line_name": "Arqon Bo'lim 3", "work_date": date(2026, 12, 3),
    "total_kg": 100.0,
    "entries": [{"worker": "Gullola", "role": "IShlabchiqaruvchi", "kg": 50,
                 "rate": 1125, "amount": 56250.0}],
    "producers": ["Gullola", "Husnida"], "missing": [], "all_entered": True,
    "closed": False, "closed_by": None,
}


class AutoPayrollHandlerTest(unittest.IsolatedAsyncioTestCase):
    def test_close_button_removed_from_packer_menu(self):
        labels = [b.text for row in packer_menu_keyboard().keyboard for b in row]
        self.assertNotIn("✅ Bugungi partiyalar tugadi", labels)

    async def test_old_close_callback_only_explains(self):
        update, query = _callback_update(201, "pclose:confirm:6")
        await packer.retired_close_day_callback(update, _context())
        self.assertIn("avtomatik", query.edit_message_text.await_args.args[0])

    async def test_prompt_sent_once_when_all_producers_entered(self):
        ctx = _context()
        result = {"role_line_ids": [6], "work_date": date(2026, 12, 3),
                  "reopened_line_ids": []}
        with mock.patch.object(payroll_auto, "get_line_day_preview", return_value=_PREVIEW), \
             mock.patch.object(payroll_auto, "get_line_confirmer_chat_ids", return_value=[201]):
            await payroll_auto.after_batch_saved(ctx, result)
            await payroll_auto.after_batch_saved(ctx, result)
        ctx.bot.send_message.assert_awaited_once()
        kwargs = ctx.bot.send_message.await_args.kwargs
        self.assertEqual(kwargs["chat_id"], 201)
        button = kwargs["reply_markup"].inline_keyboard[0][0]
        self.assertEqual(button.callback_data, "pauto:ok:6:20261203")

    async def test_no_prompt_while_a_producer_is_missing(self):
        ctx = _context()
        preview = {**_PREVIEW, "all_entered": False, "missing": ["Husnida"]}
        with mock.patch.object(payroll_auto, "get_line_day_preview", return_value=preview):
            await payroll_auto.after_batch_saved(
                ctx, {"role_line_ids": [6], "work_date": date(2026, 12, 3)})
        ctx.bot.send_message.assert_not_awaited()

    async def test_late_batch_recomputes_and_notifies_change(self):
        ctx = _context()
        res = {"lines": [], "new_entries": [], "changed_entries": [{
            "line_id": 6, "line_name": "Arqon", "worker": "Gullola",
            "role": "IShlabchiqaruvchi", "rate": 1125, "amount": 60000.0,
            "previous_amount": 56250.0}]}
        with mock.patch.object(payroll_auto, "close_day", return_value=res) as cd, \
             mock.patch.object(payroll_auto, "get_worker_chat_id", return_value=555):
            await payroll_auto.after_batch_saved(ctx, {
                "role_line_ids": [6], "work_date": date(2026, 12, 3),
                "reopened_line_ids": [6]})
        self.assertTrue(cd.call_args.kwargs["recompute"])
        self.assertIn("56,250 → 60,000", ctx.bot.send_message.await_args.kwargs["text"])

    async def test_unauthorized_confirm_writes_nothing(self):
        update, query = _callback_update(999, "pauto:ok:6:20261203")
        with mock.patch.object(payroll_auto, "can_confirm_line", return_value=False), \
             mock.patch.object(payroll_auto, "close_day") as cd:
            await payroll_auto.confirm_callback(update, _context())
        cd.assert_not_called()
        self.assertIn("ruxsat", query.edit_message_text.await_args.args[0])

    async def test_authorized_confirm_closes_that_date(self):
        update, query = _callback_update(201, "pauto:ok:6:20261203")
        res = {"lines": [{"line_id": 6, "line_name": "Arqon", "total_kg": 100.0,
                          "already_closed": False, "updated": False,
                          "entries": _PREVIEW["entries"]}],
               "new_entries": [], "changed_entries": []}
        with mock.patch.object(payroll_auto, "can_confirm_line", return_value=True), \
             mock.patch.object(payroll_auto, "close_day", return_value=res) as cd:
            await payroll_auto.confirm_callback(update, _context())
        self.assertEqual(cd.call_args.kwargs["work_date"], date(2026, 12, 3))
        self.assertEqual(cd.call_args.kwargs["line_id"], 6)
        self.assertIn("tasdiqlandi", query.edit_message_text.await_args.args[0])

    async def test_auto_confirm_ignores_days_before_rollout(self):
        with mock.patch.object(payroll_auto, "auto_confirm_day") as acd:
            await payroll_auto.run_auto_confirm(SimpleNamespace(), date(2026, 12, 1))
        acd.assert_not_called()


if __name__ == "__main__":
    unittest.main()
