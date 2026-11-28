"""Bot nasiya to'lovi: natijasi noma'lum to'lov yo'qolmaydi va ikki marta yozilmaydi.

Ssenariylar (sharhdagi):
  1) to'lov yozildi, javob yo'qoldi → qayta urinish 503/429/401 oldi → yana qayta urinish:
     har safar o'sha kalit, oxirida server asl to'lovni qaytaradi (replayed).
  2) A savdoga noma'lum to'lov → B savdoga to'lov → A qayta: A kaliti saqlangan.
  3) noma'lum to'lov turganda shu savdoga boshqa summa kiritilsa — API chaqirilmaydi.
"""
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, patch

from bot import api_client
from bot.handlers import debts as h


def _ok(amount, replayed=False):
    return True, {"amount": amount, "debtAmount": "0", "status": "paid", "replayed": replayed}, 200


class DefiniteRejectTest(TestCase):
    def test_only_post_lookup_errors_are_definite(self):
        for s in (0, 400, 404, 409, 422):
            self.assertTrue(api_client.is_definite_reject(s), s)
        for s in (None, 401, 403, 429, 500, 502, 503, 504):
            self.assertFalse(api_client.is_definite_reject(s), s)


class UncertainDebtPaymentTest(IsolatedAsyncioTestCase):
    def setUp(self):
        self.ctx = SimpleNamespace(user_data={})
        self.calls = []

    def _api(self, responses):
        def fn(sale_id, amount, key, chat_id, note=""):
            self.calls.append((sale_id, amount, key))
            return responses.pop(0)
        return fn

    def test_lost_response_then_rejected_retry_keeps_key(self):
        resp = [(False, "timeout", None), (False, "Texnik ish", 503), (False, "Ko'p so'rov", 429),
                (False, "Sessiya", 401), _ok("20.00", replayed=True)]
        with patch.object(h, "add_sale_payment", side_effect=self._api(resp)):
            for _ in range(4):
                r = h.add_debt_payment(self.ctx, 1, 7, 20, "x", currency="USD", cust_id=3)
                self.assertFalse(r["ok"]); self.assertTrue(r["uncertain"])
                self.assertIsNotNone(h.pending_payment(self.ctx, 7))
            r = h.add_debt_payment(self.ctx, 1, 7, 20, "x")
        self.assertTrue(r["ok"]); self.assertTrue(r["replayed"])
        self.assertEqual(len({c[2] for c in self.calls}), 1)  # bitta kalit
        self.assertIsNone(h.pending_payment(self.ctx, 7))

    def test_other_sale_does_not_drop_pending_key(self):
        resp = [(False, "timeout", None), _ok("5.00"), _ok("20.00", replayed=True)]
        with patch.object(h, "add_sale_payment", side_effect=self._api(resp)):
            h.add_debt_payment(self.ctx, 1, 7, 20, "A")   # A — noma'lum
            h.add_debt_payment(self.ctx, 1, 8, 5, "B")    # B — muvaffaqiyatli
            self.assertIsNotNone(h.pending_payment(self.ctx, 7))
            r = h.add_debt_payment(self.ctx, 1, 7, 20, "A")
        self.assertTrue(r["ok"])
        self.assertEqual(self.calls[0][2], self.calls[2][2])
        self.assertNotEqual(self.calls[0][2], self.calls[1][2])

    def test_different_amount_blocked_while_uncertain(self):
        with patch.object(h, "add_sale_payment", side_effect=self._api([(False, "timeout", None)])):
            h.add_debt_payment(self.ctx, 1, 7, 20, "A")
            r = h.add_debt_payment(self.ctx, 1, 7, 15, "A")
        self.assertFalse(r["ok"]); self.assertTrue(r["uncertain"])
        self.assertEqual(len(self.calls), 1)

    def test_definite_reject_clears(self):
        with patch.object(h, "add_sale_payment", side_effect=self._api([(False, "timeout", None), (False, "ortiq", 422)])):
            h.add_debt_payment(self.ctx, 1, 7, 20, "A")
            r = h.add_debt_payment(self.ctx, 1, 7, 20, "A")
        self.assertFalse(r.get("uncertain", False))
        self.assertIsNone(h.pending_payment(self.ctx, 7))

    async def test_typed_amount_then_retry_button(self):
        """Matn orqali kiritilgan summa noma'lum bo'lsa — «Qayta yuborish» tugmasi o'sha kalit bilan yuboradi."""
        self.ctx.user_data.update({"debt_sale_id": 7, "debt_currency": "USD", "debt_cust_id": 3, "debt_max": 50})
        msg = SimpleNamespace(text="20", reply_text=AsyncMock())
        resp = [(False, "timeout", None), _ok("20.00", replayed=True)]
        with patch.object(h, "add_sale_payment", side_effect=self._api(resp)):
            await h.debt_amount_received(SimpleNamespace(message=msg, effective_chat=SimpleNamespace(id=1)), self.ctx)
            kb = msg.reply_text.call_args.kwargs["reply_markup"]
            self.assertEqual(kb.inline_keyboard[0][0].callback_data, "dbt_retry:7")
            q = SimpleNamespace(data="dbt_retry:7", answer=AsyncMock(), edit_message_text=AsyncMock())
            await h.cb_dbt_retry(SimpleNamespace(callback_query=q, effective_chat=SimpleNamespace(id=1)), self.ctx)
        self.assertEqual(self.calls[0], self.calls[1])
        self.assertIn("qabul qilindi", q.edit_message_text.call_args.args[0])
        self.assertIsNone(h.pending_payment(self.ctx, 7))

    async def test_opening_sale_with_pending_shows_retry_not_amount_prompt(self):
        self.ctx.user_data["debt_pay_pending"] = {"7": {"amount": "20.00", "key": "k", "currency": "USD", "cust_id": 3}}
        q = SimpleNamespace(data="dbt_sale:7:USD:3", answer=AsyncMock(), edit_message_text=AsyncMock())
        r = await h.cb_dbt_sale(SimpleNamespace(callback_query=q), self.ctx)
        self.assertEqual(r, h.ConversationHandler.END)
        self.assertEqual(q.edit_message_text.call_args.kwargs["reply_markup"].inline_keyboard[0][0].callback_data, "dbt_retry:7")
