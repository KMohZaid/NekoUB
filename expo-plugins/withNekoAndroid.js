const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
  withMainApplication,
  withProjectBuildGradle,
} = require('@expo/config-plugins');

const NDK_VERSION = '27.3.13750724';
const FFMPEG_KIT_DEP = 'dev.ffmpegkit-maintained:ffmpeg-kit-full:8.1.9';
const EXIF_DEP = 'androidx.exifinterface:exifinterface:1.3.7';
const CHAQUOPY_VERSION = '17.2.0';
const CHAQUOPY_PYTHON_VERSION = '3.12';

const REQUIRED_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
  'android.permission.WAKE_LOCK',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.MANAGE_EXTERNAL_STORAGE',
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_MEDIA_AUDIO',
  'android.permission.REQUEST_INSTALL_PACKAGES',
];

function setGradleProperty(props, key, value) {
  const existing = props.find((p) => p.type === 'property' && p.key === key);
  if (existing) {
    existing.value = value;
  } else {
    props.push({ type: 'property', key, value });
  }
}

function withNekoNativeFiles(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const { projectRoot, platformProjectRoot } = modConfig.modRequest;
      const srcKotlinDir = path.join(
        projectRoot,
        'native-android',
        'kotlin',
        'dev',
        'kmohzaid',
        'nekoub',
        'nativebridge',
      );
      const dstKotlinDir = path.join(
        platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        'dev',
        'kmohzaid',
        'nekoub',
        'nativebridge',
      );

      if (fs.existsSync(srcKotlinDir)) {
        fs.mkdirSync(dstKotlinDir, { recursive: true });
        for (const entry of fs.readdirSync(srcKotlinDir)) {
          if (entry.endsWith('.kt')) {
            fs.copyFileSync(path.join(srcKotlinDir, entry), path.join(dstKotlinDir, entry));
          }
        }
      }

      // Copy Chaquopy embedded Python sources (nekoub_eval.py)
      const srcPythonDir = path.join(projectRoot, 'native-android', 'python');
      const dstPythonDir = path.join(platformProjectRoot, 'app', 'src', 'main', 'python');
      if (fs.existsSync(srcPythonDir)) {
        fs.mkdirSync(dstPythonDir, { recursive: true });
        for (const entry of fs.readdirSync(srcPythonDir)) {
          if (entry.endsWith('.py')) {
            fs.copyFileSync(path.join(srcPythonDir, entry), path.join(dstPythonDir, entry));
          }
        }
      }

      // Copy custom monochrome notification icon if generated under assets/
      const notifIconSrc = path.join(projectRoot, 'assets', 'notification-icon.png');
      if (fs.existsSync(notifIconSrc)) {
        const drawableDir = path.join(platformProjectRoot, 'app', 'src', 'main', 'res', 'drawable');
        fs.mkdirSync(drawableDir, { recursive: true });
        fs.copyFileSync(notifIconSrc, path.join(drawableDir, 'ic_stat_nekoub.png'));
      }

      // Write FileProvider paths XML for in-app APK updater
      const xmlDir = path.join(platformProjectRoot, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(xmlDir, { recursive: true });
      fs.writeFileSync(
        path.join(xmlDir, 'neko_update_paths.xml'),
        '<?xml version="1.0" encoding="utf-8"?>\n' +
          '<paths xmlns:android="http://schemas.android.com/apk/res/android">\n' +
          '    <cache-path name="nekoub_updates" path="updates/" />\n' +
          '</paths>\n',
        'utf8',
      );

      return modConfig;
    },
  ]);
}

function withNekoMainApplication(config) {
  return withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    const importLine = 'import dev.kmohzaid.nekoub.nativebridge.NekoNativePackage';

    if (!contents.includes(importLine)) {
      if (contents.includes('import expo.modules.ReactNativeHostWrapper')) {
        contents = contents.replace(
          'import expo.modules.ReactNativeHostWrapper',
          `import expo.modules.ReactNativeHostWrapper\n${importLine}`,
        );
      } else {
        contents = contents.replace(/(package [^\n]+\n)/, `$1\n${importLine}\n`);
      }
    }

    if (!contents.includes('add(NekoNativePackage())')) {
      contents = contents.replace(
        /PackageList\(this\)\.packages\.apply\s*\{/,
        'PackageList(this).packages.apply {\n              add(NekoNativePackage())',
      );
    }

    modConfig.modResults.contents = contents;
    return modConfig;
  });
}

function withNekoGradleProperties(config) {
  return withGradleProperties(config, (modConfig) => {
    const props = modConfig.modResults;
    setGradleProperty(props, 'org.gradle.jvmargs', '-Xmx2560m -XX:MaxMetaspaceSize=512m');
    setGradleProperty(props, 'org.gradle.workers.max', '3');
    setGradleProperty(props, 'reactNativeArchitectures', 'arm64-v8a');
    setGradleProperty(props, 'android.ndkVersion', NDK_VERSION);
    setGradleProperty(props, 'expo.useLegacyPackaging', 'true');
    setGradleProperty(props, 'android.enableBundleCompression', 'true');

    const existingPickFirsts = props.find(
      (p) => p.type === 'property' && p.key === 'android.packagingOptions.pickFirsts',
    );
    if (existingPickFirsts) {
      const items = existingPickFirsts.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!items.includes('**/libc++_shared.so')) {
        items.push('**/libc++_shared.so');
      }
      existingPickFirsts.value = items.join(',');
    } else {
      props.push({
        type: 'property',
        key: 'android.packagingOptions.pickFirsts',
        value: '**/libc++_shared.so',
      });
    }

    return modConfig;
  });
}

function withNekoProjectBuildGradle(config) {
  return withProjectBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes('com.chaquo.python:gradle')) {
      contents = contents.replace(
        "classpath('com.android.tools.build:gradle')",
        `classpath('com.android.tools.build:gradle')\n    classpath('com.chaquo.python:gradle:${CHAQUOPY_VERSION}')`,
      );
    }
    if (!contents.includes("findProperty('android.ndkVersion')")) {
      const ndkExtBlock = `ext {\n  ndkVersion = findProperty('android.ndkVersion') ?: '${NDK_VERSION}'\n}\n\n`;
      if (contents.includes('apply plugin: "expo-root-project"')) {
        contents = contents.replace(
          'apply plugin: "expo-root-project"',
          `${ndkExtBlock}apply plugin: "expo-root-project"`,
        );
      } else {
        contents = `${ndkExtBlock}${contents}`;
      }
    }
    if (!contents.includes('subproject.plugins.withId("com.android.library")')) {
      const subprojectsBlock = `\nsubprojects { subproject ->\n  subproject.plugins.withId("com.android.library") {\n    subproject.android {\n      buildToolsVersion rootProject.ext.buildToolsVersion\n      ndkVersion rootProject.ext.ndkVersion\n    }\n  }\n}\n`;
      contents = `${contents.trimEnd()}\n${subprojectsBlock}`;
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });
}

function withNekoAppBuildGradle(config) {
  return withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;

    // 0. Apply Chaquopy embedded Python 3.12 plugin for `.eval`
    if (!contents.includes('apply plugin: "com.chaquo.python"')) {
      contents = contents.replace(
        'apply plugin: "com.facebook.react"',
        'apply plugin: "com.facebook.react"\napply plugin: "com.chaquo.python"',
      );
    }

    // 1. Support HERMESC_COMMAND env override (needed on aarch64 Linux hosts)
    if (!contents.includes('HERMESC_COMMAND')) {
      contents = contents.replace(
        /^(\s*hermesCommand\s*=\s*)(.+)$/m,
        '$1(System.getenv("HERMESC_COMMAND") ?: ($2))',
      );
    }

    // 2. Pin NDK version to match our ARM64 builder image (r27d = 27.3.13750724)
    if (!contents.includes(NDK_VERSION)) {
      contents = contents.replace(
        /ndkVersion\s+rootProject\.ext\.ndkVersion/,
        `ndkVersion = findProperty('android.ndkVersion') ?: "${NDK_VERSION}"`,
      );
    }

    // 3. Ensure libc++_shared.so pickFirst inside packagingOptions.jniLibs
    if (!contents.includes("pickFirsts += ['**/libc++_shared.so']")) {
      contents = contents.replace(
        /(useLegacyPackaging\s+enableLegacyPackaging\.toBoolean\(\))/,
        "$1\n            pickFirsts += ['**/libc++_shared.so']",
      );
    }

    // 4. Add env-driven release signingConfig (falls back to debug keystore when env unset)
    if (!contents.includes('NEKOUB_KEYSTORE_PATH')) {
      const releaseSigningBlock = `        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
        release {
            def ksPath = System.getenv("NEKOUB_KEYSTORE_PATH")
            if (ksPath) {
                storeFile file(ksPath)
                storePassword System.getenv("NEKOUB_KEYSTORE_PASS") ?: ""
                keyAlias System.getenv("NEKOUB_KEY_ALIAS") ?: "nekoub"
                keyPassword System.getenv("NEKOUB_KEY_PASS") ?: (System.getenv("NEKOUB_KEYSTORE_PASS") ?: "")
            }
        }`;
      contents = contents.replace(
        /        debug \{\s*storeFile file\('debug\.keystore'\)\s*storePassword 'android'\s*keyAlias 'androiddebugkey'\s*keyPassword 'android'\s*\}/,
        releaseSigningBlock,
      );

      const releaseBuildTypeRegex =
        /(buildTypes\s*\{[\s\S]*?\brelease\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/;
      if (!releaseBuildTypeRegex.test(contents)) {
        throw new Error(
          '[withNekoAndroid] Could not find buildTypes.release signingConfig in android/app/build.gradle',
        );
      }
      contents = contents.replace(
        releaseBuildTypeRegex,
        '$1signingConfig (System.getenv("NEKOUB_KEYSTORE_PATH") ? signingConfigs.release : signingConfigs.debug)',
      );
    }

    // 5. Add dev.ffmpegkit-maintained & androidx.exifinterface dependencies
    if (!contents.includes(FFMPEG_KIT_DEP)) {
      contents = contents.replace(
        'implementation("com.facebook.react:react-android")',
        `implementation("com.facebook.react:react-android")\n    implementation("${FFMPEG_KIT_DEP}")\n    implementation("${EXIF_DEP}")`,
      );
    }

    // 6. Configure Chaquopy ABI filter (arm64-v8a) & Python 3.12 build interpreter
    if (!contents.includes('abiFilters "arm64-v8a"')) {
      contents = contents.replace(
        /(defaultConfig\s*\{[\s\S]*?versionName\s+"[^"]+")/,
        '$1\n        ndk {\n            abiFilters "arm64-v8a"\n        }',
      );
    }
    if (!contents.includes('chaquopy {')) {
      const chaquopyBlock = `\nchaquopy {\n    defaultConfig {\n        version = "${CHAQUOPY_PYTHON_VERSION}"\n        buildPython(System.getenv("CHAQUOPY_BUILD_PYTHON") ?: "/usr/bin/python3")\n    }\n}\n`;
      contents = `${contents.trimEnd()}\n${chaquopyBlock}`;
    }

    modConfig.modResults.contents = contents;
    return modConfig;
  });
}

function withNekoManifest(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    // Ensure required permissions
    manifest['uses-permission'] = manifest['uses-permission'] || [];
    const existingPerms = new Set(
      manifest['uses-permission'].map((p) => p.$ && p.$['android:name']).filter(Boolean),
    );
    for (const perm of REQUIRED_PERMISSIONS) {
      if (!existingPerms.has(perm)) {
        manifest['uses-permission'].push({ $: { 'android:name': perm } });
      }
    }

    const app = manifest.application && manifest.application[0];
    if (!app) return modConfig;

    // Register NekoForegroundService (specialUse + required Android 14/15/16 subtype property)
    app.service = app.service || [];
    const serviceName = '.nativebridge.NekoForegroundService';
    app.service = app.service.filter((s) => !(s.$ && s.$['android:name'] === serviceName));
    app.service.push({
      $: {
        'android:name': serviceName,
        'android:enabled': 'true',
        'android:exported': 'false',
        'android:stopWithTask': 'false',
        'android:foregroundServiceType': 'specialUse',
      },
      property: [
        {
          $: {
            'android:name': 'android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE',
            'android:value': 'Persistent Telegram MTProto userbot background service',
          },
        },
      ],
    });

    // Register NekoBootReceiver for optional boot auto-start
    app.receiver = app.receiver || [];
    const receiverName = '.nativebridge.NekoBootReceiver';
    app.receiver = app.receiver.filter((r) => !(r.$ && r.$['android:name'] === receiverName));
    app.receiver.push({
      $: {
        'android:name': receiverName,
        'android:enabled': 'true',
        'android:exported': 'true',
        'android:directBootAware': 'false',
      },
      'intent-filter': [
        {
          action: [
            { $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } },
            { $: { 'android:name': 'android.intent.action.MY_PACKAGE_REPLACED' } },
          ],
        },
      ],
    });

    // Register NekoNotificationDismissReceiver to immediately re-pin FGS notification on Android 14+
    const dismissReceiverName = '.nativebridge.NekoNotificationDismissReceiver';
    app.receiver = app.receiver.filter((r) => !(r.$ && r.$['android:name'] === dismissReceiverName));
    app.receiver.push({
      $: {
        'android:name': dismissReceiverName,
        'android:enabled': 'true',
        'android:exported': 'false',
      },
    });

    // Register FileProvider for in-app APK updates
    app.provider = app.provider || [];
    const updateAuthority = '${applicationId}.nekoub.updateprovider';
    app.provider = app.provider.filter(
      (p) => !(p.$ && p.$['android:authorities'] === updateAuthority),
    );
    app.provider.push({
      $: {
        'android:name': 'androidx.core.content.FileProvider',
        'android:authorities': updateAuthority,
        'android:exported': 'false',
        'android:grantUriPermissions': 'true',
      },
      'meta-data': [
        {
          $: {
            'android:name': 'android.support.FILE_PROVIDER_PATHS',
            'android:resource': '@xml/neko_update_paths',
          },
        },
      ],
    });

    return modConfig;
  });
}

function withNekoAndroid(config) {
  config = withNekoNativeFiles(config);
  config = withNekoMainApplication(config);
  config = withNekoGradleProperties(config);
  config = withNekoProjectBuildGradle(config);
  config = withNekoAppBuildGradle(config);
  config = withNekoManifest(config);
  return config;
}

module.exports = withNekoAndroid;
