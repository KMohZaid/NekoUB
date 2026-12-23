# NekoUB v2 — React Native Android Telegram Userbot

> **A cute and powerful Telegram Userbot running natively on Android — 100% TypeScript, zero Python runtime, zero `.env` files.**

NekoUB v2 migrates NekoUB into a standalone **Expo SDK 54 / React Native 0.81** Android app featuring the **"Twilight Neko"** OLED dark UI, a pure TypeScript **`@mtcute/core`** MTProto 2.0 client engine, persistent Android Foreground Service execution, native Android Bitmap + FFmpeg media processing, and all **24 public plugins**.

---

## Highlights

- **Zero `.env` Configuration**: Everything — API credentials, Telegram login, AI providers, sticker pack templates, TTS voices, Groq Whisper keys, Todoist token, spam limits, and per-plugin enable/disable switches — is configured live inside the mobile UI and persisted securely in local SQLite (`nekoub.db`) + Android Keystore (`expo-secure-store`).
- **One-Tap Auth Wizard with 2FA Password Hint**:
  - Selectable API presets (**Telegram Desktop `2040` default**, **Telegram Web `2496`**, or **Custom API ID & Hash** from `my.telegram.org`).
  - Phone → OTP (with resend timer & delivery type) → **2FA Cloud Password with prominent `account.getPassword().hint` display** and automatic `SRP_ID_INVALID` refresh retry, plus Session String import/export.
- **Persistent Android Foreground Service**:
  - Runs the shared Hermes JS engine continuously inside `NekoForegroundService` (`foregroundServiceType="specialUse"`, `START_STICKY`, `stopWithTask="false"`) with live status notification, **Reconnect** & **Stop** notification quick actions, command-scoped `PARTIAL_WAKE_LOCK`, optional **Aggressive Keep-Alive** mode, 1-tap Battery Optimization exemption, and `NetInfo` WiFi↔5G bounce reconnection.
- **Native Android Media & Sticker Pipeline (`NekoMediaModule`)**:
  - Static stickers (`512px` WebP, quality ladder `90 → 40`, `≤ 512 KB`) & 64-bit perceptual hashing (`phash64`) via Android `BitmapFactory` + `ExifInterface` + `WEBP_LOSSY`.
  - Video/GIF stickers (`512×512` VP9 WebM, `30 fps`, `≤ 3s`, `yuva420p`), Opus voice notes (`48k` / `48 kHz` mono), multi-voice TTS stitching, and 63-byte 5-bit Telegram waveforms via `dev.ffmpegkit-maintained:ffmpeg-kit-full:8.1.9` (16 KB ELF page-aligned).
- **Portable Engine Architecture**:
  - `src/engine/` and `src/plugins/` contain **zero React Native or Expo UI imports**, enabling full unit testing in Vitest/Node and clean reuse in future CLI, Web, or Desktop hosts.

---

## All 24 Public Plugins

| Category | Plugins | Key Commands |
|---|---|---|
| **Core** (5) | `alive`, `ping`, `reload`, `help`, `sudo_and_share` | `.alive`, `.ping`, `.reload`, `.help`, `.plugins`, `.addsudo`, `.rmsudo`, `.sudolist`, `.addshare`, `.rmshare`, `.sharelist`, `.grant`, `.revoke`, `.resetgrant`, `.grantlist`, `.ignorechat`, `.dontignorechat`, `.ignorechatlist` |
| **Utility** (11) | `eval`, `exec`, `kill`, `id`, `info`, `json`, `name`, `sangmata`, `save`, `spam`, `demo` | `.eval` (Hermes async JS sandbox), `.exec` (`/system/bin/sh`), `.kill` (`.kill service`), `.id`, `.info`, `.json`, `.name [-p]`, `.sg`, `.save`, `.spam`, `.hello` *(demo disabled by default)* |
| **Media & Stickers** (3) | `sticker`, `tts`, `voice_note` | `.kang`, `.packs` (`.packs search`), `.sticker`, `.stickerdebug`, `.start_sticker_monitor`, `.stop_sticker_monitor`, `.say`/`.tts` (28 Kokoro 82M voices + Edge TTS + multi-voice), `.vn`/`.voice` |
| **AI & Tools** (3) | `ai`, `web`, `translate` | `.ai`/`.ask` (`-c`, `-s`, `search`, `model`, `sys`, `reset`, ordered OpenAI failover + HTTP 202 polling + SSE streaming), `.web`, `.next`, `.prev`, `.open`, `.read`, `.tr` (Google Translate + Groq Whisper voice transcription) |
| **Productivity & Automations** (2) | `automessages`, `todoist` | `.am` (`on`, `reply`, `tag`, `every`, `at`, `in`, `list`, `del`, `on/off`, `clear`), `.todo` (Todoist API v1) |

---

## Architecture

```text
src/
├── engine/              # Portable TS MTProto client adapter, auth controller, option parser, access policy, plugin manager, runtime
├── platform/rn/         # Hermes polyfills, RnCryptoProvider (@noble + pako), RnWebSocketTransport, RnSqliteStorage, RnPlatform
├── storage/             # Unified SQLite (nekoub.db WAL) + Android Keystore SecureStore
├── plugins/             # All 24 public plugins (core/, utility/, productivity/, ai-web/, media-stickers/)
├── native/              # TS bridges for NekoMediaModule, NekoShellModule, NekoForegroundModule
├── utils/               # HTML/UTF-16 splitter, text, websearch, 2D-DCT phash64, 63-byte waveform, Kokoro/Edge TTS
└── ui/                  # Twilight Neko UI (AuthWizard, Dashboard, Plugins, Settings, AccessControl, Logs)
native-android/          # Kotlin Android Foreground Service, FFmpeg/Bitmap MediaModule, ProcessBuilder ShellModule
expo-plugins/            # withNekoAndroid.js Expo Config Plugin
scripts/                 # build-android.sh (unprivileged ARM64 Docker APK builder)
tests/                   # Vitest suites (tests/core, tests/media, tests/plugins)
```

---

## Development & Testing

```bash
npm install
npm run typecheck      # Strict TypeScript check across the entire project
npm test               # Runs all Vitest suites (core, media, plugins)
```

## Building the Android Release APK (ARM64 Linux / Docker)

The repository includes `Dockerfile.android-builder` and `scripts/build-android.sh` to build a signed standalone `arm64-v8a` release APK cleanly inside an unprivileged `linux/arm64` Docker container:

```bash
# Build the reusable Android SDK/NDK/Gradle builder image once
docker build -t nekoub-android-builder:arm64 -f Dockerfile.android-builder .

# Prebuild Android project and assemble signed release APK
./scripts/build-android.sh release
# Output: android/app/build/outputs/apk/release/app-release.apk
```

---

## Credits

MIT License. Inspired by Ultroid, Catuserbot, UniBorg, Userge, UsergeX, and UltroidX. Built on [`@mtcute/core`](https://mtcute.dev).
