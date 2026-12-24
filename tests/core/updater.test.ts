import { describe, expect, it } from 'vitest';
import {
  isUpdateAvailable,
  normalizeUpdateIntervalHours,
  parseUpdateManifest,
  selectApkForAbis,
  shouldCheckForUpdate,
  shouldCleanupDownloadedApk,
  type UpdateManifest,
} from '../../src/engine/updater';

const SAMPLE_MANIFEST_JSON = JSON.stringify({
  schemaVersion: 1,
  versionName: '3.0.0',
  versionCode: 30000,
  tag: 'v3.0.0',
  publishedAt: '2026-12-24T23:30:00Z',
  releaseUrl: 'https://github.com/KMohZaid/NekoUB/releases/tag/v3.0.0',
  certSha256: 'd6fc9da51aab743e5cc613f0dd906310b0e2b4ba3c05b8e8658e75b1c1511a7d',
  changelog: '- Added in-app updater\n- Improved performance',
  apks: {
    'arm64-v8a': {
      fileName: 'NekoUB-v3.0.0-arm64-release.apk',
      url: 'https://github.com/KMohZaid/NekoUB/releases/download/v3.0.0/NekoUB-v3.0.0-arm64-release.apk',
      sha256: 'abcdef123456',
      sizeBytes: 45481824,
    },
    universal: {
      fileName: 'NekoUB-v3.0.0-universal-release.apk',
      url: 'https://github.com/KMohZaid/NekoUB/releases/download/v3.0.0/NekoUB-v3.0.0-universal-release.apk',
    },
  },
});

describe('in-app updater helpers', () => {
  it('normalizes update check intervals strictly to 1, 6, 12, or 24 hours (default 12)', () => {
    expect(normalizeUpdateIntervalHours(1)).toBe(1);
    expect(normalizeUpdateIntervalHours(6)).toBe(6);
    expect(normalizeUpdateIntervalHours(12)).toBe(12);
    expect(normalizeUpdateIntervalHours(24)).toBe(24);
    expect(normalizeUpdateIntervalHours(0)).toBe(12);
    expect(normalizeUpdateIntervalHours(168)).toBe(12);
    expect(normalizeUpdateIntervalHours('never')).toBe(12);
  });

  it('gates startup update checks by elapsed interval', () => {
    const now = 1_700_000_000_000;
    expect(shouldCheckForUpdate(0, 12, now)).toBe(true);
    expect(shouldCheckForUpdate(now - 11 * 3_600_000, 12, now)).toBe(false);
    expect(shouldCheckForUpdate(now - 12 * 3_600_000, 12, now)).toBe(true);
    expect(shouldCheckForUpdate(now - 59 * 60_000, 1, now)).toBe(false);
    expect(shouldCheckForUpdate(now - 60 * 60_000, 1, now)).toBe(true);
  });

  it('parses valid manifest JSON and rejects malformed payloads', () => {
    const parsed = parseUpdateManifest(SAMPLE_MANIFEST_JSON);
    expect(parsed).not.toBeNull();
    expect(parsed?.versionName).toBe('3.0.0');
    expect(parsed?.versionCode).toBe(30000);
    expect(parsed?.apks['arm64-v8a']?.fileName).toBe('NekoUB-v3.0.0-arm64-release.apk');

    expect(parseUpdateManifest('')).toBeNull();
    expect(parseUpdateManifest('{bad json')).toBeNull();
    expect(parseUpdateManifest({ versionName: '3.0.0', versionCode: 0, apks: {} })).toBeNull();
    expect(
      parseUpdateManifest({
        versionName: '3.0.0',
        versionCode: 30000,
        apks: { 'arm64-v8a': { url: 'http://insecure.example/app.apk' } },
      }),
    ).toBeNull();
  });

  it('selects the best matching ABI or universal fallback', () => {
    const manifest = parseUpdateManifest(SAMPLE_MANIFEST_JSON) as UpdateManifest;

    const arm64 = selectApkForAbis(manifest, ['arm64-v8a', 'armeabi-v7a']);
    expect(arm64?.abi).toBe('arm64-v8a');
    expect(arm64?.asset.fileName).toBe('NekoUB-v3.0.0-arm64-release.apk');

    const fallback = selectApkForAbis(manifest, ['x86_64']);
    expect(fallback?.abi).toBe('universal');
  });

  it('detects newer versions and triggers cleanup once installed version catches up', () => {
    const manifest = parseUpdateManifest(SAMPLE_MANIFEST_JSON);
    expect(isUpdateAvailable(manifest, 20201)).toBe(true);
    expect(isUpdateAvailable(manifest, 30000)).toBe(false);
    expect(isUpdateAvailable(manifest, 30001)).toBe(false);

    expect(shouldCleanupDownloadedApk(20201, 30000, '/cache/updates/v3.apk')).toBe(false);
    expect(shouldCleanupDownloadedApk(30000, 30000, '/cache/updates/v3.apk')).toBe(true);
    expect(shouldCleanupDownloadedApk(30001, 30000, '/cache/updates/v3.apk')).toBe(true);
    expect(shouldCleanupDownloadedApk(30000, 30000, '')).toBe(false);
  });
});
