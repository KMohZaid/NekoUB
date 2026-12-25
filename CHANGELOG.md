# Changelog

All notable changes to **NekoUB (Android)** are documented in this file.

## [3.0.4] - 2026-12-25
- Added `-1003346545393` alongside `-1001030085238` to the built-in restricted chats list and tightened protection so NekoUB does not run at all in restricted chats — no commands (not even `.todo`, `.kang`, or `.sticker`), message listeners, or automations will run there unless unlocked with the passphrase in Settings.
- Locked Sharing Account Access behind a passphrase in Settings so accidental or unintended access sharing is prevented, with a clear security warning advising you to share access only with completely trusted people and to prefer limited Grants or Share access over full Sudo.
- Hid the Sudo & Share plugin, Delegated Prefixes setting, Sudo/Share/Grant help prefixes, and the Access tab while Sharing Account Access is locked, and added a Re-Lock button in Settings to disable and hide them again anytime.
- Updated the one-time "Run me if you can handle the risk" usage notice to remove the Remind Me Later option and require a 30-second reading timer before Accept & Continue becomes available.

## [3.0.3] - 2026-12-25
- Added built-in protection for chats that strictly disallow userbots (including `-1001030085238`): by default, all other commands and automations are ignored there, and only `.todo`, `.kang`, and `.sticker` are handled.
- Kept `.todo`, `.kang`, and `.sticker` minimal inside restricted chats so they only react, send a short Done/Fail reply if reactions are off, or reply with a single sticker instead of verbose bot messages or lists.
- Added a Restricted Chats Policy banner at the top of the Plugins tab; if your account is a member of any restricted chat, it lists each chat with its photo, title, username, and ID, and tapping a chat opens it directly in Telegram.
- Added a Chat Restrictions section in Settings where you can unlock or re-lock restricted chat limits using the unlock passphrase.
- Added a one-time "Run me if you can handle the risk" usage notice popup explaining responsible use, checking group rules or verifying with admins before running commands, how to report strict anti-userbot chats to Zaidu (`@SaudagarAli`), a short reading timer before accepting, a Remind Me Later option, and a Reset Usage Notice button in Settings.

## [3.0.2] - 2026-12-25
- The Home account card now displays your real Telegram profile photo (cached locally so it still shows when the userbot is stopped), with a clean initials avatar fallback if your account has no profile photo.
- Moved the NekoUB app icon to the top-left header right beside the NekoUB title for a cleaner dashboard layout.

## [3.0.1] - 2026-12-24
- Persisted engine logs (`engine_logs` table) and `Commands Handled` count in SQLite so older logs and command stats survive stops, restarts, and app updates until manually cleared
- Protected Clear Logs with a 10-second hold-to-confirm button and an explanatory note so diagnostic logs are never cleared accidentally
- Protected Reconnect and Reload Plugins on Home with 3-second hold-to-confirm buttons and a warning that they can interrupt ongoing tasks
- Added a quick Check for Updates button directly on the Home screen below Reconnect / Reload Plugins

## [3.0.0] - 2026-12-24
- NekoUB v3.0.0 release build for in-app auto-updater verification

## [2.2.1] - 2026-12-24
- Added in-app auto-updater powered by the `release-metadata` branch (`latest.json` via GitHub Raw) with ABI-matched APK selection
- Added Update Available card on the Home screen (between Start/Stop and Background Health) with live download progress bar, SHA-256 verification, View Changelog modal, and Android FileProvider installer intent
- Automatic cleanup of downloaded update APKs once the installed version matches or exceeds them, and direct install reuse if already downloaded
- Configurable startup-only update check frequency in Settings (`1h`, `6h`, `12h` default, `24h`) with local caching and manual Check Now button
- Release workflow now automatically publishes `latest.json` to the dedicated `release-metadata` orphan branch on every GitHub Release

## [2.2.0] - 2026-12-24
- Official GitHub Actions release build signed with the standard release keystore (`CN=Chika`)
- Added manual GitHub Actions Android release pipeline with optional GitHub Release & rich Telegram release announcements
- Passphrase-locked `spam` plugin (SHA-256 hash baked at build time from secret, never stored in plaintext)
- Default-disabled opt-in plugins (`automessages`, `sangmata`, `sudo_and_share`, `spam`, `todoist`, `web`, `demo`)
- Added `Needs Config` badges & required-field validation for AI Chat, Web Search, and Todoist
- Auto-hiding Optional Permissions rows on Home & Settings once granted
- Inline plugin configuration inside scrollable plugin modals + new `.kang` toggles (`-s` always send, ignore duplicates)
- Hidden Access tab by default (10s hold-to-enable with progress bar) + 5s hold-to-confirm for Settings JSON export & Session String unlock
- Embedded Python 3.12 (Chaquopy) for `.eval`, direct native TCP MTProto transport, Recents-swipe survival, and fixed VP9 video stickers

## [2.1.3] - 2026-12-24
- Locked `spam` plugin behind a build-time SHA-256 passphrase gate (UI + engine enforcement)

## [2.1.2] - 2026-12-24
- Disabled `automessages`, `sangmata`, `sudo_and_share`, `spam`, `todoist`, and `web` by default
- Added `Needs Config` badge and required API key validation for Web Search & Todoist
- Auto-hide granted Optional Permissions on Home Background Health and Settings

## [2.1.1] - 2026-12-24
- Display Client Display Name in `.alive` footer
- Added Configure icon button on configurable plugin cards
- Marked AI Chat as `Needs Config` when no AI provider is configured

## [2.1.0] - 2026-12-24
- Migrated Android package ID to `dev.kmohzaid.nekoub`
- Moved plugin settings into scrollable Plugins modal + added `.kang` toggles
- Defaulted parse mode to HTML, hid Access tab behind 10s hold, and gated Export Settings & Session String behind 5s hold
- Added Logs privacy warning and developer attribution (`Zaidu` / `@SaudagarAli`)
