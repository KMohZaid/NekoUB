import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from pyrogram import ContinuePropagation
from pyrogram.enums import ParseMode
from pyrogram.errors import BadRequest
from sqlalchemy.exc import SQLAlchemyError

from core.access.database import AccessStore
from core.access.models import SavedProfileName
from core.plugins.manager import PluginManager
from plugins.name import NamePlugin


class NameCommandTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.user = SimpleNamespace(id=42, first_name="Original", last_name="Surname")
        self.saved_names = {}
        self.store = Mock(spec=AccessStore)
        self.store.get_saved_profile_name.side_effect = self.saved_names.get
        self.store.save_original_profile_name.side_effect = self.save_name
        self.store.clear_saved_profile_name.side_effect = (
            lambda user_id: self.saved_names.pop(user_id, None)
        )
        self.client = Mock(me=self.user)
        self.client.get_me = AsyncMock(return_value=self.user)
        self.client.update_profile = AsyncMock(side_effect=self.update_name)
        plugin = NamePlugin()
        manager = PluginManager(
            self.client,
            Path("plugins"),
            prefix=".",
            config={"ACCESS_STORE": self.store},
            user_client=self.client,
            access_store=self.store,
        )
        self.handler = manager._build_handler(plugin, plugin.declarations()[0])

    def save_name(self, user_id, first_name, last_name):
        self.saved_names.setdefault(
            user_id,
            SavedProfileName(user_id=user_id, first_name=first_name, last_name=last_name),
        )

    def update_name(self, *, first_name, last_name=None):
        self.user.first_name = first_name
        if last_name is not None:
            self.user.last_name = last_name
        return True

    async def invoke(self, text, actor_id=42, *, reaction=True, reaction_error=None):
        message = SimpleNamespace(
            text=text,
            from_user=SimpleNamespace(id=actor_id),
            react=AsyncMock(return_value=reaction, side_effect=reaction_error),
            edit_text=AsyncMock(),
            reply_text=AsyncMock(),
        )
        with self.assertRaises(ContinuePropagation) as raised:
            await self.handler.callback(self.client, message)
        self.assertIsNone(raised.exception.__cause__)
        return message

    async def test_temporary_name_preserves_original_across_changes_and_restores_both(self):
        message = await self.invoke(".name Zaidu 🛸")
        self.client.update_profile.assert_awaited_once_with(first_name="Zaidu 🛸")
        message.react.assert_awaited_once_with("👍")
        message.edit_text.assert_not_awaited()
        message.reply_text.assert_not_awaited()
        self.assertEqual(self.user.last_name, "Surname")
        await self.invoke(".name O'Neil  🚀")
        self.assertEqual(self.user.first_name, "O'Neil  🚀")
        self.user.last_name = "Changed elsewhere"
        message = await self.invoke(".name")
        self.client.update_profile.assert_awaited_with(
            first_name="Original", last_name="Surname"
        )
        message.react.assert_awaited_once_with("👍")
        message.reply_text.assert_awaited_once_with(
            "Restored name: <code>Original Surname</code>", parse_mode=ParseMode.HTML
        )
        message.edit_text.assert_not_awaited()
        self.assertEqual(self.saved_names[42].first_name, "Original")

    async def test_restore_clears_last_name_when_original_had_none(self):
        self.user.first_name = "<Original & Co>"
        self.user.last_name = None
        await self.invoke(".name Temporary")
        self.user.last_name = "Changed elsewhere"
        message = await self.invoke(".name", reaction_error=BadRequest("Reactions disabled"))
        self.client.update_profile.assert_awaited_with(
            first_name="<Original & Co>", last_name=""
        )
        message.react.assert_awaited_once_with("👍")
        message.reply_text.assert_not_awaited()
        message.edit_text.assert_awaited_once_with(
            "Restored name: <code>&lt;Original &amp; Co&gt;</code>", parse_mode=ParseMode.HTML
        )

    async def test_permanent_change_clears_backup_and_establishes_a_new_original(self):
        await self.invoke(".name Temporary")
        message = await self.invoke(".name -p Permanent 🛸")
        message.react.assert_awaited_once_with("👍")
        message.edit_text.assert_not_awaited()
        self.client.update_profile.assert_awaited_with(first_name="Permanent 🛸")
        self.assertNotIn(42, self.saved_names)
        self.client.update_profile.reset_mock()
        message = await self.invoke(".name")
        self.client.update_profile.assert_not_awaited()
        message.react.assert_not_awaited()
        message.edit_text.assert_awaited_once_with(
            "No saved name to restore.", parse_mode=ParseMode.DISABLED
        )
        await self.invoke(".name Temporary again")
        self.assertEqual(self.saved_names[42].first_name, "Permanent 🛸")

    async def test_successful_change_edits_when_reaction_returns_false(self):
        message = await self.invoke(".name Zaidu 🛸", reaction=False)
        message.react.assert_awaited_once_with("👍")
        message.edit_text.assert_awaited_once_with(
            "Set your first name to Zaidu 🛸.", parse_mode=ParseMode.DISABLED
        )

    async def test_failed_permanent_update_keeps_the_saved_name(self):
        await self.invoke(".name Temporary")
        self.client.update_profile.side_effect = BadRequest("Invalid name")
        message = await self.invoke(".name -p Rejected")
        self.assertEqual(self.saved_names[42].first_name, "Original")
        self.store.clear_saved_profile_name.assert_not_awaited()
        message.react.assert_not_awaited()
        self.assertIn("Telegram could not update", message.edit_text.call_args.args[0])

    async def test_failed_backup_prevents_temporary_update(self):
        self.store.save_original_profile_name.side_effect = SQLAlchemyError("Unavailable")
        with self.assertLogs("plugins.name", level="ERROR"):
            await self.invoke(".name Temporary")
        self.client.update_profile.assert_not_awaited()

    async def test_rejects_invalid_names_without_touching_profile_or_backup(self):
        for text in (".name -p", ".name " + "a" * 65, ".name Zaidu\n🛸", ".name \u200d"):
            with self.subTest(text=text):
                message = await self.invoke(text)
                message.edit_text.assert_awaited_once()
        self.client.get_me.assert_not_awaited()
        self.client.update_profile.assert_not_awaited()
        self.assertEqual(self.store.mock_calls, [])

    async def test_owner_only(self):
        command = NamePlugin().declarations()[0].options.command
        self.assertFalse(command.sudo or command.share or command.grantable)
        message = await self.invoke(".name New name", actor_id=73)
        message.react.assert_not_awaited()
        message.edit_text.assert_not_awaited()
        self.client.update_profile.assert_not_awaited()
        self.assertEqual(self.store.mock_calls, [])
