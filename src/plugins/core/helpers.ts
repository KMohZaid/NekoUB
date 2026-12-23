/**
 * Shared pure-TS helpers for NekoUB core/utility/productivity/ai-web plugins.
 * ZERO react / react-native imports (portable engine code).
 */
import type { Message } from '@mtcute/core';
import type { NekoConfig, PluginContext } from '../../engine/types';

/** Escape text for Telegram HTML parse mode. */
export function escapeHtml(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortError(message = 'Aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

/** Text or caption of a message (mtcute exposes caption as `text`). */
export function messageText(msg: Message | null | undefined): string {
  if (!msg) return '';
  try {
    return msg.text ?? '';
  } catch {
    return '';
  }
}

/** HTML mention link `tg://user?id=...`. */
export function userLink(userId: number, name: string): string {
  return `<a href="tg://user?id=${userId}">${escapeHtml(name || String(userId))}</a>`;
}

/** Full display name from first/last name. */
export function fullName(firstName?: string | null, lastName?: string | null): string {
  return [firstName ?? '', lastName ?? ''].map((s) => s.trim()).filter(Boolean).join(' ');
}

/** Human readable `Xd Xh Xm Xs` duration from milliseconds. */
export function formatUptime(ms: number): string {
  let s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const parts: string[] = [];
  if (d) parts.push(`${d}d`);
  if (h || d) parts.push(`${h}h`);
  if (m || h || d) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(' ');
}

/** Unix seconds of the next 00:00 UTC strictly after `now`. */
export function nextUtcMidnight(now: Date = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.floor(next / 1000);
}

/** All single-character prefixes configured for owner + delegated routes. */
export function allPrefixChars(config: Pick<NekoConfig, 'cmdPrefix' | 'delegatedPrefix'>): string[] {
  return Array.from(new Set([...(config.cmdPrefix || ''), ...(config.delegatedPrefix || '')]));
}

/** First owner prefix char (for help/usage rendering). */
export function ownerPrefix(config: Pick<NekoConfig, 'cmdPrefix'>): string {
  return [...(config.cmdPrefix || '.')][0] ?? '.';
}

/** Prefix the actor should use (owner prefix vs. the delegated prefix they used). */
export function actorPrefix(ctx: Pick<PluginContext, 'actorIsOwner' | 'matchedPrefix' | 'config'>): string {
  if (ctx.matchedPrefix) return ctx.matchedPrefix;
  return ctx.actorIsOwner
    ? ownerPrefix(ctx.config)
    : [...(ctx.config.delegatedPrefix || ',')][0] ?? ',';
}

/** Truncate a string to `max` characters, appending `suffix` when truncated. */
export function truncate(text: string, max: number, suffix = '...'): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - suffix.length)) + suffix;
}

/**
 * Split text into chunks of at most `limit` chars, preferring newline then space boundaries.
 */
export function splitText(text: string, limit: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit * 0.5) cut = limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^[\n ]/, '');
  }
  if (rest.length || !out.length) out.push(rest);
  return out;
}

/** Strict positive-int parse (returns null for anything else). */
export function parseIntStrict(value: string | undefined | null): number | null {
  if (value == null) return null;
  const v = value.trim();
  if (!/^-?\d+$/.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}

/** Safe JSON stringify handling BigInt / Uint8Array / Long / cyclic refs. */
export function safeJson(value: unknown, indent = 2, maxDepth = 12): string {
  const seen = new WeakSet<object>();
  const convert = (v: unknown, depth: number): unknown => {
    if (typeof v === 'bigint') return v.toString();
    if (v === undefined) return undefined;
    if (typeof v === 'function') return `[Function ${(v as { name?: string }).name || 'anonymous'}]`;
    if (typeof v === 'symbol') return v.toString();
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Date) return v.toISOString();
    if (v instanceof Uint8Array) return `<bytes:${bytesToHex(v)}>`;
    if (v instanceof Error) return { name: v.name, message: v.message, stack: v.stack };
    if (isLongLike(v)) return String(v);
    if (seen.has(v)) return '[Circular]';
    if (depth > maxDepth) return '[MaxDepth]';
    seen.add(v);
    try {
      if (Array.isArray(v)) return v.map((x) => convert(x, depth + 1));
      if (v instanceof Map) {
        const o: Record<string, unknown> = {};
        for (const [k, val] of v) o[String(k)] = convert(val, depth + 1);
        return o;
      }
      if (v instanceof Set) return Array.from(v).map((x) => convert(x, depth + 1));
      const o: Record<string, unknown> = {};
      for (const key of Object.keys(v)) {
        if (key.startsWith('_') && key !== '_') continue;
        o[key] = convert((v as Record<string, unknown>)[key], depth + 1);
      }
      return o;
    } finally {
      seen.delete(v);
    }
  };
  return JSON.stringify(convert(value, 0), null, indent) ?? 'undefined';
}

function isLongLike(v: object): boolean {
  const o = v as Record<string, unknown>;
  return (
    typeof o.low === 'number' &&
    typeof o.high === 'number' &&
    typeof o.unsigned === 'boolean' &&
    typeof (o as { toString?: unknown }).toString === 'function'
  );
}

export function bytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

/** Error message string from unknown error. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/** Format a Date as `YYYY-MM-DD HH:MM:SS` (UTC). */
export function formatUtc(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

/** Telegram `<tg-time>` entity (falls back to text inside). */
export function tgTime(unixSeconds: number, format = 'dt', fallback?: string): string {
  const text = fallback ?? formatUtc(new Date(unixSeconds * 1000));
  return `<tg-time unix="${Math.floor(unixSeconds)}" format="${format}">${escapeHtml(text)}</tg-time>`;
}

/** Schedule a best-effort delete of messages after `ms`. Never throws. */
export function deleteLater(
  ctx: Pick<PluginContext, 'client' | 'chatId'>,
  messages: (Message | number)[],
  ms: number,
): void {
  const ids = messages.map((m) => (typeof m === 'number' ? m : m.id));
  setTimeout(() => {
    ctx.client.deleteMessages(ctx.chatId, ids, true).catch(() => undefined);
  }, ms);
}

/** Internal channel id (`-100123` → `123`) for `t.me/c/<id>/<msg>` links. */
export function internalChannelId(chatId: number): string | null {
  const s = String(chatId);
  if (s.startsWith('-100')) return s.slice(4);
  return null;
}
