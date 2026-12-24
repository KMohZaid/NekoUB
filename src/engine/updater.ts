/**
 * Portable in-app update checker and ABI-matched APK selector for NekoUB.
 *
 * STRICT INVARIANT: ZERO imports from `react`, `react-native`, or `expo-*`.
 */

import type { UpdateCheckIntervalHours } from './types';

export const UPDATE_METADATA_BRANCH = 'release-metadata';
export const UPDATE_MANIFEST_URL =
  'https://raw.githubusercontent.com/KMohZaid/NekoUB/release-metadata/latest.json';

export const UPDATE_CHECK_INTERVAL_OPTIONS: readonly UpdateCheckIntervalHours[] = [
  1,
  6,
  12,
  24,
] as const;

export interface UpdateApkAsset {
  fileName: string;
  url: string;
  sha256?: string;
  sizeBytes?: number;
}

export interface UpdateManifest {
  versionName: string;
  versionCode: number;
  tag: string;
  publishedAt: string;
  releaseUrl: string;
  changelog: string;
  certSha256?: string;
  apks: Record<string, UpdateApkAsset>;
}

export interface SelectedUpdateApk {
  abi: string;
  asset: UpdateApkAsset;
}

export function normalizeUpdateIntervalHours(raw: unknown): UpdateCheckIntervalHours {
  if (raw === 1 || raw === 6 || raw === 12 || raw === 24) {
    return raw;
  }
  return 12;
}

export function shouldCheckForUpdate(
  lastCheckAtMs: number,
  intervalHours: UpdateCheckIntervalHours,
  nowMs: number = Date.now(),
): boolean {
  if (!Number.isFinite(lastCheckAtMs) || lastCheckAtMs <= 0) {
    return true;
  }
  const normalizedHours = normalizeUpdateIntervalHours(intervalHours);
  const elapsedMs = nowMs - lastCheckAtMs;
  return elapsedMs >= normalizedHours * 3_600_000;
}

export function parseUpdateManifest(raw: unknown): UpdateManifest | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return null;
  }

  const record = obj as Record<string, unknown>;
  const versionName =
    typeof record.versionName === 'string' ? record.versionName.trim() : '';
  const versionCode =
    typeof record.versionCode === 'number' && Number.isInteger(record.versionCode)
      ? record.versionCode
      : Number.NaN;

  if (!versionName || !Number.isInteger(versionCode) || versionCode <= 0) {
    return null;
  }

  const rawApks = record.apks;
  if (!rawApks || typeof rawApks !== 'object' || Array.isArray(rawApks)) {
    return null;
  }

  const apks: Record<string, UpdateApkAsset> = {};
  for (const [abi, value] of Object.entries(rawApks as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    const url = typeof item.url === 'string' ? item.url.trim() : '';
    const fileName =
      typeof item.fileName === 'string' && item.fileName.trim()
        ? item.fileName.trim()
        : `NekoUB-v${versionName}-${abi}-release.apk`;
    if (!/^https:\/\/[^\s]+$/i.test(url)) continue;

    const asset: UpdateApkAsset = { fileName, url };
    if (typeof item.sha256 === 'string' && item.sha256.trim()) {
      asset.sha256 = item.sha256.trim().toLowerCase();
    }
    if (typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes > 0) {
      asset.sizeBytes = item.sizeBytes;
    }
    apks[abi] = asset;
  }

  if (Object.keys(apks).length === 0) {
    return null;
  }

  const tag =
    typeof record.tag === 'string' && record.tag.trim()
      ? record.tag.trim()
      : `v${versionName}`;
  const publishedAt =
    typeof record.publishedAt === 'string' ? record.publishedAt.trim() : '';
  const releaseUrl =
    typeof record.releaseUrl === 'string' ? record.releaseUrl.trim() : '';

  let changelog = '';
  if (typeof record.changelog === 'string') {
    changelog = record.changelog.trim();
  } else if (Array.isArray(record.changelog)) {
    changelog = record.changelog
      .filter((line): line is string => typeof line === 'string' && line.trim().length > 0)
      .join('\n');
  }

  const manifest: UpdateManifest = {
    versionName,
    versionCode,
    tag,
    publishedAt,
    releaseUrl,
    changelog,
    apks,
  };
  if (typeof record.certSha256 === 'string' && record.certSha256.trim()) {
    manifest.certSha256 = record.certSha256.trim();
  }
  return manifest;
}

export function selectApkForAbis(
  manifest: UpdateManifest,
  supportedAbis: readonly string[],
): SelectedUpdateApk | null {
  for (const abi of supportedAbis) {
    const exact = manifest.apks[abi];
    if (exact) {
      return { abi, asset: exact };
    }
  }
  if (manifest.apks.universal) {
    return { abi: 'universal', asset: manifest.apks.universal };
  }
  return null;
}

export function isUpdateAvailable(
  manifest: UpdateManifest | null,
  installedVersionCode: number,
): boolean {
  if (!manifest) return false;
  if (!Number.isInteger(installedVersionCode) || installedVersionCode <= 0) {
    return false;
  }
  return manifest.versionCode > installedVersionCode;
}

export function shouldCleanupDownloadedApk(
  installedVersionCode: number,
  downloadedVersionCode: number,
  downloadedPath: string,
): boolean {
  if (!downloadedPath || !downloadedPath.trim()) return false;
  if (!Number.isInteger(installedVersionCode) || installedVersionCode <= 0) return false;
  if (!Number.isInteger(downloadedVersionCode) || downloadedVersionCode <= 0) return false;
  return installedVersionCode >= downloadedVersionCode;
}

export async function fetchUpdateManifest(
  url: string = UPDATE_MANIFEST_URL,
  fetchImpl: typeof fetch = fetch,
): Promise<UpdateManifest> {
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'Cache-Control': 'no-cache',
    },
  });
  if (!response.ok) {
    throw new Error(`Update manifest fetch failed (HTTP ${response.status})`);
  }
  const text = await response.text();
  const parsed = parseUpdateManifest(text);
  if (!parsed) {
    throw new Error('Update manifest JSON is invalid or missing APK entries.');
  }
  return parsed;
}
