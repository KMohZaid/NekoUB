# NekoUB Android Remote Build Delegation Plan

> Status: **Planned (not yet implemented)**
> Goal: Offload Android ARM64 APK builds (Expo prebuild, Gradle, NDK, FFmpegKit, Chaquopy Python 3.12, and Hermes bundling) from the primary development machine so local CPU and RAM remain responsive during development.

---

## Why Offload Builds

Full release builds compile Kotlin/Java, bundle Hermes bytecode, package Chaquopy Python 3.12 assets, and link native libraries. Running Gradle locally on a constrained or shared machine can saturate CPU cores for several minutes. Delegating builds to an external runner or CI environment keeps the development host responsive while producing reproducible, identically signed APKs.

---

## Architecture Options

### Option 1 — GitHub Actions CI (Recommended Default)

Run Android release builds on standard `ubuntu-latest` (x86_64) runners via a workflow triggered by tags (`v*`) or manual `workflow_dispatch`.

- **Advantages**:
  - Zero CPU/RAM load on the development machine.
  - Native x86_64 Android SDK, NDK, `aapt2`, and `hermesc` (no ARM64 host shims required).
  - Built-in Gradle and npm dependency caching (`actions/cache`) cuts repeat builds to ~2–3 minutes.
  - Produces downloadable `.apk` workflow artifacts and optional GitHub Releases.
- **Required Repository Secrets** (never committed to git):
  - `ANDROID_KEYSTORE_BASE64` — base64-encoded PKCS12 release keystore.
  - `ANDROID_KEYSTORE_PASS` — keystore password.
  - `ANDROID_KEY_ALIAS` — signing key alias.
  - `ANDROID_KEY_PASS` — key password (defaults to keystore password if omitted).
- **Workflow Outline** (`.github/workflows/android-release.yml`):
  1. Checkout repository & setup Node.js 20, Java 17, and Python 3.12 (matching Chaquopy's `3.12` target).
  2. Cache `~/.gradle/caches`, `~/.gradle/wrapper`, and `node_modules`.
  3. Run `npm ci`, `npm run typecheck`, and `npm test` as a pre-build gate.
  4. Decode `ANDROID_KEYSTORE_BASE64` to a temporary file inside `$RUNNER_TEMP`.
  5. Run `npx expo prebuild --platform android --no-install` and `./gradlew assembleRelease`.
  6. Run `apksigner verify` and `zipalign -c -v 4` on the output APK.
  7. Upload the signed APK as a GitHub Actions artifact (and attach to a Release when triggered by a version tag).

### Option 2 — Dedicated Remote Linux Build Host (SSH + Docker)

For fast inner-loop testing without pushing commits to GitHub, delegate builds to a separate Linux machine over SSH using the existing Docker builder image.

- **Configuration via local environment variables** (never committed):
  - `REMOTE_BUILD_HOST` — SSH host alias or address (configured in local `~/.ssh/config`).
  - `REMOTE_BUILD_DIR` — remote workspace path (e.g., `/tmp/nekoub-build` or `~/builds/nekoub`).
  - `REMOTE_KEYSTORE_PATH` — path to the release keystore on the build host (or piped ephemerally for the build and shredded afterward).
- **Script Outline** (`scripts/build-android-remote.sh`):
  1. Sync tracked source files via `rsync -az --delete` (excluding `.git`, `node_modules`, `android/build`, `dist`, `.env*`, and `*.keystore`).
  2. Invoke `scripts/build-android.sh release` on the remote host over SSH, reusing its persistent Docker Gradle cache volume.
  3. Pull the signed APK back to local `dist/` via `scp` and verify SHA-256 locally.

### Option 3 — Local CPU-Capped Fallback

Keep local builds usable as a fallback without starving the host:

- Add optional `DOCKER_CPUS` (e.g., `2`) and `DOCKER_MEMORY` (e.g., `4g`) flags to `scripts/build-android.sh`.
- Run Docker with `--cpus="${DOCKER_CPUS}"` and lower `org.gradle.workers.max` to `2`.
- Wrap Gradle invocation with `nice -n 15 ionice -c 3` inside the container.

---

## Security & Hygiene Rules

- Never commit keystores (`*.keystore`, `*.jks`), passwords, `.env` files, SSH hostnames, IP addresses, or personal identifiers into the repository or plan/config files.
- Always reuse the same release signing certificate across CI and remote hosts so Android APKs upgrade in-place without losing user sessions.
- Verify every remote-built APK with `apksigner verify --print-certs` and compare the certificate SHA-256 fingerprint before distribution.

---

## Rollout Checklist (When Ready)

1. [ ] Add `.github/workflows/android-release.yml` with `workflow_dispatch` and tag triggers (`v*`).
2. [ ] Configure encrypted signing secrets in repository settings.
3. [ ] Run a test `workflow_dispatch` build and verify the APK certificate fingerprint matches the existing release keystore.
4. [ ] Optionally add `scripts/build-android-remote.sh` for unpushed SSH inner-loop builds.
5. [ ] Add optional `DOCKER_CPUS` / `nice` throttling flags to `scripts/build-android.sh` for safe local fallback builds.
