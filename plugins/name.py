import asyncio
from html import escape
from unicodedata import category

from pyrogram import Client
from pyrogram.enums import ParseMode
from pyrogram.errors import RPCError
from pyrogram.types import Message
from sqlalchemy.exc import SQLAlchemyError

import config
from core.plugins import Example, ParsedOptions, Plugin, PluginContext, handlers as h
from utils import get_logger

logger = get_logger(__name__)


class NamePlugin(Plugin):
    id = "name"
    category = "Utility"
    description = "Set or restore your Telegram profile name."

    def __init__(self) -> None:
        self._lock = asyncio.Lock()

    @h.command(
        "name",
        signature="[-p] [first name]",
        description=(
            "Set your first name temporarily. Run without arguments to restore "
            "your saved first and last names. Use -p to set a permanent first name "
            "and clear the backup."
        ),
        examples=(
            Example("{cmd} Zaidu 🛸"),
            Example("{cmd}"),
            Example("{cmd} -p Zaidu 🛸"),
        ),
        prefixes=config.CMD_PREFIX,
        parse_mode="disabled",
        sudo=False,
        share=False,
        grantable=False,
    )
    async def name_command(
        self,
        client: Client,
        message: Message,
        ctx: PluginContext["NamePlugin"],
        args: ParsedOptions,
    ) -> None:
        if not ctx.actor_is_owner or ctx.actor_id is None:
            return

        raw_name = args.positional[0].strip() if args.positional else ""
        parts = raw_name.split(maxsplit=1)
        permanent = bool(parts and parts[0] == "-p")
        if permanent and len(parts) == 1:
            await ctx.edit("Usage: .name -p <first name>", message=message)
            return
        first_name = parts[1] if permanent else raw_name
        if first_name and (
            len(first_name) > 64
            or any(category(char) in {"Cc", "Cs", "Zl", "Zp"} for char in first_name)
            or all(category(char) in {"Cf", "Zs"} for char in first_name)
        ):
            await ctx.edit("Enter a first name with 1–64 characters on one line.", message=message)
            return

        store = ctx.get_config("ACCESS_STORE")
        error_message = None
        restored_name = None
        try:
            async with self._lock:
                if not first_name:
                    saved = await store.get_saved_profile_name(ctx.actor_id)
                    if saved is None:
                        error_message = "No saved name to restore."
                    elif await client.update_profile(
                        first_name=saved.first_name, last_name=saved.last_name or ""
                    ):
                        restored_name = " ".join(
                            part for part in (saved.first_name, saved.last_name) if part
                        )
                    else:
                        error_message = "Telegram could not restore your saved name."
                else:
                    current = await client.get_me()
                    if not permanent:
                        await store.save_original_profile_name(
                            current.id, current.first_name, current.last_name
                        )
                    if current.first_name != first_name and not await client.update_profile(
                        first_name=first_name
                    ):
                        error_message = "Telegram could not update your first name."
                    elif permanent:
                        await store.clear_saved_profile_name(current.id)
        except RPCError as error:
            error_message = f"Telegram could not update your profile. {error}"
        except SQLAlchemyError:
            logger.exception("Could not access the saved profile name")
            error_message = "Could not access your saved name. Retry the command."

        if error_message is not None:
            await ctx.edit(error_message, message=message)
            return

        if restored_name is not None:
            response = f"Restored name: <code>{escape(restored_name)}</code>"
            parse_mode = ParseMode.HTML
        else:
            response = (
                f"Set your first name permanently to {first_name}."
                if permanent
                else f"Set your first name to {first_name}."
            )
            parse_mode = ParseMode.DISABLED

        try:
            if await message.react("👍"):
                if restored_name is not None:
                    await ctx.send(response, reply_to=message, parse_mode=parse_mode)
                return
        except RPCError:
            pass

        await ctx.edit(response, message=message, parse_mode=parse_mode)
