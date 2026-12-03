"""Focused safety tests for the DM-001 Telegram conversation (cart flow)."""
import io
import unittest
from contextlib import ExitStack
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from telegram.ext import CallbackQueryHandler, ConversationHandler

from bot.handlers import vehicle_handoff as vh


def _message(text=""):
    return SimpleNamespace(
        text=text,
        reply_text=AsyncMock(),
        reply_document=AsyncMock(),
    )


def _query(data):
    msg = _message()
    return SimpleNamespace(
        data=data,
        from_user=SimpleNamespace(id=10),
        message=msg,
        answer=AsyncMock(),
        edit_message_text=AsyncMock(),
    )


def _ctx(state):
    return SimpleNamespace(user_data={"vh": state})


class VehicleHandoffSafetyTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        # Default: draft server unreachable — never touch the network in tests.
        self._draft_patches = [
            patch.object(vh, "get_vehicle_handoff_draft", return_value=(False, "offline", None)),
            patch.object(vh, "save_vehicle_handoff_draft", return_value=(False, "offline", None)),
            patch.object(vh, "discard_vehicle_handoff_draft", return_value=(False, "offline", None)),
            patch.object(vh, "finalize_vehicle_handoff_draft", return_value=(False, "offline", None)),
            # Review re-labels weight sources; never hit the network for it.
            patch.object(vh, "get_vehicle_handoff_products", return_value=[]),
        ]
        for p in self._draft_patches:
            p.start()

    def tearDown(self):
        for p in self._draft_patches:
            p.stop()

    def test_counted_sku_always_checks_fifo_even_if_profile_matches_average(self):
        from decimal import Decimal
        p = {"name": "20 x 5 strupa", "sku": "20-X-5-STRUPA", "unit_weight_kg": "0.25",
             "available_weight_kg": "25", "available_quantity": 100}
        with patch.object(vh, "get_receipt_load_plan", return_value=vh.LoadPlan(Decimal("1.15"), "sanoq")) as lookup:
            self.assertEqual(vh._piece_load_kg(9, p, 5), Decimal("1.15"))
            lookup.assert_called_once_with(9, p["name"], 5, confirmed_sku=p["sku"])
            self.assertEqual(vh._piece_load_plan(9, p, 5).source, "sanoq")
            lookup.reset_mock()
            self.assertEqual(vh._piece_load_kg(4, p, 5), Decimal("1.25"))
            self.assertEqual(vh._piece_load_plan(4, p, 5).source,
                             "Mahsulot profili — 1 dona 0.25 kg")
            lookup.assert_not_called()

    async def test_cart_and_review_show_weight_source_without_changing_row(self):
        state = {"token": "tok", "warehouse": {"id": 9, "name": "C-03"}, "done": set(),
                 "cart": [{"mahsulot_id": 9, "name": "Perchatka", "quantity": 96,
                           "weight": 2.448, "pieces_per_box": 12, "unit_type": "dona"},
                          {"mahsulot_id": 5, "name": "Lenta", "quantity": 3, "weight": 6.5,
                           "pieces_per_box": 1, "unit_type": "kg", "measured_packages": True}]}
        text, _ = vh._cart_view(state)
        self.assertIn("Vazn manbasi: tugatishda qayta tekshiriladi", text)
        self.assertIn(vh.MEASURED_SOURCE, text)
        q = _query("vh:tok:finish")
        products = [{"mahsulot_id": 9, "name": "Perchatka", "unit_weight_kg": "0.0255",
                     "available_quantity": 972, "available_weight_kg": "20.25"}]
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_vehicle_handoff_products", return_value=products), \
             patch.object(vh, "get_mahsulot_prices", return_value={}), \
             patch.object(vh, "get_receipt_load_plan",
                          return_value=vh.LoadPlan(Decimal("2.4480"), "Kirim hujjati #7 — 1 dona 0.0255 kg")):
            self.assertEqual(await vh.cart_callback(SimpleNamespace(callback_query=q), _ctx(state)), vh.REVIEW)
        self.assertIn("Kirim hujjati #7", q.edit_message_text.call_args.args[0])
        self.assertEqual(state["cart"][0]["weight"], 2.448)
        with patch.object(vh, "get_vehicle_handoff_products", return_value=products), \
             patch.object(vh, "get_receipt_load_plan",
                          return_value=vh.LoadPlan(Decimal("2.0000"), "Kirim hujjati #8")):
            vh._refresh_sources(state)
        self.assertIn("manba o‘zgargan", state["cart"][0]["weight_source"])
        self.assertEqual((state["cart"][0]["quantity"], state["cart"][0]["weight"]), (96, 2.448))

    async def test_lot_split_lists_each_batch_and_keeps_cart(self):
        from bot.receipt_load_weight import LotGroup, LotSplitError
        err = LotSplitError([LotGroup((vh_count := "Tasdiqlangan fizik sanoq (C-03, 24.11.2026)",), Decimal(30), Decimal("0.115")),
                             LotGroup(("Kirim hujjati #12, 01.12.2026",), Decimal(50), Decimal("0.12"))], 40)
        product = {"mahsulot_id": 9, "name": "10x10 Strupa", "unit_type": "dona", "sku": "X",
                   "available_quantity": 80, "pieces_per_box": 10}
        state = {"token": "tok", "warehouse": {"id": 9, "name": "C-03"},
                 "pending_product": product, "cart": []}
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("40"))
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "_piece_load_plan", side_effect=err):
            self.assertEqual(await vh.enter_quantity(update, _ctx(state)), vh.QUANTITY)
        reply = update.message.reply_text.call_args.args[0]
        self.assertIn(f"1) {vh_count}: 30 dona × 0.115 kg", reply)
        self.assertIn("2) Kirim hujjati #12, 01.12.2026: 50 dona × 0.12 kg", reply)
        self.assertIn("ko‘pi bilan 30 dona", reply)
        self.assertEqual(state["cart"], [])
    async def test_receipt_weight_for_400_sacks_and_mixed_stock_guard(self):
        product = {"mahsulot_id": 9, "name": "Vayenni Qop", "unit_type": "dona",
                   "available_quantity": 1000, "available_weight_kg": "47.625",
                   "unit_weight_kg": "0.047625", "pieces_per_box": 100}
        state = {"token": "tok", "warehouse": {"id": 4, "name": "C-03"},
                 "pending_product": product, "cart": []}
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("400"))
        with patch.object(vh, "_admin", return_value=True):
            self.assertEqual(await vh.enter_quantity(update, _ctx(state)), vh.CART)
            self.assertEqual(state["cart"][0]["weight"], 19.05)
            self.assertEqual(state["cart"][0]["pieces_per_box"], 100)
            state["pending_product"] = dict(product, available_weight_kg="50")
            with patch.object(vh, "get_receipt_load_plan", side_effect=ValueError("Kirim mos emas")):
                self.assertEqual(await vh.enter_quantity(update, _ctx(state)), vh.QUANTITY)
            self.assertEqual(len(state["cart"]), 1)

    async def test_mixed_stock_uses_proven_receipt_weight(self):
        from decimal import Decimal
        product = {"mahsulot_id": 9, "name": "Perchatka Qora Nuxta", "unit_type": "dona",
                   "available_quantity": 1752, "available_weight_kg": "40.14",
                   "unit_weight_kg": "0.0255", "pieces_per_box": 12}
        state = {"token": "tok", "warehouse": {"id": 9, "name": "C-03"},
                 "pending_product": product, "cart": []}
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("96"))
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_receipt_load_plan", return_value=vh.LoadPlan(Decimal("2.4480"), "Kirim hujjati #7")) as receipt:
            self.assertEqual(await vh.enter_quantity(update, _ctx(state)), vh.CART)
        receipt.assert_called_once_with(9, product["name"], 96)
        self.assertEqual(state["cart"][0]["weight"], 2.448)
        self.assertEqual(state["cart"][0]["pieces_per_box"], 12)

    async def test_changed_receipt_weight_blocks_old_cart(self):
        from decimal import Decimal
        state = {"token": "tok", "done": set(), "warehouse": {"id": 9},
                 "cart": [{"mahsulot_id": 9, "quantity": 96, "weight": 2.448, "unit_type": "dona"}]}
        q = _query("vh:tok:create")
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_vehicle_handoff_products", return_value=[
                 {"mahsulot_id": 9, "name": "Perchatka Qora Nuxta", "unit_weight_kg": "0.0255",
                  "available_quantity": 972, "available_weight_kg": "20.25"}]), \
             patch.object(vh, "get_receipt_load_plan", return_value=vh.LoadPlan(Decimal("2.0000"), "Kirim hujjati #8")), \
             patch.object(vh, "create_vehicle_handoff") as create:
            self.assertEqual(await vh.confirm_create(
                SimpleNamespace(callback_query=q), _ctx(state)), vh.REVIEW)
            create.assert_not_called()

    async def test_stale_sack_cart_cannot_create_handoff(self):
        state = {"token": "tok", "done": set(), "warehouse": {"id": 4},
                 "cart": [{"mahsulot_id": 9, "quantity": 400, "weight": 400, "unit_type": "dona"}]}
        q = _query("vh:tok:create")
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_vehicle_handoff_products", return_value=[
                 {"mahsulot_id": 9, "unit_weight_kg": "0.047625", "available_quantity": 1000,
                  "available_weight_kg": "47.625"}]), \
             patch.object(vh, "create_vehicle_handoff") as create:
            self.assertEqual(await vh.confirm_create(
                SimpleNamespace(callback_query=q), _ctx(state)), vh.REVIEW)
            create.assert_not_called()

    async def test_kg_only_stock_accepts_packages_but_not_excess_weight(self):
        state = {"token": "tok", "warehouse": {"id": 4, "name": "C-03"},
                 "pending_product": {"mahsulot_id": 29, "name": "Shroki 3.5",
                                     "unit_type": "kg", "available_quantity": 0,
                                     "available_weight_kg": "107.2"}}
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("108"))
        with patch.object(vh, "_admin", return_value=True):
            self.assertEqual(await vh.enter_weight(update, _ctx(state)), vh.WEIGHT)
            update.message = _message("20.55")
            self.assertEqual(await vh.enter_weight(update, _ctx(state)), vh.QUANTITY)
            update.message = _message("9")
            self.assertEqual(await vh.enter_quantity(update, _ctx(state)), vh.CART)
        self.assertEqual(state["cart"][0]["quantity"], 9)
        self.assertEqual(state["cart"][0]["weight"], 20.55)
        self.assertEqual(vh._cart_totals(state["cart"], {29: Decimal("10000")})[2], Decimal("205500"))

    def test_omborchi_is_allowed_but_other_roles_are_denied(self):
        with patch.object(vh, "get_user_role", return_value={"role": "omborchi"}):
            self.assertTrue(vh._admin(10))
        with patch.object(vh, "get_user_role", return_value={"role": "worker"}):
            self.assertFalse(vh._admin(10))

    async def test_non_admin_cannot_start(self):
        update = SimpleNamespace(
            effective_user=SimpleNamespace(id=99),
            effective_chat=SimpleNamespace(id=99),
            update_id=1,
            message=_message(),
        )
        with patch.object(vh, "_admin", return_value=False):
            state = await vh.start(update, SimpleNamespace(user_data={}))
        self.assertEqual(state, ConversationHandler.END)
        update.message.reply_text.assert_awaited_once()

    def test_stale_token_is_rejected_before_callback_data_is_used(self):
        query = _query("vh:old-token:create")
        context = _ctx({"token": "new-token"})
        with patch.object(vh, "_admin", return_value=True):
            state, _ = vh._valid(query, context)
        self.assertIsNone(state)

    async def test_quantity_must_be_positive_integer(self):
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("0"))
        context = _ctx({"pending_product": {"available_quantity": 4}, "pending_weight": "20.55"})
        with patch.object(vh, "_admin", return_value=True):
            state = await vh.enter_quantity(update, context)
        self.assertEqual(state, vh.QUANTITY)
        update.message.reply_text.assert_awaited_once()

    async def test_old_weight_screen_without_pending_product_expires(self):
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("1.2345"))
        context = _ctx({})
        with patch.object(vh, "_admin", return_value=True):
            state = await vh.enter_weight(update, context)
        self.assertEqual(state, ConversationHandler.END)

    async def test_measured_total_and_nine_packages_override_profile(self):
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("9"))
        state = {"token": "tok", "warehouse": {"id": 4, "name": "C-03"},
                 "pending_weight": "20.55",
                 "pending_product": {"mahsulot_id": 29, "name": "P",
                                     "available_quantity": 1200, "unit_weight_kg": "0.0255",
                                     "pieces_per_box": 12, "unit_type": "kg"}}
        with patch.object(vh, "_admin", return_value=True):
            result = await vh.enter_quantity(update, _ctx(state))
        self.assertEqual(result, vh.CART)
        self.assertEqual(state["cart"][0]["weight"], 20.55)
        self.assertEqual(state["cart"][0]["quantity"], 9)
        self.assertEqual(state["cart"][0]["pieces_per_box"], 1)
        self.assertTrue(state["cart"][0]["measured_packages"])
        self.assertNotIn("pending_qty", state)
        self.assertIn("9 ta etiketka", update.message.reply_text.call_args.args[0])
        update.message.reply_text.assert_awaited_once()

    async def test_leska_box_totals_keep_measured_kg(self):
        for weight, expected in [("0.09166667", 11), ("0.06666667", 8)]:
            with self.subTest(weight=weight):
                state = {"token": "tok", "warehouse": {"id": 4, "name": "C-03"},
                         "pending_product": {"mahsulot_id": 29, "name": "Leska",
                                             "available_quantity": 120, "unit_type": "dona",
                                             "unit_weight_kg": weight, "pieces_per_box": 120}}
                update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("120"))
                with patch.object(vh, "_admin", return_value=True):
                    result = await vh.enter_quantity(update, _ctx(state))
                self.assertEqual(result, vh.CART)
                self.assertEqual(state["cart"][0]["quantity"], 120)
                self.assertEqual(state["cart"][0]["weight"], expected)

    async def test_dona_1000_uses_profile_and_ten_box_labels(self):
        state = {"token": "tok", "warehouse": {"id": 4, "name": "C-03"},
                 "pending_product": {"mahsulot_id": 29, "name": "Qop ip 100 talik",
                                     "available_quantity": 1000, "unit_type": "dona",
                                     "unit_weight_kg": "0.1150", "pieces_per_box": 100}}
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("1000"))
        with patch.object(vh, "_admin", return_value=True):
            result = await vh.enter_quantity(update, _ctx(state))
        self.assertEqual(result, vh.CART)
        self.assertEqual(state["cart"][0]["quantity"], 1000)
        self.assertEqual(state["cart"][0]["weight"], 115)
        self.assertEqual(state["cart"][0]["pieces_per_box"], 100)
        self.assertNotIn("measured_packages", state["cart"][0])
        self.assertIn("10 ta etiketka", update.message.reply_text.call_args.args[0])

    async def test_start_recovers_kg_and_archives_legacy_dona_packages(self):
        kg = {"mahsulot_id": 1, "name": "Shlanka", "quantity": 6,
              "weight": 21.55, "unit_type": "kg", "pieces_per_box": 1,
              "measured_packages": True}
        old_dona = {"mahsulot_id": 2, "name": "Qop ip", "quantity": 10,
                    "weight": 115, "pieces_per_box": 1, "measured_packages": True}
        state = {"token": "old", "warehouse": {"id": 4, "name": "C-03"},
                 "done": set(), "cart": [kg, old_dona]}
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message())
        saved = (True, {"draft": {"operationKey": "vehicle-handoff-draft:1:1"}, "revision": 1}, 200)
        with patch.object(vh, "_admin", return_value=True), patch.object(vh, "_token", return_value="new"), \
             patch.object(vh, "get_vehicle_handoff_draft",
                          return_value=(True, {"draft": None, "revision": 0, "finalizedHandoffId": None}, 200)), \
             patch.object(vh, "save_vehicle_handoff_draft", return_value=saved) as save:
            result = await vh.start(update, _ctx(state))
        self.assertEqual(result, vh.MENU)
        self.assertEqual(state["cart"], [kg])
        self.assertEqual(state["recovered_entries"], [old_dona])
        self.assertEqual(state["token"], "new")
        # Moved to the server: legacy row kept verbatim (10 qadoq / 115 kg),
        # never turned into a piece count inside the cart items.
        args = save.call_args.args
        self.assertEqual(args[0], "tg-10")
        self.assertEqual(args[1], 0)
        self.assertEqual([it["mahsulotId"] for it in args[3]], [1])
        self.assertEqual(args[4], [{"mahsulotId": 2, "name": "Qop ip", "quantity": 10,
                                    "weightKg": 115.0, "unitType": None,
                                    "measuredPackages": True}])
        self.assertEqual(state["draft"]["revision"], 1)
        self.assertIn("Qop ip: 115 kg, 10 qadoq", update.message.reply_text.call_args.args[0])

    async def test_invalid_measured_weight_never_adds_cart_item(self):
        for weight in (None, 0, -1, "NaN", "Infinity", "bad", "0.02555"):
            with self.subTest(weight=weight):
                update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message(str(weight)))
                state = {"pending_product": {"available_quantity": 1200, "unit_weight_kg": weight}}
                with patch.object(vh, "_admin", return_value=True):
                    result = await vh.enter_weight(update, _ctx(state))
                self.assertEqual(result, vh.WEIGHT)
                self.assertFalse(state.get("cart"))

    async def test_warehouse_selector_only_shows_c03(self):
        query = _query("vh:tok:new")
        context = _ctx({"token": "tok", "done": set()})
        warehouses = [
            {"id": 1, "name": "C-03", "eligible": True, "reason": None},
            {"id": 2, "name": "C-05", "eligible": False, "reason": "dona qoldiq yo‘q"},
            {"id": 3, "name": "Xomashyo", "eligible": False,
             "reason": "tayyor mahsulot ombori emas"},
        ]
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_vehicle_handoff_source_warehouses",
                          return_value=warehouses):
            state = await vh.menu_callback(SimpleNamespace(callback_query=query), context)
        self.assertEqual(state, vh.SOURCE)
        text = query.edit_message_text.await_args.args[0]
        self.assertIn("C-03", str(context.user_data["vh"]["warehouses"]))
        self.assertNotIn("C-05", text)
        self.assertNotIn("Xomashyo", text)
        keyboard = query.edit_message_text.await_args.kwargs["reply_markup"].inline_keyboard
        # Canonical C-03 button + cancel; every other warehouse is excluded.
        self.assertEqual(len(keyboard), 2)
        self.assertEqual(keyboard[0][0].text, "C-03")

    async def test_no_eligible_warehouse_still_lists_reasons(self):
        query = _query("vh:tok:new")
        context = _ctx({"token": "tok", "done": set()})
        warehouses = [
            {"id": 2, "name": "C-05", "eligible": False, "reason": "dona qoldiq yo‘q"},
        ]
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_vehicle_handoff_source_warehouses",
                          return_value=warehouses):
            state = await vh.menu_callback(SimpleNamespace(callback_query=query), context)
        self.assertEqual(state, ConversationHandler.END)
        text = query.edit_message_text.await_args.args[0]
        self.assertNotIn("C-05", text)
        self.assertIn("C-03", text)

    async def test_weight_accepts_comma_and_requires_fresh_package_count(self):
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("20,55"))
        state = {
            "token": "tok", "done": set(),
            "warehouse": {"id": 4, "name": "A"},
            "cart": [],
            "pending_product": {"mahsulot_id": 29, "name": "P",
                                "unit_weight_kg": 2.5, "available_quantity": 10},
            "pending_qty": 3,
        }
        with patch.object(vh, "_admin", return_value=True):
            result = await vh.enter_weight(update, _ctx(state))
        self.assertEqual(result, vh.QUANTITY)
        self.assertEqual(state["cart"], [])
        self.assertEqual(state["pending_weight"], "20.55")
        self.assertNotIn("pending_qty", state)

    async def test_finish_prices_cart_with_savdo_prices(self):
        query = _query("vh:tok:finish")
        state = {
            "token": "tok", "done": set(),
            "warehouse": {"id": 4, "name": "A"},
            "cart": [
                {"mahsulot_id": 29, "name": "P", "quantity": 3, "weight": 7.5},
                {"mahsulot_id": 31, "name": "Q", "quantity": 2, "weight": 1.0},
            ],
        }
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_mahsulot_prices",
                          return_value={29: 4500.0}) as prices:
            result = await vh.cart_callback(
                SimpleNamespace(callback_query=query), _ctx(state))
        self.assertEqual(result, vh.REVIEW)
        prices.assert_called_once_with([29, 31])
        text = query.edit_message_text.await_args.args[0]
        # 3 × 4 500 = 13 500 so‘m; Q has no savdo price → explicit warning.
        self.assertIn("13 500 so‘m", text)
        self.assertIn("Narxi yo‘q", text)
        self.assertIn("Q", text)

    async def test_fractional_decimal_prices_round_half_up_exactly(self):
        """NUMERIC narx Decimal bo'lib keladi; kasr narxda float xatosi bo'lmasin."""
        query = _query("vh:tok:finish")
        state = {
            "token": "tok", "done": set(),
            "warehouse": {"id": 4, "name": "A"},
            "cart": [{"mahsulot_id": 29, "name": "P", "quantity": 3, "weight": 7.5}],
        }
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_mahsulot_prices",
                          return_value={29: Decimal("4500.5")}):
            result = await vh.cart_callback(
                SimpleNamespace(callback_query=query), _ctx(state))
        self.assertEqual(result, vh.REVIEW)
        text = query.edit_message_text.await_args.args[0]
        # 3 × 4500.5 = 13501.5 → HALF_UP → 13 502 (hech qachon 13 501.499…)
        self.assertIn("13 502 so‘m", text)
        # Per-line narx ham HALF_UP: 4500.5 → 4 501 so‘m
        self.assertIn("4 501 so‘m × 3", text)

    async def test_all_callback_states_reject_stale_token_without_side_effects(self):
        """Persisted eski suhbatlar (state indekslari siljigan) xavfsiz tugashi shart.

        Har bir holatdagi HAR BIR callback handler eskirgan token bilan
        chaqirilganda: hech qanday API chaqiruvsiz, holatni oldinga surmasdan
        suhbatni tugatadi. Bu CART kabi yangi holat qo'shilganda eski pickle
        qilingan suhbatlar noto'g'ri handlerga tushsa ham zarar yo'qligini pinlaydi.
        """
        handler = vh.build_vehicle_handoff_handler()
        # Mutatsiyalar: eskirgan token bilan HECH QACHON chaqirilmasligi shart.
        mutation_fns = [
            "create_vehicle_handoff", "prepare_handoff_labels",
            "confirm_handoff_labels_printed", "mark_handoff_handed_over",
            "mark_handoff_stock_transferred", "save_vehicle_handoff_draft",
            "discard_vehicle_handoff_draft", "finalize_vehicle_handoff_draft",
        ]
        # O'qishlar: chaqirilishi mumkin (masalan catch-all ro'yxatni qayta
        # ko'rsatadi) — lekin tarmoqqa chiqmasin deb benign mock qilamiz.
        read_fns = {
            "list_vehicle_handoffs": (True, []),
            "get_vehicle_handoff": (True, {}),
            "get_handoff_labels": (True, {"totalLabels": 0, "labels": []}),
            "get_vehicle_handoff_products": [],
            "get_vehicle_handoff_hidden_products": [],
            "get_vehicle_handoff_source_warehouses": [],
            "get_mahsulot_prices": {},
        }
        checked = 0
        with ExitStack() as es:
            es.enter_context(patch.object(vh, "_admin", return_value=True))
            mocks = {
                fn: es.enter_context(patch.object(vh, fn))
                for fn in mutation_fns if hasattr(vh, fn)
            }
            for fn, ret in read_fns.items():
                if hasattr(vh, fn):
                    es.enter_context(patch.object(vh, fn, return_value=ret))
            for state_id, handlers in handler.states.items():
                for h in handlers:
                    if not isinstance(h, CallbackQueryHandler):
                        continue
                    for payload in ("create", "finish", "new", "do:stock:8", "cancel"):
                        data = f"vh:STALE-TOKEN:{payload}"
                        # Haqiqiy dispatchni aks ettiramiz: PTB pattern mos
                        # kelmagan update'ni handlerga bermaydi.
                        if not h.pattern.match(data):
                            continue
                        query = _query(data)
                        ctx = _ctx({
                            "token": "CURRENT-TOKEN", "done": set(),
                            "warehouse": {"id": 4, "name": "A"},
                            "cart": [{"mahsulot_id": 29, "name": "P",
                                      "quantity": 1, "weight": 1.0}],
                        })
                        result = await h.callback(
                            SimpleNamespace(callback_query=query), ctx)
                        # END, joyida qolish yoki hub'ga (MENU / EXISTING
                        # ro'yxati) qaytish mumkin — lekin ish oqimida OLDINGA
                        # siljish (SOURCE→…→REVIEW yoki lifecycle ijro) taqiq.
                        self.assertIn(
                            result,
                            (ConversationHandler.END, state_id, vh.MENU, vh.EXISTING),
                            f"state={state_id} payload={payload}: eskirgan token "
                            f"holatni {result!r} ga surdi",
                        )
                        checked += 1
            for fn, m in mocks.items():
                self.assertFalse(
                    m.called, f"{fn} eskirgan token bilan chaqirildi!")
        self.assertGreater(checked, 10, "callback handlerlar topilmadi — test vakuum")

    def test_shifted_old_review_create_lands_on_stale_callback(self):
        """Eski pickle: REVIEW numeric 5 edi; yangi 5 = CART. Token user_data
        bilan birga saqlangani uchun mos kelishi mumkin — shuning uchun eski
        'create' tugmasi CART holatida stale_callback'ga (END) tushishi SHART,
        cart_callback yoki create yo'liga emas."""
        handler = vh.build_vehicle_handoff_handler()
        data = "vh:tok:create"
        matching = [h for h in handler.states[vh.CART] if h.pattern.match(data)]
        self.assertTrue(matching, "CART holatida 'create' hech kimga tushmayapti")
        self.assertIs(matching[0].callback, vh.stale_callback)

    def test_review_state_ignores_old_existing_payloads(self):
        """Eski EXISTING numeric 6 edi; yangi 6 = REVIEW. REVIEWda ^vh: catch-all
        yo'q — eski ro'yxat/lifecycle tugmalari umuman match bo'lmasligi shart."""
        handler = vh.build_vehicle_handoff_handler()
        for data in ("vh:tok:hd:14", "vh:tok:warn:stock:14",
                     "vh:tok:do:stock:14", "vh:tok:refresh"):
            hits = [h for h in handler.states[vh.REVIEW] if h.pattern.match(data)]
            self.assertFalse(hits, f"REVIEW eski payloadni ushladi: {data}")

    async def test_shifted_old_warning_do_tap_cannot_execute_lifecycle(self):
        """Eski WARNING numeric 7 edi; yangi 7 = EXISTING (catch-all existing_callback).
        Token mos kelsa ham 'do:stock:N' u yerdan lifecycle BAJARMASLIGI shart."""
        query = _query("vh:tok:do:stock:8")
        state = {"token": "tok", "done": set()}
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "mark_handoff_stock_transferred") as transfer, \
             patch.object(vh, "mark_handoff_handed_over") as handed, \
             patch.object(vh, "confirm_handoff_labels_printed") as printed, \
             patch.object(vh, "list_vehicle_handoffs", return_value=(True, [])):
            result = await vh.existing_callback(
                SimpleNamespace(callback_query=query), _ctx(state))
        transfer.assert_not_called()
        handed.assert_not_called()
        printed.assert_not_called()
        self.assertIn(result, (ConversationHandler.END, vh.EXISTING))

    async def test_finish_with_empty_cart_is_rejected(self):
        query = _query("vh:tok:finish")
        state = {"token": "tok", "done": set(), "cart": []}
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_mahsulot_prices") as prices:
            result = await vh.cart_callback(
                SimpleNamespace(callback_query=query), _ctx(state))
        self.assertEqual(result, vh.CART)
        prices.assert_not_called()

    async def test_drop_removes_only_last_item(self):
        query = _query("vh:tok:drop")
        state = {
            "token": "tok", "done": set(),
            "warehouse": {"id": 4, "name": "A"},
            "cart": [
                {"mahsulot_id": 29, "name": "P", "quantity": 3, "weight": 7.5},
                {"mahsulot_id": 31, "name": "Q", "quantity": 1, "weight": 2.0},
            ],
        }
        with patch.object(vh, "_admin", return_value=True):
            result = await vh.cart_callback(
                SimpleNamespace(callback_query=query), _ctx(state))
        self.assertEqual(result, vh.CART)
        self.assertEqual([it["mahsulot_id"] for it in state["cart"]], [29])

    async def test_duplicate_create_is_not_sent_twice(self):
        query = _query("vh:tok:create")
        state = {"token": "tok", "done": {"create"},
                 "cart": [{"mahsulot_id": 29, "name": "P", "quantity": 3, "weight": 7.5}]}
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "create_vehicle_handoff") as create:
            result = await vh.confirm_create(
                SimpleNamespace(callback_query=query), _ctx(state)
            )
        self.assertEqual(result, vh.REVIEW)
        create.assert_not_called()

    async def test_pdf_send_never_confirms_printed(self):
        query = _query("vh:tok:create")
        state = {
            "token": "tok", "done": set(),
            "warehouse": {"id": 4, "name": "A"},
            "cart": [{"mahsulot_id": 29, "name": "P", "quantity": 3, "weight": 7.5}],
            "prices": {29: 4500.0},
            "draft": {"revision": 2, "operation_key": "vehicle-handoff-draft:7:2"},
        }
        labels = {"totalLabels": 1, "labels": []}
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_vehicle_handoff_products", return_value=[
                 {"mahsulot_id": 29, "unit_weight_kg": "2.5", "available_quantity": 10}]), \
             patch.object(vh, "create_vehicle_handoff", return_value=(True, {"id": 8})) as create, \
             patch.object(vh, "prepare_handoff_labels", return_value=(True, labels)), \
             patch.object(vh, "get_handoff_labels", return_value=(True, labels)), \
             patch.object(vh, "build_batch_session_pdf", return_value=io.BytesIO(b"%PDF")), \
             patch.object(vh, "confirm_handoff_labels_printed") as confirm:
            result = await vh.confirm_create(
                SimpleNamespace(callback_query=query), _ctx(state)
            )
        self.assertEqual(result, vh.EXISTING)
        create.assert_called_once_with(
            4,
            [{"mahsulot_id": 29, "quantity": 3, "weight": 7.5}],
            "vehicle-handoff-draft:7:2",
            "Telegram factory bot; 1 ta tovar; jami kg: 7.5",
        )
        # Success message carries the savdo-priced total.
        success_text = query.edit_message_text.await_args.args[0]
        self.assertIn("13 500 so‘m", success_text)
        query.message.reply_document.assert_awaited_once()
        confirm.assert_not_called()

    async def test_review_shows_expected_package_count_when_available(self):
        query = _query("vh:tok:finish")
        state = {
            "token": "tok", "done": set(),
            "warehouse": {"id": 4, "name": "A"},
            "cart": [{"mahsulot_id": 29, "name": "P", "quantity": 150,
                      "weight": 15, "pieces_per_box": 100}],
        }
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "get_mahsulot_prices", return_value={29: 1}):
            result = await vh.cart_callback(
                SimpleNamespace(callback_query=query), _ctx(state))
        self.assertEqual(result, vh.REVIEW)
        self.assertIn("2 ta", query.edit_message_text.await_args.args[0])

    async def test_lifecycle_warning_does_not_perform_transition(self):
        query = _query("vh:tok:warn:stock:8")
        state = {"token": "tok", "done": set()}
        with patch.object(vh, "_admin", return_value=True), \
             patch.object(vh, "mark_handoff_stock_transferred") as transfer:
            result = await vh.warning_callback(
                SimpleNamespace(callback_query=query), _ctx(state)
            )
        self.assertEqual(result, vh.WARNING)
        transfer.assert_not_called()
        keyboard = query.edit_message_text.await_args.kwargs["reply_markup"]
        self.assertEqual(keyboard.inline_keyboard[0][0].callback_data, "vh:tok:do:stock:8")


def _server_draft(revision=3, items=None, recovered=None):
    return {
        "id": 7, "operatorRef": "tg-10", "status": "active", "revision": revision,
        "sourceWarehouseId": 4, "sourceWarehouseName": "C-03",
        "items": items if items is not None else [
            {"mahsulotId": 29, "name": "Shroki 3.5", "quantity": 9, "weightKg": 20.55,
             "piecesPerBox": 1, "unitType": "kg", "measuredPackages": True},
            {"mahsulotId": 31, "name": "Perchatka", "quantity": 96, "weightKg": 2.448,
             "piecesPerBox": 12, "unitType": "dona"},
        ],
        "recoveredEntries": recovered or [],
        "operationKey": f"vehicle-handoff-draft:7:{revision}",
        "updatedAt": "2026-12-03T10:00:00Z",
    }


def _start_update(uid=10):
    return SimpleNamespace(effective_user=SimpleNamespace(id=uid),
                           effective_chat=SimpleNamespace(id=uid), update_id=5,
                           message=_message())


class VehicleHandoffDraftTest(unittest.IsolatedAsyncioTestCase):
    """Durable server-side draft: restart, /start, errors, repeat finalization."""

    def setUp(self):
        self.es = ExitStack()
        self.es.enter_context(patch.object(vh, "_admin", return_value=True))
        self.get = self.es.enter_context(patch.object(vh, "get_vehicle_handoff_draft"))
        self.save = self.es.enter_context(patch.object(vh, "save_vehicle_handoff_draft"))
        self.discard = self.es.enter_context(patch.object(vh, "discard_vehicle_handoff_draft"))
        self.finalize = self.es.enter_context(patch.object(vh, "finalize_vehicle_handoff_draft"))
        self.es.enter_context(patch.object(vh, "get_vehicle_handoff_products", return_value=[]))
        self.rev = 0

        def _save(ref, expected, warehouse, items, recovered):
            if expected != self.rev:
                return False, {"error": "conflict", "draft": None, "revision": self.rev,
                               "finalizedHandoffId": None}, 409
            self.rev += 1
            return True, {"draft": {"operationKey": f"vehicle-handoff-draft:7:{self.rev}"},
                          "revision": self.rev, "finalizedHandoffId": None}, 200
        self.save.side_effect = _save

    def tearDown(self):
        self.es.close()

    async def test_server_restart_with_empty_session_restores_full_cart(self):
        self.get.return_value = (True, {"draft": _server_draft(), "revision": 3,
                                        "finalizedHandoffId": None}, 200)
        ctx = SimpleNamespace(user_data={})  # restart / cleared session
        update = _start_update()
        self.assertEqual(await vh.start(update, ctx), vh.MENU)
        state = ctx.user_data["vh"]
        self.assertEqual([it["mahsulot_id"] for it in state["cart"]], [29, 31])
        self.assertEqual(state["cart"][0]["weight"], 20.55)
        self.assertEqual(state["cart"][0]["unit_type"], "kg")
        self.assertEqual(state["cart"][1]["pieces_per_box"], 12)
        self.assertEqual(state["draft"], {"revision": 3, "operation_key": "vehicle-handoff-draft:7:3"})
        view = update.message.reply_text.call_args.args[0]
        self.assertIn("Saqlangan yuklash savati", view)
        self.assertIn("zaxirani o‘zgartirmaydi", view)
        q = _query(f"vh:{state['token']}:dcont")
        self.assertEqual(await vh.menu_callback(SimpleNamespace(callback_query=q), ctx), vh.CART)
        self.assertIn("Perchatka", q.edit_message_text.await_args.args[0])
        self.save.assert_not_called()

    async def test_slash_start_fallback_keeps_cart_and_draft(self):
        state = {"token": "tok", "done": set(), "warehouse": {"id": 4, "name": "C-03"},
                 "cart": [{"mahsulot_id": 29, "name": "P", "quantity": 3, "weight": 7.5,
                           "unit_type": "dona", "pieces_per_box": 1}],
                 "draft": {"revision": 2, "operation_key": "vehicle-handoff-draft:7:2"}}
        ctx = _ctx(state)
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10),
                                 effective_message=_message("/start"))
        with patch.object(vh, "_reply_keyboard", return_value=None):
            self.assertEqual(await vh.cancel(update, ctx), ConversationHandler.END)
        self.assertIs(ctx.user_data["vh"], state)
        self.assertIn("saqlangan", update.effective_message.reply_text.call_args.args[0])
        self.discard.assert_not_called()

    async def test_every_cart_change_is_saved_with_revision(self):
        product = {"mahsulot_id": 31, "name": "Perchatka", "unit_type": "dona",
                   "available_quantity": 1000, "available_weight_kg": "25.5",
                   "unit_weight_kg": "0.0255", "pieces_per_box": 12}
        state = {"token": "tok", "done": set(), "warehouse": {"id": 4, "name": "C-03"},
                 "pending_product": product, "cart": []}
        ctx = _ctx(state)
        update = SimpleNamespace(effective_user=SimpleNamespace(id=10), message=_message("24"))
        self.assertEqual(await vh.enter_quantity(update, ctx), vh.CART)
        self.assertEqual(self.save.call_count, 1)
        ref, expected, warehouse, items, recovered = self.save.call_args.args
        self.assertEqual((ref, expected, warehouse["id"]), ("tg-10", 0, 4))
        self.assertEqual(items, [{"mahsulotId": 31, "name": "Perchatka", "quantity": 24,
                                  "weightKg": 0.612, "piecesPerBox": 12, "unitType": "dona"}])
        self.assertEqual(state["draft"]["operation_key"], "vehicle-handoff-draft:7:1")
        q = _query("vh:tok:rm:0")
        with patch.object(vh, "get_vehicle_handoff_products", return_value=[]), \
             patch.object(vh, "get_vehicle_handoff_hidden_products", return_value=[]):
            await vh.cart_callback(SimpleNamespace(callback_query=q), ctx)
        self.assertEqual(state["cart"], [])
        self.assertEqual(self.save.call_args.args[1], 1)
        self.assertEqual(self.save.call_args.args[3], [])
        self.assertEqual(state["draft"]["revision"], 2)

    async def test_edit_removes_only_selected_item(self):
        state = {"token": "tok", "done": set(), "warehouse": {"id": 4, "name": "C-03"},
                 "draft": {"revision": 0, "operation_key": None},
                 "cart": [{"mahsulot_id": 29, "name": "P", "quantity": 3, "weight": 7.5},
                          {"mahsulot_id": 31, "name": "Q", "quantity": 1, "weight": 2.0},
                          {"mahsulot_id": 33, "name": "R", "quantity": 2, "weight": 1.0}]}
        ctx = _ctx(state)
        q = _query("vh:tok:edit")
        self.assertEqual(await vh.cart_callback(SimpleNamespace(callback_query=q), ctx), vh.CART)
        kb = q.edit_message_text.await_args.kwargs["reply_markup"].inline_keyboard
        self.assertEqual(kb[1][0].callback_data, "vh:tok:rm:1")
        q = _query("vh:tok:rm:1")
        self.assertEqual(await vh.cart_callback(SimpleNamespace(callback_query=q), ctx), vh.CART)
        self.assertEqual([it["mahsulot_id"] for it in state["cart"]], [29, 33])
        q = _query("vh:tok:rm:9")
        await vh.cart_callback(SimpleNamespace(callback_query=q), ctx)
        self.assertEqual(len(state["cart"]), 2)
        handler = vh.build_vehicle_handoff_handler()
        hits = [h for h in handler.states[vh.CART] if h.pattern.match("vh:tok:rm:1")]
        self.assertIs(hits[0].callback, vh.cart_callback)

    async def test_delete_needs_explicit_confirmation_and_moves_no_stock(self):
        self.get.return_value = (True, {"draft": _server_draft(), "revision": 3,
                                        "finalizedHandoffId": None}, 200)
        ctx = SimpleNamespace(user_data={})
        await vh.start(_start_update(), ctx)
        token = ctx.user_data["vh"]["token"]
        q = _query(f"vh:{token}:ddel")
        self.assertEqual(await vh.menu_callback(SimpleNamespace(callback_query=q), ctx), vh.MENU)
        self.discard.assert_not_called()
        self.assertIn("Ha, o‘chirish", str(q.edit_message_text.await_args.kwargs["reply_markup"]))
        q = _query(f"vh:{token}:dview")
        await vh.menu_callback(SimpleNamespace(callback_query=q), ctx)
        self.discard.assert_not_called()
        self.discard.return_value = (True, {"draft": None, "revision": 4}, 200)
        q = _query(f"vh:{token}:ddelok")
        with patch.object(vh, "_reply_keyboard", return_value=None), \
             patch.object(vh, "create_vehicle_handoff") as create:
            self.assertEqual(await vh.menu_callback(SimpleNamespace(callback_query=q), ctx),
                             ConversationHandler.END)
        self.discard.assert_called_once_with("tg-10", 3)
        create.assert_not_called()
        self.assertNotIn("vh", ctx.user_data)

    async def test_failed_delete_keeps_the_draft(self):
        state = {"token": "tok", "done": set(), "warehouse": {"id": 4, "name": "C-03"},
                 "cart": [{"mahsulot_id": 29, "name": "P", "quantity": 3, "weight": 7.5}],
                 "draft": {"revision": 3, "operation_key": "vehicle-handoff-draft:7:3"}}
        ctx = _ctx(state)
        self.discard.return_value = (False, "timeout", None)
        q = _query("vh:tok:ddelok")
        await vh.menu_callback(SimpleNamespace(callback_query=q), ctx)
        self.assertIs(ctx.user_data["vh"], state)

    def _review_state(self):
        return {"token": "tok", "done": set(), "warehouse": {"id": 4, "name": "C-03"},
                "prices": {29: 4500.0},
                "cart": [{"mahsulot_id": 29, "name": "Shroki", "quantity": 9, "weight": 20.55,
                          "unit_type": "kg", "pieces_per_box": 1, "measured_packages": True}],
                "draft": {"revision": 3, "operation_key": "vehicle-handoff-draft:7:3"}}

    async def test_create_error_keeps_draft_and_retry_reuses_same_key(self):
        state = self._review_state()
        ctx = _ctx(state)
        with patch.object(vh, "get_vehicle_handoff_products", return_value=[]), \
             patch.object(vh, "create_vehicle_handoff", return_value=(False, "Qoldiq yetarli emas")) as create:
            q = _query("vh:tok:create")
            self.assertEqual(await vh.confirm_create(SimpleNamespace(callback_query=q), ctx),
                             ConversationHandler.END)
        self.assertIn("Savat saqlangan", q.edit_message_text.await_args.args[0])
        self.assertEqual(create.call_args.args[2], "vehicle-handoff-draft:7:3")
        self.assertNotIn("create", state["done"])
        self.assertIs(ctx.user_data["vh"], state)
        self.finalize.assert_not_called()
        self.discard.assert_not_called()

    async def test_repeat_finalization_across_restart_replays_one_handoff(self):
        labels = {"totalLabels": 9, "labels": []}
        calls = []
        def _create(wid, items, key, notes):
            calls.append(key)
            return True, {"id": 55}  # API is idempotent on operationKey
        # 1st attempt: handoff created, bot "dies" before finalize lands.
        self.finalize.return_value = (False, "connection reset", None)
        common = [
            patch.object(vh, "get_vehicle_handoff_products", return_value=[]),
            patch.object(vh, "create_vehicle_handoff", side_effect=_create),
            patch.object(vh, "prepare_handoff_labels", return_value=(True, labels)),
            patch.object(vh, "get_handoff_labels", return_value=(True, labels)),
            patch.object(vh, "build_batch_session_pdf", return_value=io.BytesIO(b"%PDF")),
            patch.object(vh, "_send_actions", new=AsyncMock()),
        ]
        with ExitStack() as es:
            for p in common:
                es.enter_context(p)
            st1 = self._review_state()
            q = _query("vh:tok:create")
            self.assertEqual(await vh.confirm_create(SimpleNamespace(callback_query=q), _ctx(st1)),
                             vh.EXISTING)
            # Duplicate tap on the same message: blocked locally.
            q = _query("vh:tok:create")
            self.assertEqual(await vh.confirm_create(SimpleNamespace(callback_query=q), _ctx(st1)),
                             vh.REVIEW)
            # Restart lost the session: same draft revision restored and
            # finalized again — the SAME operation key is sent.
            st2 = self._review_state()
            q = _query("vh:tok:create")
            await vh.confirm_create(SimpleNamespace(callback_query=q), _ctx(st2))
        self.assertEqual(calls, ["vehicle-handoff-draft:7:3", "vehicle-handoff-draft:7:3"])
        self.finalize.assert_called_with("tg-10", 3, 55)
        # Server self-healed the draft to finalized: /start offers no stale cart.
        self.get.return_value = (True, {"draft": None, "revision": 4, "finalizedHandoffId": 55}, 200)
        ctx = SimpleNamespace(user_data={"vh": dict(self._review_state(), done=set())})
        update = _start_update()
        self.assertEqual(await vh.start(update, ctx), vh.MENU)
        self.assertEqual(ctx.user_data["vh"]["cart"], [])
        self.assertIn("#55", update.message.reply_text.call_args.args[0])
        self.assertIn("Yangi yuklash", str(update.message.reply_text.call_args.kwargs["reply_markup"]))

    async def test_finalized_conflict_blocks_create(self):
        state = self._review_state()
        state["draft"] = {"revision": 3, "operation_key": None, "dirty": True}
        self.save.side_effect = None
        self.save.return_value = (False, {"error": "finalized", "draft": None, "revision": 4,
                                          "finalizedHandoffId": 55}, 409)
        with patch.object(vh, "get_vehicle_handoff_products", return_value=[]), \
             patch.object(vh, "create_vehicle_handoff") as create:
            q = _query("vh:tok:create")
            self.assertEqual(await vh.confirm_create(SimpleNamespace(callback_query=q), _ctx(state)),
                             vh.REVIEW)
        create.assert_not_called()

    async def test_unsaved_draft_never_creates_with_session_key(self):
        """Save timed out (maybe committed, response lost): create is blocked —
        no fallback key that could later yield a second handoff."""
        state = self._review_state()
        state["draft"] = {"revision": 3, "operation_key": None, "dirty": True}
        self.save.side_effect = None
        self.save.return_value = (False, "timeout", None)
        with patch.object(vh, "create_vehicle_handoff") as create:
            q = _query("vh:tok:create")
            self.assertEqual(await vh.confirm_create(SimpleNamespace(callback_query=q), _ctx(state)),
                             vh.REVIEW)
        create.assert_not_called()
        self.assertIn("saqlanmadi", q.answer.await_args.args[0])
        self.assertNotIn("create", state["done"])

    async def test_lost_save_response_is_adopted_when_server_has_same_cart(self):
        """Retry after a committed-but-lost save: server is one revision ahead
        with identical content → adopt its key, create with the DRAFT key."""
        state = self._review_state()
        state["draft"] = {"revision": 3, "operation_key": None, "dirty": True}
        server = _server_draft(revision=4, items=[vh._to_api_item(it) for it in state["cart"]])
        self.save.side_effect = None
        self.save.return_value = (False, {"error": "conflict", "draft": server, "revision": 4,
                                          "finalizedHandoffId": None}, 409)
        with patch.object(vh, "get_vehicle_handoff_products", return_value=[]), \
             patch.object(vh, "create_vehicle_handoff", return_value=(False, "x")) as create:
            q = _query("vh:tok:create")
            await vh.confirm_create(SimpleNamespace(callback_query=q), _ctx(state))
        self.assertEqual(create.call_args.args[2], "vehicle-handoff-draft:7:4")
        # Different content on the server is NOT adopted.
        state = self._review_state()
        state["draft"] = {"revision": 3, "operation_key": None, "dirty": True}
        server = _server_draft(revision=4)
        self.save.return_value = (False, {"error": "conflict", "draft": server, "revision": 4,
                                          "finalizedHandoffId": None}, 409)
        with patch.object(vh, "create_vehicle_handoff") as create:
            q = _query("vh:tok:create")
            self.assertEqual(await vh.confirm_create(SimpleNamespace(callback_query=q), _ctx(state)),
                             vh.REVIEW)
        create.assert_not_called()

    async def test_api_down_falls_back_to_session_cart(self):
        self.get.return_value = (False, "timeout", None)
        state = {"token": "old", "done": set(), "warehouse": {"id": 4, "name": "C-03"},
                 "cart": [{"mahsulot_id": 29, "name": "P", "quantity": 3, "weight": 7.5}]}
        ctx = _ctx(state)
        update = _start_update()
        self.assertEqual(await vh.start(update, ctx), vh.MENU)
        self.assertEqual(len(ctx.user_data["vh"]["cart"]), 1)
        self.assertIn("Server bilan aloqa yo‘q", update.message.reply_text.call_args.args[0])

    def test_legacy_rows_never_enter_saved_items(self):
        state = {"cart": [{"mahsulot_id": 2, "name": "Qop ip", "quantity": 10, "weight": 115,
                           "pieces_per_box": 1, "measured_packages": True}],
                 "warehouse": {"id": 4, "name": "C-03"}}
        vh._split_legacy(state)
        self.assertEqual(state["cart"], [])
        self.assertEqual(state["recovered_entries"][0]["quantity"], 10)
        self.assertEqual(state["recovered_entries"][0]["weight"], 115)


if __name__ == "__main__":
    unittest.main()
