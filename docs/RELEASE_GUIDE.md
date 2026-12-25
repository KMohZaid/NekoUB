# NekoUB Release Guide (GitHub Actions + Telegram)

NekoUB builds and signs official Android ARM64 releases exclusively via **manual GitHub Actions dispatch** (`.github/workflows/android-release.yml`) so builds never run unexpectedly on routine commits and never load your local machine.

---

## Versioning & Changelog Convention

1. **Source of truth**: `app.json` (`expo.version` and `expo.android.versionCode`) and `package.json` (`version`).
2. **Version code scheme**: `MMmmPP` — e.g. `2.2.0` → `20200`, `2.2.1` → `20201`, `2.3.0` → `20300`.
3. **Changelog**: Add a matching `## [X.Y.Z] - YYYY-MM-DD` section at the top of `CHANGELOG.md` before releasing. The workflow extracts that section automatically for GitHub Releases, `release-metadata/latest.json`, and the expandable Telegram "What's New" block, and automatically appends the shared **"Notice — Use at Your Own Risk"** disclaimer (`scripts/release-notice.mjs`) directly below the changelog in all three places.

---

## Required Repository Secrets

Configure these in **Settings → Secrets and variables → Actions** (or via `gh secret set`):

| Secret | Purpose |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64-encoded PKCS12 release keystore |
| `ANDROID_KEYSTORE_PASS` | Release keystore password |
| `ANDROID_KEY_ALIAS` | Signing key alias |
| `ANDROID_KEY_PASS` | Signing key password (defaults to keystore password if omitted) |
| `NEKOUB_LOCKED_PLUGIN_PASSPHRASE` | Passphrase hashed via SHA-256 at build time for locked plugins (`spam`) |
| `NEKOUB_RESTRICTED_CHATS_PASSPHRASE` | Passphrase hashed via SHA-256 at build time to unlock hardcoded restricted chats |
| `NEKOUB_ACCESS_SHARING_PASSPHRASE` | Passphrase hashed via SHA-256 at build time to unlock Sharing Account Access (Access tab & Sudo/Share) |
| `TELEGRAM_BOT_TOKEN` | Telegram Bot API token used to post releases |
| `TELEGRAM_CHAT_ID` | Target Telegram user/group/channel ID for release posts |

---

## Public APK Signing Verification

Official NekoUB APKs (`dev.kmohzaid.nekoub`) are signed with the standard `CN=Chika` release certificate:

- **Certificate SHA-256**: `D6:FC:9D:A5:1A:AB:74:3E:5C:C6:13:F0:DD:90:63:10:B0:E2:B4:BA:3C:05:B8:E8:65:8E:75:B1:C1:51:1A:7D`

Users can verify any downloaded APK with:

```bash
apksigner verify --print-certs NekoUB-v2.2.0-arm64-release.apk
```

---

## Triggering a Release (Human or AI Agent)

By default, both **`publish_github_release`** and **`publish_telegram`** are **`false`** (dry-run artifact build only).

### 1. Dry-run build (artifact only, uses `app.json` version)
```bash
gh workflow run android-release.yml --ref react-native
```

### 2. Full public release (GitHub Release + Telegram Bot announcement + APK)
```bash
gh workflow run android-release.yml --ref react-native \
  -f publish_github_release=true \
  -f publish_telegram=true
```

### 3. Override version / custom notes on the fly
```bash
gh workflow run android-release.yml --ref react-native \
  -f version_name=2.2.1 \
  -f version_code=20201 \
  -f publish_github_release=true \
  -f publish_telegram=true
```

### 4. Monitor the workflow run
```bash
gh run list --workflow=android-release.yml --limit 3
gh run watch <run-id>
```

---

## In-App Update Metadata (`release-metadata` Branch)

Whenever `publish_github_release=true`, the workflow automatically updates `latest.json` on the orphan **`release-metadata`** branch (never touching code branches).

- **Raw Manifest URL**: `https://raw.githubusercontent.com/KMohZaid/NekoUB/release-metadata/latest.json`
- **Schema**: `versionName`, `versionCode`, `tag`, `publishedAt`, `releaseUrl`, `certSha256`, `changelog`, and `apks` keyed by ABI (e.g. `arm64-v8a` with `fileName`, `url`, `sha256`, `sizeBytes`).
- The app checks this URL on startup at the user's configured interval (`1h`, `6h`, `12h` default, or `24h`), downloads the ABI-matched APK with a live progress bar, verifies SHA-256, launches the Android package installer via `FileProvider`, and automatically deletes the cached APK once the installed version catches up.
