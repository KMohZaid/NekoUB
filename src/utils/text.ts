import type { NekoClient } from '../engine/types';

const PREMIUM_CACHE_TTL_MS = 60 * 60 * 1000;
let premiumCache: { value: boolean; fetchedAt: number } | null = null;

/** Cached check for whether the current Telegram user account has Premium (1h TTL). */
export async function isUserPremium(client: NekoClient): Promise<boolean> {
  const now = Date.now();
  if (premiumCache && now - premiumCache.fetchedAt < PREMIUM_CACHE_TTL_MS) {
    return premiumCache.value;
  }
  try {
    const me = await client.getMe();
    const isPremium = Boolean(me.isPremium);
    premiumCache = { value: isPremium, fetchedAt: now };
    return isPremium;
  } catch {
    return premiumCache?.value ?? false;
  }
}

export function resetPremiumCache(): void {
  premiumCache = null;
}

/**
 * Split plain text by UTF-16 code units, preferring line boundaries and then
 * whitespace boundaries, never cutting surrogate pairs in half.
 */
export function splitTextIntoChunks(text: string, limit = 4096): string[] {
  if (text.length <= limit) return [text];

  const chunks: string[] = [];
  let current = '';

  const pushPiece = (piece: string): void => {
    const candidate = current ? `${current}\n${piece}` : piece;
    if (candidate.length > limit) {
      if (current) chunks.push(current);
      current = piece;
    } else {
      current = candidate;
    }
  };

  for (const line of text.split(/\r?\n/)) {
    if (line.length <= limit) {
      pushPiece(line);
      continue;
    }

    let remaining = line;
    while (remaining.length > limit) {
      let splitAt = remaining.lastIndexOf(' ', limit);
      if (splitAt <= 0) {
        splitAt = limit;
        // Avoid splitting a UTF-16 surrogate pair
        const code = remaining.charCodeAt(splitAt - 1);
        if (code >= 0xd800 && code <= 0xdbff && splitAt > 1) {
          splitAt -= 1;
        }
      }
      pushPiece(remaining.slice(0, splitAt).trimEnd());
      remaining = remaining.slice(splitAt).trimStart();
    }
    if (remaining) pushPiece(remaining);
  }

  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [''];
}

/** Truncate output text with a standard suffix when over `maxLength`. */
export function formatOutput(text: string, maxLength = 4000): string {
  if (text.length > maxLength) {
    return `${text.slice(0, maxLength)}\n... (output truncated)`;
  }
  return text;
}

/** Format a fenced Markdown code block for Telegram. */
export function codeFormat(text: string, language = ''): string {
  return `\`\`\`${language}\n${text}\n\`\`\``;
}

/** Format a duration in milliseconds as human-readable `Xd Xh Xm Xs`. */
export function formatUptime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || parts.length > 0) parts.push(`${hours}h`);
  if (minutes > 0 || parts.length > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}
