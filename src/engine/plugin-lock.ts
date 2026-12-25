import { sha256Hex } from '../utils/phash';
import type { NekoConfig } from './types';

export function hashPluginPassphrase(passphrase: string): string {
  const bytes = new TextEncoder().encode(passphrase.trim());
  return sha256Hex(bytes).toLowerCase();
}

export function verifyPluginPassphrase(
  candidate: string,
  expectedHash: string | null | undefined,
): boolean {
  const expected = (expectedHash ?? '').trim().toLowerCase();
  if (!expected || expected.length !== 64) return false;
  const actual = hashPluginPassphrase(candidate);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) {
    diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export function isPluginUnlocked(
  pluginId: string,
  config: Pick<NekoConfig, 'unlockedPlugins'>,
): boolean {
  return Boolean(config.unlockedPlugins?.[pluginId]);
}

/** Verify the Sharing Account Access passphrase against the build-time SHA-256 digest. */
export function verifyAccessSharingPassphrase(
  candidate: string,
  expectedHash: string | null | undefined,
): boolean {
  return verifyPluginPassphrase(candidate, expectedHash);
}
