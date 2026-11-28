"""Bot «🛒 Savdo»: natijasi noma'lum savdo muzlatiladi — faqat o'sha kalit bilan qayta yuboriladi.

Javob yo'qolsa (timeout/5xx) orqaga qaytib tarkibni o'zgartirish yoki bekor qilish yangi kalit
bilan ikkinchi savdo yozib yuborishi mumkin edi. Bu testlar shunday bo'lmasligini tekshiradi.
"""
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from bot.handlers import sales as h


def _upd(data):
    query = SimpleNamespace(data=data, answer=AsyncMock(), edit_message_text=AsyncMock())
    return SimpleNamespace(callback_query=query, effective_chat=SimpleNamespace(id=42),
                           message=SimpleNamespace(reply_text=AsyncMock()))


def _sale():
    return {"items": [{"product_id": 7, "product_name": "Arqon", "sale_type": "dona", "quantity": 3.0,
                       "unit_price": 1000, "currency": "UZS", "line_total": 3000}],
            "customer_id": 5, "op_key": "op-key-0001"}


def _sold(replayed):
    return {"replayed": replayed, "sale": {
        "id": 99, "customerName": "Ali", "paymentType": "naqd", "debtAmount": 0, "currency": "UZS",
        "items": [{"productName": "Arqon", "saleType": "dona", "quantity": 3, "unitPrice": 1000,
                   "currency": "UZS", "lineTotal": 3000}]}}


class UncertainSaleTest(IsolatedAsyncioTestCase):
    async def test_timeout_freezes_sale_until_same_key_retry(self):
        ctx = SimpleNamespace(user_data={"sale": _sale()}, bot=SimpleNamespace(send_message=AsyncMock(), send_photo=AsyncMock()))
        calls = []

        def api(payload, chat_id):
            calls.append(payload)
            return [(False, "timeout", None), (False, "Texnik ish", 503), (False, "Sessiya", 401),
                    (True, _sold(True), 200)][len(calls) - 1]

        with patch.object(h, "api_create_sale", side_effect=api):
            self.assertEqual(await h.confirm_callback(_upd("sv_confirm"), ctx), h.SALE_CONFIRM)
            self.assertEqual(ctx.user_data["sale"]["uncertain"], "sv_confirm")

            # Orqaga / bekor / boshqa to'lov turi — bloklangan, API chaqirilmaydi, savdo o'zgarmaydi.
            for action in ("sv_back", "sv_cancel", "sv_confirm_nasiya"):
                self.assertEqual(await h.confirm_callback(_upd(action), ctx), h.SALE_CONFIRM)
            self.assertEqual(len(calls), 1)
            self.assertEqual(ctx.user_data["sale"]["op_key"], "op-key-0001")

            # Yangi savdo boshlash va /cancel ham bloklangan.
            with patch.object(h, "_is_admin", return_value=True):
                self.assertEqual(await h.sale_start(_upd("x"), ctx), h.SALE_CONFIRM)
            self.assertEqual(await h.cancel_text(_upd("x"), ctx), h.SALE_CONFIRM)
            self.assertIn("sale", ctx.user_data)

            # Qayta urinish 503/401 oldi — asl natija hali noma'lum, savdo muzlatilgan qoladi.
            for _ in range(2):
                self.assertEqual(await h.confirm_callback(_upd("sv_confirm"), ctx), h.SALE_CONFIRM)
                self.assertEqual(ctx.user_data["sale"]["uncertain"], "sv_confirm")
            self.assertEqual(await h.confirm_callback(_upd("sv_back"), ctx), h.SALE_CONFIRM)

            # Qayta yuborish: o'sha kalit va tarkib → server asl savdoni qaytaradi, ikkinchi chek yo'q.
            self.assertEqual(await h.confirm_callback(_upd("sv_confirm"), ctx), h.ConversationHandler.END)
        self.assertEqual(len(calls), 4)
        self.assertTrue(all(c == calls[0] for c in calls))
        self.assertNotIn("sale", ctx.user_data)
        ctx.bot.send_message.assert_not_awaited()

    async def test_definite_reject_unfreezes(self):
        ctx = SimpleNamespace(user_data={"sale": _sale()})
        with patch.object(h, "api_create_sale", return_value=(False, "yetarli emas", 409)):
            self.assertEqual(await h.confirm_callback(_upd("sv_confirm"), ctx), h.SALE_CONFIRM)
        self.assertNotIn("uncertain", ctx.user_data["sale"])
        # Aniq rad — orqaga qaytib tuzatish mumkin.
        with patch.object(h, "_totals_summary", return_value="3 000 so'm"):
            self.assertEqual(await h.confirm_callback(_upd("sv_back"), ctx), h.SALE_ITEMS)
