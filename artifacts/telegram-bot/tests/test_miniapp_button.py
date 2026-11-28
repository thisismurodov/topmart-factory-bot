import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from bot import keyboards
from bot.handlers import miniapp


def _texts(kb):
    return [b.text if hasattr(b, "text") else b for row in kb.keyboard for b in row]


class MiniAppButtonTests(unittest.IsolatedAsyncioTestCase):
    def test_button_in_admin_and_omborchi_menus_only(self):
        self.assertIn(keyboards.MINIAPP_BUTTON, _texts(keyboards.admin_reply_keyboard()))
        self.assertIn(keyboards.MINIAPP_BUTTON, _texts(keyboards.omborchi_reply_keyboard()))
        self.assertNotIn(keyboards.MINIAPP_BUTTON, _texts(keyboards.packer_menu_keyboard()))
        self.assertNotIn(keyboards.MINIAPP_BUTTON, _texts(keyboards.main_menu_keyboard()))

    def _update(self):
        return SimpleNamespace(
            message=SimpleNamespace(reply_text=AsyncMock()),
            effective_chat=SimpleNamespace(id=42),
        )

    async def test_allowed_roles_get_inline_web_app_button(self):
        for role in ("admin", "omborchi"):
            upd = self._update()
            with patch.object(miniapp, "get_user_role", return_value={"role": role}), \
                 patch.object(miniapp.config, "OMBOR_APP_URL", "https://x.test/ombor/"):
                await miniapp.open_miniapp(upd, None)
            kb = upd.message.reply_text.await_args.kwargs["reply_markup"]
            btn = kb.inline_keyboard[0][0]
            self.assertEqual(btn.web_app.url, "https://x.test/ombor/")

    async def test_other_roles_rejected_without_button(self):
        for row in (None, {"role": "packer"}, {"role": "worker"}, {"role": "blocked"}):
            upd = self._update()
            with patch.object(miniapp, "get_user_role", return_value=row), \
                 patch.object(miniapp.config, "OMBOR_APP_URL", "https://x.test/ombor/"):
                await miniapp.open_miniapp(upd, None)
            self.assertNotIn("reply_markup", upd.message.reply_text.await_args.kwargs)


if __name__ == "__main__":
    unittest.main()
