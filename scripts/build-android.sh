#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE_NAME="${NEKOUB_BUILDER_IMAGE:-nekoub-android-builder:arm64}"
GRADLE_CACHE_VOL="${NEKOUB_GRADLE_CACHE_VOL:-nekoub-gradle-cache}"
BUILD_VARIANT="${1:-release}" # release | debug
SKIP_PREBUILD="${SKIP_PREBUILD:-0}"
PREBUILD_CLEAN="${PREBUILD_CLEAN:-0}"

if ! docker image inspect "${IMAGE_NAME}" >/dev/null 2>&1; then
  echo "[build-android] Building ${IMAGE_NAME}..."
  docker build -t "${IMAGE_NAME}" -f "${ROOT_DIR}/Dockerfile.android-builder" "${ROOT_DIR}"
fi

# Ensure gradle cache volume exists and is writable by current host UID/GID
docker volume create "${GRADLE_CACHE_VOL}" >/dev/null
docker run --rm -v "${GRADLE_CACHE_VOL}:/gradle-cache" "${IMAGE_NAME}" \
  chown -R "$(id -u):$(id -g)" /gradle-cache

KEYSTORE_ENV_ARGS=()
if [ "${BUILD_VARIANT}" = "release" ]; then
  KEYSTORE_REL="${NEKOUB_KEYSTORE_REL:-android/app/nekoub-release.keystore}"
  KEYSTORE_ABS="${ROOT_DIR}/${KEYSTORE_REL}"
  KEYSTORE_ALIAS="${NEKOUB_KEY_ALIAS:-nekoub}"
  KEYSTORE_PASS="${NEKOUB_KEYSTORE_PASS:-nekoub-release-key}"

  if [ -f "${KEYSTORE_ABS}" ]; then
    echo "[build-android] Using existing release keystore: ${KEYSTORE_REL}"
  else
    mkdir -p "$(dirname "${KEYSTORE_ABS}")"
    echo "[build-android] Generating release keystore at ${KEYSTORE_REL}..."
    docker run --rm -u "$(id -u):$(id -g)" -v "${ROOT_DIR}:/workspace" "${IMAGE_NAME}" \
      keytool -genkeypair -v -storetype PKCS12 \
        -keystore "/workspace/${KEYSTORE_REL}" \
        -alias "${KEYSTORE_ALIAS}" \
        -keyalg RSA -keysize 2048 -validity 10000 \
        -dname "CN=NekoUB, OU=Mobile, O=NekoUB, L=Internet, S=Net, C=US" \
        -storepass "${KEYSTORE_PASS}" \
        -keypass "${KEYSTORE_PASS}"
  fi

  KEYSTORE_ENV_ARGS+=(
    -e "NEKOUB_KEYSTORE_PATH=/workspace/${KEYSTORE_REL}"
    -e "NEKOUB_KEYSTORE_PASS=${KEYSTORE_PASS}"
    -e "NEKOUB_KEY_ALIAS=${KEYSTORE_ALIAS}"
    -e "NEKOUB_KEY_PASS=${KEYSTORE_PASS}"
  )
fi

GRADLE_TASK="assembleRelease"
APK_REL="android/app/build/outputs/apk/release/app-release.apk"
if [ "${BUILD_VARIANT}" = "debug" ]; then
  GRADLE_TASK="assembleDebug"
  APK_REL="android/app/build/outputs/apk/debug/app-debug.apk"
fi

echo "[build-android] Running Expo prebuild + Gradle ${GRADLE_TASK} inside ${IMAGE_NAME}..."
docker run --rm \
  -u "$(id -u):$(id -g)" \
  -e HOME=/tmp/build-home \
  -e GRADLE_USER_HOME=/gradle-cache \
  -e HERMESC_COMMAND=/usr/local/bin/hermesc-wrapper \
  -e CI=1 \
  "${KEYSTORE_ENV_ARGS[@]}" \
  -v "${ROOT_DIR}:/workspace" \
  -v "${GRADLE_CACHE_VOL}:/gradle-cache" \
  "${IMAGE_NAME}" bash -c "
    set -euo pipefail
    mkdir -p /tmp/build-home
    if [ ! -d node_modules ]; then
      npm ci
    fi
    if [ \"${SKIP_PREBUILD}\" != \"1\" ]; then
      if [ \"${PREBUILD_CLEAN}\" = \"1\" ]; then
        npx expo prebuild --platform android --clean --no-install
      else
        npx expo prebuild --platform android --no-install
      fi
    fi
    printf 'sdk.dir=/opt/android-sdk\ncmake.dir=/usr\n' > android/local.properties
    cd android
    ./gradlew ${GRADLE_TASK} --no-daemon \
      -Pandroid.aapt2FromMavenOverride=/opt/android-sdk-arm64/build-tools/aapt2 \
      -PreactNativeArchitectures=arm64-v8a \
      -Pandroid.ndkVersion=27.3.13750724
  "

APK_ABS="${ROOT_DIR}/${APK_REL}"
if [ -f "${APK_ABS}" ]; then
  echo "[build-android] SUCCESS: ${APK_ABS} ($(du -h "${APK_ABS}" | awk '{print $1}'))"
else
  echo "[build-android] ERROR: Expected APK not found at ${APK_ABS}" >&2
  exit 1
fi
