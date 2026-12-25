/**
 * Sticker pack management & kanging plugin (`.kang`, `.packs`/`.mypacks`, `.packs search`,
 * `.sticker`, `.stickerdebug`, `.start_sticker_monitor`, `.stop_sticker_monitor`).
 *
 * Faithful TypeScript port of NekoUB's `plugins/sticker.py` + `plugins/sticker_index.py`
 * + `utils/media.py`, wired cleanly to `INekoMediaBridge` and `StickerIndexStore`.
 */
import type {
  FileDownloadLocation,
  InputFileLike,
  InputMediaLike,
  InputStickerSetItem,
  Long,
  Message,
  Sticker,
  StickerSet,
  tl,
} from '@mtcute/core';
import { isChatRestricted } from '../../engine/chat-restrictions';
import type {
  NekoClient,
  NekoConfig,
  Plugin,
  PluginContext,
  PluginHostContext,
  StickerDuplicateMatch,
  StickerIndexStore,
  StickerItemRecord,
  StickerPackRecord,
  TelegramUserProfile,
} from '../../engine/types';
import {
  DEFAULT_PHASH_MAX_HAMMING,
  computeImagePhash64,
  sha256Hex,
} from '../../utils/phash';
import { withTempDir } from './temp-fs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const MAX_STICKERS_PER_PACK = 120;
export const MAX_EMOJIS_PER_PACK = 200;
export const MAX_EMOJI_COUNT = 6;
export const MAX_STICKER_SHORT_NAME_LENGTH = 62;
export const STICKER_PACK_URL_PREFIX = 'https://t.me/addstickers/';
export const ADD_COOLDOWN_MS = 1_000;
export const PACKS_PAGE_SIZE = 10;
export const MAX_DISPLAY_SEARCH = 40;
export const OWNED_PACK_REUSE_TTL_SEC = 7 * 86400;
export const INDEX_REFRESH_INTERVAL_MS = 3600 * 1000;
export const INDEX_STALE_SEC = 24 * 3600;

export const STICKER_SIDE = 512;
export const STATIC_MAX_BYTES = 512 * 1024;
export const STATIC_QUALITY_LADDER = [90, 80, 70, 60, 50, 40];
export const VIDEO_MAX_SECONDS = 3;
export const VIDEO_FPS = 30;
export const VIDEO_BITRATE_KBPS = 256;
export const VIDEO_MAX_BYTES = 255 * 1024;

export type PackVisualType = 'normal' | 'animated' | 'mixed' | 'emoji';

export const PACK_TYPE_ICONS: Readonly<Record<PackVisualType, string>> = {
  normal: '📄',
  animated: '💿',
  mixed: '📺',
  emoji: '🪎',
};

const IMAGE_EXTENSIONS = new Set([
  '.bmp',
  '.heic',
  '.heif',
  '.jpeg',
  '.jpg',
  '.png',
  '.tif',
  '.tiff',
  '.webp',
]);

const VIDEO_EXTENSIONS = new Set([
  '.m4v',
  '.mkv',
  '.mov',
  '.mp4',
  '.mpeg',
  '.mpg',
  '.webm',
]);

const NAMING_FIELDS = new Set([
  'user_id',
  'first_name',
  'username',
  'base',
  'suffix',
  'index',
]);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface OwnedPackInfo {
  id: string;
  accessHash: string;
  title: string;
  shortName: string;
  count: number;
  isEmoji: boolean;
  isArchived: boolean;
  creator: boolean;
  type: PackVisualType;
  limit: number;
  icon: string;
}

export interface PackTarget {
  create: boolean;
  id?: string;
  accessHash?: string;
  title: string;
  shortName: string;
  count?: number;
  isEmoji?: boolean;
  isArchived?: boolean;
  creator?: boolean;
  type: PackVisualType;
  suffix?: string;
  volume?: number;
}

interface DefaultPackCursor {
  userId: number;
  firstName: string;
  currentPackNumber: number;
  currentPackShortName: string | null;
  currentPackCount: number;
  type: PackVisualType;
}

export type ClassifiedMediaKind = 'sticker' | 'image' | 'video';

export interface ClassifiedMedia {
  kind: ClassifiedMediaKind;
  sticker?: Sticker;
  location: FileDownloadLocation;
  mimeType: string | null;
  fileSize: number | null;
  uniqueFileId: string | null;
  emoji: string | null;
  isVideo: boolean;
  isAnimated: boolean;
}

interface PreparedStickerSource {
  kind: ClassifiedMediaKind;
  /** File path on disk (for converted media) or undefined (for existing Telegram stickers). */
  localPath?: string;
  /** Raw bytes of converted media when already read into memory. */
  localBytes?: Uint8Array;
  /** Original Telegram sticker (when kind === 'sticker'). */
  telegramSticker?: Sticker;
  fileId?: string;
  uniqueFileId: string | null;
  mimeType: string;
  fileSize: number | null;
  isVideo: boolean;
  isAnimated: boolean;
  emoji: string | null;
}

interface KangQueueItem {
  ctx: PluginContext;
  mediaMessage: Message;
  emojiStr: string | null;
  commandMessage: Message;
  target: PackTarget | null;
  showSticker: boolean;
  allowDuplicates: boolean;
}

interface FingerprintMeta {
  mimeType: string | null;
  size: number | null;
  exactHash: boolean;
  fingerprint: string;
}

// ---------------------------------------------------------------------------
// Pure Helpers (exported for unit tests)
// ---------------------------------------------------------------------------

function formatElapsedSec(startMs: number): string {
  return `${((Date.now() - startMs) / 1000).toFixed(2)}s`;
}

function formatSizeKb(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 KB';
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function escapeHtml(text: string): string {
  return (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function stripQuotes(value: string | null | undefined): string {
  return (value || '').trim().replace(/^["']+|["']+$/g, '');
}

export function slugify(text: string | null | undefined): string {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function getPackLimit(packType: PackVisualType): number {
  return packType === 'emoji' ? MAX_EMOJIS_PER_PACK : MAX_STICKERS_PER_PACK;
}

export function getBaseDisplay(
  user: Pick<TelegramUserProfile, 'username' | 'firstName' | 'lastName'>,
  config?: Pick<NekoConfig, 'stickersetBase'>,
): string {
  const override = stripQuotes(config?.stickersetBase);
  if (override) return override;
  if (user.username) return `@${user.username}`;
  const fullName = [user.firstName, user.lastName]
    .filter((p): p is string => Boolean(p && p.trim()))
    .join(' ');
  return fullName || 'User';
}

export function getBaseSlug(
  user: Pick<TelegramUserProfile, 'username' | 'firstName'>,
  config?: Pick<NekoConfig, 'stickersetBase'>,
): string {
  const override = stripQuotes(config?.stickersetBase);
  let slug = override
    ? slugify(override)
    : user.username
      ? slugify(user.username)
      : slugify(user.firstName);
  if (!slug || !/^[a-z]/.test(slug)) {
    slug = `s${slug}`;
  }
  return slug;
}

export function limitPackShortName(shortName: string): string {
  return shortName
    .slice(0, MAX_STICKER_SHORT_NAME_LENGTH)
    .replace(/_+$/g, '');
}

export function isValidNamingTemplate(
  template: string,
  requiredFields: readonly string[],
): boolean {
  if (!template) return false;
  const found = new Set<string>();
  const re = /\{([^{}]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(template)) !== null) {
    found.add(match[1]);
  }
  for (const field of found) {
    if (!NAMING_FIELDS.has(field)) return false;
  }
  for (const req of requiredFields) {
    if (!found.has(req)) return false;
  }
  return true;
}

export function formatNamingTemplate(
  template: string,
  user: Pick<TelegramUserProfile, 'id' | 'firstName' | 'lastName' | 'username'>,
  index: number,
  suffix: string = '',
  config?: Pick<NekoConfig, 'stickersetBase'>,
): string {
  const values: Record<string, string> = {
    user_id: String(user.id),
    first_name: user.firstName || 'User',
    username: user.username || '',
    base: getBaseDisplay(user, config),
    suffix,
    index: String(index),
  };
  return template.replace(/\{([^{}]+)\}/g, (whole, key: string) =>
    key in values ? values[key] : whole,
  );
}

/**
 * Build title & shortName for the default auto pack volume.
 * Fixes Python's undefined `base` bug in `build_default_pack_names`!
 */
export function buildDefaultPackNames(
  user: Pick<TelegramUserProfile, 'id' | 'firstName' | 'lastName' | 'username'>,
  packNumber: number,
  config?: Pick<
    NekoConfig,
    'stickersetBase' | 'stickersetNameFormat' | 'stickersetTitleFormat'
  >,
  packType: PackVisualType = 'normal',
): { title: string; shortName: string } {
  const base = getBaseDisplay(user, config);
  const titleFmt = stripQuotes(config?.stickersetTitleFormat);
  const nameFmt = stripQuotes(config?.stickersetNameFormat);

  let shortName: string;
  if (isValidNamingTemplate(nameFmt, ['index'])) {
    shortName = limitPackShortName(
      formatNamingTemplate(nameFmt, user, packNumber, '', config),
    );
  } else {
    shortName = limitPackShortName(`a${user.id}_vol${packNumber}`);
  }
  if (!/^[a-zA-Z]/.test(shortName)) {
    shortName = limitPackShortName(`s${shortName}`);
  }

  let title: string;
  if (isValidNamingTemplate(titleFmt, ['index'])) {
    title = formatNamingTemplate(titleFmt, user, packNumber, '', config);
  } else {
    title = `${base}'s Pack Vol. ${packNumber}`;
  }
  if (packType === 'emoji' && !title.toLowerCase().includes('emoji')) {
    title += ' Emojis';
  }

  return { title, shortName: limitPackShortName(shortName) };
}

/**
 * Build title & shortName for a themed pack volume (`-t <theme>`).
 */
export function buildThemedPackNames(
  user: Pick<TelegramUserProfile, 'id' | 'firstName' | 'lastName' | 'username'>,
  suffix: string,
  volume: number,
  config?: Pick<
    NekoConfig,
    | 'stickersetBase'
    | 'themedStickersetShortname'
    | 'themedStickersetDisplayName'
  >,
  packType: PackVisualType = 'normal',
): { title: string; shortName: string } {
  const base = getBaseDisplay(user, config);
  const suffixSlug = slugify(suffix) || 'theme';
  const themedTitleFmt = stripQuotes(config?.themedStickersetDisplayName);
  const themedNameFmt = stripQuotes(config?.themedStickersetShortname);

  let shortName: string;
  if (isValidNamingTemplate(themedNameFmt, ['suffix', 'index'])) {
    shortName = limitPackShortName(
      formatNamingTemplate(themedNameFmt, user, volume, suffixSlug, config),
    );
  } else {
    shortName = limitPackShortName(`a${user.id}_${suffixSlug}_vol${volume}`);
  }
  if (!/^[a-zA-Z]/.test(shortName)) {
    shortName = limitPackShortName(`s${shortName}`);
  }

  let title: string;
  if (isValidNamingTemplate(themedTitleFmt, ['suffix', 'index'])) {
    title = formatNamingTemplate(themedTitleFmt, user, volume, suffix, config);
  } else {
    title = `${base}'s ${suffix} Pack Vol. ${volume}`;
  }
  if (packType === 'emoji' && !title.toLowerCase().includes('emoji')) {
    title += ' Emojis';
  }

  return { title, shortName: limitPackShortName(shortName) };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parseVolumeFromTitle(
  title: string,
  prefix: string,
): number | null {
  if (title === prefix) return 1;
  const re = new RegExp(`^${escapeRegExp(prefix)}(?: Vol\\.? ?| Vol)?(\\d+)$`);
  const match = re.exec(title);
  return match ? Number.parseInt(match[1], 10) : null;
}

export function compileVolumeShortNameRegex(
  sampleBuilder: (volume: number) => string,
): RegExp {
  const sentinel = 987654321;
  const sample = sampleBuilder(sentinel);
  const escaped = escapeRegExp(sample);
  const pattern = escaped.replace(String(sentinel), '(\\d+)');
  return new RegExp(`^${pattern}$`);
}

export function packSortKey(pack: Pick<OwnedPackInfo, 'title'>): [number, string] {
  const title = (pack.title || '').trim();
  const first = title.slice(0, 1);
  let category = 2;
  if (first && !/[A-Za-z0-9]/.test(first)) {
    category = 0;
  } else if (first && /[0-9]/.test(first)) {
    category = 1;
  }
  return [category, title.toLowerCase()];
}

export function comparePacks(
  a: Pick<OwnedPackInfo, 'title'>,
  b: Pick<OwnedPackInfo, 'title'>,
): number {
  const [catA, titleA] = packSortKey(a);
  const [catB, titleB] = packSortKey(b);
  if (catA !== catB) return catA - catB;
  return titleA.localeCompare(titleB);
}

/**
 * Extract deduplicated emoji graphemes from arbitrary text (handles ZWJ, skin tones, flags, VS16).
 */
const EMOJI_SEQUENCE_RE =
  /(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)/gu;

export function extractEmojis(text: string): string[] {
  if (!text) return [];
  const matches = text.match(EMOJI_SEQUENCE_RE);
  if (!matches) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of matches) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function looksLikePackRef(token: string): boolean {
  if (!token) return false;
  if (extractEmojis(token).length > 0) return false;
  return /^[A-Za-z0-9_.@+-]+$/.test(token);
}

export function parseKangPositional(
  positional: readonly string[],
  hasTheme: boolean,
): { packRef: string | null; emojiText: string } {
  let packRef: string | null = null;
  const emojiTokens: string[] = [];
  for (const token of positional) {
    if (packRef === null && !hasTheme && looksLikePackRef(token)) {
      packRef = token;
    } else {
      emojiTokens.push(token);
    }
  }
  return { packRef, emojiText: emojiTokens.join(' ') };
}

function randomToken(length: number = 4): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

function fileExtension(fileName: string | null | undefined): string {
  if (!fileName) return '';
  const idx = fileName.lastIndexOf('.');
  return idx >= 0 ? fileName.slice(idx).toLowerCase() : '';
}

export function classifyMessageMedia(
  message: Message | null | undefined,
): ClassifiedMedia | null {
  const media = message?.media;
  if (!media) return null;

  if (media.type === 'sticker') {
    const isVideo =
      media.sourceType === 'video' ||
      (media.mimeType || '').toLowerCase() === 'video/webm';
    const isAnimated =
      media.sourceType === 'animated' ||
      (media.mimeType || '').toLowerCase() === 'application/x-tgsticker';
    return {
      kind: 'sticker',
      sticker: media,
      location: media,
      mimeType: media.mimeType || null,
      fileSize: media.fileSize ?? null,
      uniqueFileId: media.uniqueFileId || null,
      emoji: media.emoji || null,
      isVideo,
      isAnimated,
    };
  }

  if (media.type === 'photo') {
    return {
      kind: 'image',
      location: media,
      mimeType: 'image/jpeg',
      fileSize: media.fileSize ?? null,
      uniqueFileId: media.uniqueFileId || null,
      emoji: null,
      isVideo: false,
      isAnimated: false,
    };
  }

  if (media.type === 'video') {
    return {
      kind: 'video',
      location: media,
      mimeType: media.mimeType || 'video/mp4',
      fileSize: media.fileSize ?? null,
      uniqueFileId: media.uniqueFileId || null,
      emoji: null,
      isVideo: true,
      isAnimated: false,
    };
  }

  if (media.type === 'document') {
    const mime = (media.mimeType || '').toLowerCase();
    const ext = fileExtension(media.fileName);
    if (mime === 'image/gif' || ext === '.gif') {
      return {
        kind: 'video',
        location: media,
        mimeType: mime || 'image/gif',
        fileSize: media.fileSize ?? null,
        uniqueFileId: media.uniqueFileId || null,
        emoji: null,
        isVideo: true,
        isAnimated: false,
      };
    }
    if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) {
      return {
        kind: 'image',
        location: media,
        mimeType: mime || 'image/png',
        fileSize: media.fileSize ?? null,
        uniqueFileId: media.uniqueFileId || null,
        emoji: null,
        isVideo: false,
        isAnimated: false,
      };
    }
    if (mime.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) {
      return {
        kind: 'video',
        location: media,
        mimeType: mime || 'video/mp4',
        fileSize: media.fileSize ?? null,
        uniqueFileId: media.uniqueFileId || null,
        emoji: null,
        isVideo: true,
        isAnimated: false,
      };
    }
  }

  return null;
}

export function usesExactFingerprint(
  mimeType: string | null | undefined,
  isVideo: boolean,
  isAnimated: boolean,
): boolean {
  if (isVideo || isAnimated) return true;
  const low = (mimeType || '').toLowerCase();
  return low === 'video/webm' || low === 'application/x-tgsticker';
}

export function isAnimatedRawDocument(doc: tl.TypeDocument): boolean {
  if (doc._ !== 'document') return false;
  const mime = (doc.mimeType || '').toLowerCase();
  if (mime === 'application/x-tgsticker' || mime === 'video/webm') {
    return true;
  }
  return doc.attributes.some(
    (attr) =>
      attr._ === 'documentAttributeAnimated' ||
      attr._ === 'documentAttributeVideo',
  );
}

export function inferPackTypeFromRawDocs(
  isEmoji: boolean,
  docs: readonly tl.TypeDocument[] | null | undefined,
): PackVisualType {
  if (isEmoji) return 'emoji';
  let hasStatic = false;
  let hasAnimated = false;
  for (const doc of docs ?? []) {
    if (doc._ !== 'document') continue;
    if (isAnimatedRawDocument(doc)) {
      hasAnimated = true;
    } else {
      hasStatic = true;
    }
    if (hasStatic && hasAnimated) return 'mixed';
  }
  return hasAnimated ? 'animated' : 'normal';
}

export function inferPackTypeFromStickerSet(set: StickerSet): PackVisualType {
  if (set.type === 'emoji') return 'emoji';
  if (set.full?.documents) {
    return inferPackTypeFromRawDocs(false, set.full.documents);
  }
  if (!set.isFull) return 'normal';
  let hasStatic = false;
  let hasAnimated = false;
  for (const item of set.stickers) {
    if (item.sticker.sourceType === 'animated' || item.sticker.sourceType === 'video') {
      hasAnimated = true;
    } else {
      hasStatic = true;
    }
    if (hasStatic && hasAnimated) return 'mixed';
  }
  return hasAnimated ? 'animated' : 'normal';
}

function bytesToHexString(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function safeJsonSerialize(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(
    value,
    (_key, val: unknown) => {
      if (typeof val === 'bigint') {
        return val.toString();
      }
      if (val instanceof Uint8Array) {
        return bytesToHexString(val);
      }
      if (val && typeof val === 'object') {
        // Handle `Long` objects from `long` library cleanly.
        const maybeLong = val as {
          low?: unknown;
          high?: unknown;
          unsigned?: unknown;
          toString?: () => string;
        };
        if (
          typeof maybeLong.low === 'number' &&
          typeof maybeLong.high === 'number' &&
          typeof maybeLong.unsigned === 'boolean' &&
          typeof maybeLong.toString === 'function'
        ) {
          return maybeLong.toString();
        }
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      return val;
    },
    2,
  );
}

function errorLooksLike(err: unknown, ...substrings: string[]): boolean {
  const text = (
    err instanceof Error ? `${err.name} ${err.message}` : String(err)
  ).toUpperCase();
  return substrings.some((sub) => text.includes(sub));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, items.length)) },
    async () => {
      while (true) {
        const current = nextIdx++;
        if (current >= items.length) break;
        results[current] = await worker(items[current], current);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Pack Inventory, Caching & Duplicate Indexing Helpers
// ---------------------------------------------------------------------------

function extractCoveredSamples(covered: tl.TypeStickerSetCovered): tl.TypeDocument[] {
  if (covered._ === 'stickerSetFullCovered') {
    return covered.documents;
  }
  if (covered._ === 'stickerSetMultiCovered') {
    return covered.covers;
  }
  if (covered._ === 'stickerSetCovered') {
    return [covered.cover];
  }
  return [];
}

async function parseOwnedPack(
  client: NekoClient,
  covered: tl.TypeStickerSetCovered,
  cachedPack: OwnedPackInfo | undefined,
  inspectTypes: boolean,
): Promise<OwnedPackInfo> {
  const rawSet = covered.set;
  const samples = extractCoveredSamples(covered);
  const fullDocs = covered._ === 'stickerSetFullCovered' ? covered.documents : [];
  const isEmoji = Boolean(rawSet.emojis);
  const isArchived = Boolean(rawSet.archived);
  const creator = Boolean(rawSet.creator);
  const idStr = rawSet.id.toString();

  const cachedMatches =
    cachedPack !== undefined &&
    cachedPack.id === idStr &&
    cachedPack.shortName === rawSet.shortName &&
    cachedPack.count === rawSet.count &&
    cachedPack.isEmoji === isEmoji &&
    cachedPack.isArchived === isArchived &&
    cachedPack.creator === creator &&
    cachedPack.type in PACK_TYPE_ICONS;

  let packType: PackVisualType;
  if (cachedMatches) {
    packType = cachedPack.type;
  } else if (isEmoji) {
    packType = 'emoji';
  } else if (!inspectTypes || fullDocs.length >= rawSet.count || rawSet.count === 0) {
    packType = inferPackTypeFromRawDocs(false, samples);
  } else {
    try {
      const fullSet = await client.getStickerSet(rawSet.shortName);
      packType = inferPackTypeFromStickerSet(fullSet);
    } catch {
      packType = inferPackTypeFromRawDocs(false, samples);
    }
  }

  return {
    id: idStr,
    accessHash: rawSet.accessHash.toString(),
    title: rawSet.title,
    shortName: rawSet.shortName,
    count: rawSet.count,
    isEmoji,
    isArchived,
    creator,
    type: packType,
    limit: getPackLimit(packType),
    icon: PACK_TYPE_ICONS[packType],
  };
}

async function fetchAllOwnedPacks(
  client: NekoClient,
  includeArchived: boolean = true,
  cachedPacks: OwnedPackInfo[] | null = null,
  inspectTypes: boolean = true,
): Promise<OwnedPackInfo[]> {
  const cachedById = new Map<string, OwnedPackInfo>();
  for (const p of cachedPacks ?? []) {
    cachedById.set(p.id, p);
  }

  const packs: OwnedPackInfo[] = [];
  let offsetId: Long | undefined;
  const pageSize = 100;

  while (true) {
    const resp = await client.getMyStickerSets(offsetId, pageSize);
    const batch = resp.sets;
    if (!batch || batch.length === 0) break;

    const parsed = await runWithConcurrency(batch, 4, (covered) =>
      parseOwnedPack(
        client,
        covered,
        cachedById.get(covered.set.id.toString()),
        inspectTypes,
      ),
    );
    packs.push(...parsed);

    if (batch.length < pageSize) break;
    offsetId = batch[batch.length - 1].set.id;
  }

  const filtered = includeArchived
    ? packs
    : packs.filter((p) => !p.isArchived);
  filtered.sort(comparePacks);
  return filtered;
}

async function fetchArchivedPacks(client: NekoClient): Promise<OwnedPackInfo[]> {
  const packs: OwnedPackInfo[] = [];
  let offsetId: Long | undefined;
  const pageSize = 40;

  while (true) {
    const resp = await client.getArchivedStickerSets({
      offsetId,
      limit: pageSize,
    });
    const batch = resp.sets;
    if (!batch || batch.length === 0) break;

    for (const covered of batch) {
      const parsed = await parseOwnedPack(client, covered, undefined, true);
      parsed.isArchived = true;
      packs.push(parsed);
    }

    if (batch.length < pageSize) break;
    offsetId = batch[batch.length - 1].set.id;
  }

  return packs;
}

async function fetchInstalledPackTypes(
  client: NekoClient,
): Promise<Array<{ id: string; title: string; type: PackVisualType }>> {
  const rawSets: tl.RawStickerSet[] = [];
  for (const fetcher of [
    () => client.getAllStickerSets(),
    () => client.getEmojiStickerSets(),
    () => client.getMaskStickerSets(),
  ]) {
    try {
      const resp = await fetcher();
      if (resp._ === 'messages.allStickers') {
        for (const s of resp.sets) {
          if (s._ === 'stickerSet') rawSets.push(s);
        }
      }
    } catch {
      // Ignore individual category fetch failure.
    }
  }

  const unique = new Map<string, tl.RawStickerSet>();
  for (const s of rawSets) {
    unique.set(s.id.toString(), s);
  }

  return await runWithConcurrency(Array.from(unique.values()), 4, async (set) => {
    let type: PackVisualType = set.emojis ? 'emoji' : 'normal';
    if (type !== 'emoji') {
      try {
        const full = await client.getStickerSet(set.shortName);
        type = inferPackTypeFromStickerSet(full);
      } catch {
        type = 'normal';
      }
    }
    return { id: set.id.toString(), title: set.title, type };
  });
}

function countByPackType(
  packs: ReadonlyArray<{ type: PackVisualType }>,
): Record<PackVisualType, number> {
  const counts: Record<PackVisualType, number> = {
    normal: 0,
    animated: 0,
    mixed: 0,
    emoji: 0,
  };
  for (const p of packs) {
    counts[p.type] = (counts[p.type] ?? 0) + 1;
  }
  return counts;
}

function formatPackTypeCounts(counts: Record<PackVisualType, number>): string {
  const parts: string[] = [];
  for (const kind of ['normal', 'animated', 'mixed', 'emoji'] as const) {
    if (counts[kind] > 0) {
      parts.push(`${PACK_TYPE_ICONS[kind]} ${counts[kind]} ${kind}`);
    }
  }
  return parts.join(' · ') || '0';
}

function patchOwnedPackEntry(
  packs: OwnedPackInfo[],
  updatedPack: string | PackTarget,
  stickerSet?: StickerSet | null,
): OwnedPackInfo[] {
  const shortName =
    typeof updatedPack === 'string' ? updatedPack : updatedPack.shortName;
  const list = packs.slice();
  const idx = list.findIndex((p) => p.shortName === shortName);
  const existing = idx >= 0 ? { ...list[idx] } : undefined;

  const brief = stickerSet?.brief;
  const isEmoji =
    brief?.emojis !== undefined
      ? Boolean(brief.emojis)
      : typeof updatedPack !== 'string' && updatedPack.isEmoji !== undefined
        ? updatedPack.isEmoji
        : (existing?.isEmoji ?? false);

  const packType = stickerSet
    ? inferPackTypeFromStickerSet(stickerSet)
    : existing?.type ??
      (typeof updatedPack !== 'string' ? updatedPack.type : 'normal');

  const entry: OwnedPackInfo = {
    id:
      brief?.id.toString() ??
      (typeof updatedPack !== 'string' ? updatedPack.id : undefined) ??
      existing?.id ??
      shortName,
    accessHash:
      brief?.accessHash.toString() ??
      (typeof updatedPack !== 'string' ? updatedPack.accessHash : undefined) ??
      existing?.accessHash ??
      '0',
    title:
      brief?.title ??
      (typeof updatedPack !== 'string' ? updatedPack.title : undefined) ??
      existing?.title ??
      shortName,
    shortName,
    count:
      brief?.count ??
      (stickerSet?.isFull ? stickerSet.stickers.length : undefined) ??
      (existing ? existing.count + 1 : 1),
    isEmoji,
    isArchived:
      brief?.archived !== undefined
        ? Boolean(brief.archived)
        : (existing?.isArchived ?? false),
    creator:
      brief?.creator !== undefined
        ? Boolean(brief.creator)
        : (existing?.creator ?? true),
    type: packType,
    limit: getPackLimit(packType),
    icon: PACK_TYPE_ICONS[packType],
  };

  if (idx >= 0) {
    list[idx] = entry;
  } else {
    list.push(entry);
    list.sort(comparePacks);
  }
  return list;
}

// ---------------------------------------------------------------------------
// Plugin Factory
// ---------------------------------------------------------------------------

export function createStickerPlugin(): Plugin {
  const monitoringChats = new Set<number>();
  let packIndexCache: OwnedPackInfo[] = [];

  // Sequential 1-at-a-time kang queue with 1s cooldown
  const kangQueue: KangQueueItem[] = [];
  let workerRunning = false;
  let pluginActive = false;

  // Background hourly index refresher
  let refreshDelayTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshIntervalTimer: ReturnType<typeof setInterval> | null = null;
  let refreshRunning = false;
  let hostRef: PluginHostContext | null = null;
  // Track sticker docIds already attempted in this session so unverifiable items
  // don't cause repeated background download loops on every startup/refresh.
  const attemptedDocIds = new Set<string>();

  // --- KV cache helpers backed by `StickerIndexStore` ---

  async function getCachedOwnedPacks(
    client: NekoClient,
    store: StickerIndexStore,
    me: TelegramUserProfile,
  ): Promise<OwnedPackInfo[]> {
    const storedUserId = await store.getKv<number>('user_id');
    const cached = await store.getKv<OwnedPackInfo[]>('owned_packs');
    if (storedUserId === me.id && Array.isArray(cached)) {
      return cached;
    }
    return await refreshOwnedPacksCache(client, store, me);
  }

  async function refreshOwnedPacksCache(
    client: NekoClient,
    store: StickerIndexStore,
    me: TelegramUserProfile,
    opts?: {
      updatedPack?: string | PackTarget;
      stickerSet?: StickerSet | null;
      inspectTypes?: boolean;
    },
  ): Promise<OwnedPackInfo[]> {
    const storedUserId = await store.getKv<number>('user_id');
    const previous =
      storedUserId === me.id
        ? await store.getKv<OwnedPackInfo[]>('owned_packs')
        : null;
    const updatedAt =
      storedUserId === me.id
        ? await store.getKv<number>('owned_packs_updated_at')
        : null;

    if (opts?.updatedPack && Array.isArray(previous)) {
      const patched = patchOwnedPackEntry(
        previous,
        opts.updatedPack,
        opts.stickerSet,
      );
      await store.setKv('user_id', me.id);
      await store.setKv('owned_packs', patched);
      await store.setKv('owned_packs_updated_at', Date.now() / 1000);
      return patched;
    }

    const nowSec = Date.now() / 1000;
    const reusable =
      Array.isArray(previous) &&
      typeof updatedAt === 'number' &&
      nowSec - updatedAt >= 0 &&
      nowSec - updatedAt <= OWNED_PACK_REUSE_TTL_SEC
        ? previous
        : null;

    const packs = await fetchAllOwnedPacks(
      client,
      true,
      reusable,
      opts?.inspectTypes ?? true,
    );
    await store.setKv('user_id', me.id);
    await store.setKv('owned_packs', packs);
    await store.setKv('owned_packs_updated_at', Date.now() / 1000);
    return packs;
  }

  async function getPackStickerCount(
    client: NekoClient,
    shortName: string,
  ): Promise<number | null> {
    try {
      const set = await client.getStickerSet(shortName);
      return set.isFull ? set.stickers.length : set.count;
    } catch (err) {
      if (errorLooksLike(err, 'STICKERSET_INVALID', 'STICKERS_EMPTY')) {
        return null;
      }
      throw err;
    }
  }

  async function resolveCurrentAutoPack(
    client: NekoClient,
    store: StickerIndexStore,
    me: TelegramUserProfile,
    config: NekoConfig,
    packType: PackVisualType = 'normal',
  ): Promise<DefaultPackCursor> {
    const key = `${packType}_pack`;
    let packNumber = 1;
    let lastExisting: DefaultPackCursor | null = null;

    while (true) {
      const { shortName } = buildDefaultPackNames(
        me,
        packNumber,
        config,
        packType,
      );
      const count = await getPackStickerCount(client, shortName);
      if (count === null) {
        let cursor: DefaultPackCursor;
        if (lastExisting === null) {
          cursor = {
            userId: me.id,
            firstName: me.firstName || 'User',
            currentPackNumber: packNumber,
            currentPackShortName: null,
            currentPackCount: 0,
            type: packType,
          };
        } else if (lastExisting.currentPackCount >= getPackLimit(packType)) {
          cursor = {
            userId: me.id,
            firstName: me.firstName || 'User',
            currentPackNumber: packNumber,
            currentPackShortName: null,
            currentPackCount: 0,
            type: packType,
          };
        } else {
          cursor = lastExisting;
        }
        await store.setKv('user_id', me.id);
        await store.setKv(key, cursor);
        return cursor;
      }

      lastExisting = {
        userId: me.id,
        firstName: me.firstName || 'User',
        currentPackNumber: packNumber,
        currentPackShortName: shortName,
        currentPackCount: count,
        type: packType,
      };
      packNumber++;
    }
  }

  async function ensureAutoPackCursor(
    client: NekoClient,
    store: StickerIndexStore,
    me: TelegramUserProfile,
    config: NekoConfig,
    packType: PackVisualType = 'normal',
  ): Promise<DefaultPackCursor> {
    const key = `${packType}_pack`;
    const cached = await store.getKv<DefaultPackCursor>(key);
    if (
      cached &&
      cached.userId === me.id &&
      (cached.currentPackShortName !== null || cached.currentPackCount > 0)
    ) {
      return cached;
    }
    return await resolveCurrentAutoPack(client, store, me, config, packType);
  }

  async function saveAutoPackCursor(
    store: StickerIndexStore,
    cursor: DefaultPackCursor,
  ): Promise<void> {
    await store.setKv('user_id', cursor.userId);
    await store.setKv(`${cursor.type}_pack`, cursor);
  }

  // --- Pack Creation & Addition Helpers ---

  async function makeUniqueShortName(
    client: NekoClient,
    baseShortName: string,
  ): Promise<string> {
    let candidate = limitPackShortName(baseShortName);
    for (let attempt = 0; attempt < 6; attempt++) {
      let available = true;
      try {
        available = await client.checkStickerShortName(candidate);
      } catch {
        available = true;
      }
      if (available) return candidate;
      const prefix = baseShortName.slice(0, MAX_STICKER_SHORT_NAME_LENGTH - 5);
      candidate = limitPackShortName(`${prefix}_${randomToken(4)}`);
    }
    return candidate;
  }

  async function buildInputStickerItem(
    client: NekoClient,
    source: PreparedStickerSource,
    emojiListStr: string,
  ): Promise<InputStickerSetItem> {
    const emojis = emojiListStr || source.emoji || '🌟';
    if (source.kind === 'sticker' && source.telegramSticker) {
      return {
        file: source.telegramSticker.fileId,
        emojis,
      };
    }
    if (!source.localBytes) {
      throw new Error('Converted sticker bytes are missing.');
    }
    const fileName = source.isVideo ? 'sticker.webm' : 'sticker.webp';
    const fileMime = source.isVideo ? 'video/webm' : 'image/webp';
    const uploaded = await client.uploadFile({
      file: source.localBytes,
      fileName,
      fileMime,
    });
    return {
      file: uploaded,
      emojis,
    };
  }

  async function createPackSafe(
    client: NekoClient,
    title: string,
    shortName: string,
    source: PreparedStickerSource,
    emojiStr: string | null,
    packType: PackVisualType,
  ): Promise<{ shortName: string; stickerSet: StickerSet }> {
    let candidate = await makeUniqueShortName(client, shortName);
    let lastErr: unknown;
    const item = await buildInputStickerItem(
      client,
      source,
      emojiStr || source.emoji || '🌟',
    );

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const stickerSet = await client.createStickerSet({
          owner: 'me',
          title,
          shortName: candidate,
          type: packType === 'emoji' ? 'emoji' : 'sticker',
          stickers: [item],
        });
        return { shortName: candidate, stickerSet };
      } catch (err) {
        lastErr = err;
        if (errorLooksLike(err, 'SHORT_NAME', 'OCCUPIED', 'INVALID')) {
          const prefix = shortName.slice(0, MAX_STICKER_SHORT_NAME_LENGTH - 6);
          candidate = limitPackShortName(`${prefix}_${randomToken(5)}`);
          continue;
        }
        throw err;
      }
    }
    throw lastErr ?? new Error('Pack creation failed');
  }

  async function sendNewPackNotification(
    client: NekoClient,
    title: string,
    shortName: string,
  ): Promise<void> {
    try {
      await client.sendText(
        'me',
        `#NEW_PACK\nCreated new Pack\n\nTitle : ${title}\nShortname : ${shortName}\n\nUrl :\n${STICKER_PACK_URL_PREFIX}${shortName}`,
      );
    } catch {
      // Best-effort notification.
    }
  }

  async function addStickerToExistingPack(
    client: NekoClient,
    shortName: string,
    source: PreparedStickerSource,
    emojiStr: string | null,
  ): Promise<{ stickerSet: StickerSet; added: boolean }> {
    const item = await buildInputStickerItem(
      client,
      source,
      emojiStr || source.emoji || '🌟',
    );
    try {
      const stickerSet = await client.addStickerToSet(shortName, item);
      return { stickerSet, added: true };
    } catch (err) {
      if (errorLooksLike(err, 'STICKERSET_STICKER_ALREADY_EXISTS')) {
        const stickerSet = await client.getStickerSet(shortName);
        return { stickerSet, added: false };
      }
      throw err;
    }
  }

  async function resolveThemedTarget(
    client: NekoClient,
    store: StickerIndexStore,
    me: TelegramUserProfile,
    config: NekoConfig,
    suffix: string,
    packType: PackVisualType = 'normal',
  ): Promise<PackTarget> {
    const owned = (await getCachedOwnedPacks(client, store, me)).filter(
      (p) => !p.isArchived,
    );
    const base = getBaseDisplay(me, config);
    const typeSuffix = packType === 'emoji' ? ' Emojis' : '';
    const titlePrefix = `${base} ${suffix}${typeSuffix}`;
    const shortNameRe = compileVolumeShortNameRegex(
      (vol) => buildThemedPackNames(me, suffix, vol, config, packType).shortName,
    );

    const volumes = new Map<number, OwnedPackInfo>();
    for (const pack of owned) {
      if (pack.isEmoji !== (packType === 'emoji') || pack.isArchived) continue;
      let vol = parseVolumeFromTitle(pack.title, titlePrefix);
      if (vol === null) {
        const m = shortNameRe.exec(pack.shortName);
        if (m) vol = Number.parseInt(m[1], 10);
      }
      if (vol !== null) {
        volumes.set(vol, pack);
      }
    }

    let nextVol = 1;
    if (volumes.size > 0) {
      const sortedVols = Array.from(volumes.keys()).sort((a, b) => a - b);
      for (const vol of sortedVols) {
        const pack = volumes.get(vol)!;
        if (pack.count < getPackLimit(packType)) {
          return {
            create: false,
            id: pack.id,
            accessHash: pack.accessHash,
            title: pack.title,
            shortName: pack.shortName,
            count: pack.count,
            isEmoji: pack.isEmoji,
            isArchived: pack.isArchived,
            creator: pack.creator,
            type: packType,
            suffix,
            volume: vol,
          };
        }
      }
      nextVol = sortedVols[sortedVols.length - 1] + 1;
    }

    const { title, shortName } = buildThemedPackNames(
      me,
      suffix,
      nextVol,
      config,
      packType,
    );
    return {
      create: true,
      title,
      shortName,
      type: packType,
      isEmoji: packType === 'emoji',
      suffix,
      volume: nextVol,
    };
  }

  async function resolvePackReference(
    client: NekoClient,
    store: StickerIndexStore,
    me: TelegramUserProfile,
    ref: string,
  ): Promise<PackTarget | null> {
    if (/^\d+$/.test(ref)) {
      if (packIndexCache.length === 0) {
        packIndexCache = (await getCachedOwnedPacks(client, store, me)).filter(
          (p) => !p.isArchived,
        );
      }
      const byId = packIndexCache.find((p) => p.id === ref);
      if (byId) {
        return { ...byId, create: false };
      }
      const num = Number.parseInt(ref, 10);
      if (num >= 1 && num <= packIndexCache.length) {
        return { ...packIndexCache[num - 1], create: false };
      }
      return null;
    }

    try {
      const set = await client.getStickerSet(ref);
      if (!set.isCreator) return null;
      const type = inferPackTypeFromStickerSet(set);
      return {
        create: false,
        id: set.brief.id.toString(),
        accessHash: set.brief.accessHash.toString(),
        title: set.title,
        shortName: set.shortName,
        count: set.count,
        isEmoji: set.type === 'emoji',
        isArchived: set.isArchived,
        creator: set.isCreator,
        type,
      };
    } catch {
      return null;
    }
  }

  // --- Duplicate Indexing Helpers (ported from sticker_index.py + sticker.py) ---

  async function fingerprintStickerOnClient(
    client: NekoClient,
    mediaBridge: PluginHostContext['native']['media'],
    sticker: Sticker,
  ): Promise<{ kind: 'sha256' | 'phash64'; value: string } | null> {
    const exact = usesExactFingerprint(
      sticker.mimeType,
      sticker.sourceType === 'video',
      sticker.sourceType === 'animated',
    );
    try {
      if (exact) {
        const bytes = await client.downloadAsBuffer(sticker);
        return { kind: 'sha256', value: sha256Hex(bytes) };
      }
      if (!mediaBridge.isAvailable) return null;
      return await withTempDir('nekoub-idx-', async (dirPath, fs) => {
        const filePath = fs.joinPath(dirPath, 'sticker.webp');
        const saved = await client.downloadToFile(sticker, filePath);
        const hash = await computeImagePhash64(mediaBridge, saved);
        return { kind: 'phash64' as const, value: hash };
      });
    } catch {
      return null;
    }
  }

  async function indexPackFromTelegram(
    client: NekoClient,
    store: StickerIndexStore,
    mediaBridge: PluginHostContext['native']['media'],
    pack: {
      id: string;
      shortName: string;
      isEmoji: boolean;
      isArchived: boolean;
    },
    providedSet?: StickerSet | null,
    knownLastFingerprint?: FingerprintMeta | null,
  ): Promise<StickerPackRecord> {
    const stickerSet =
      providedSet && providedSet.isFull
        ? providedSet
        : await client.getStickerSet(pack.shortName);
    const packId = stickerSet.brief.id.toString() || pack.id || pack.shortName;
    const prevItems = await store.getPackItems(packId);
    const prevByDoc = new Map<string, StickerItemRecord>();
    for (const item of prevItems) {
      prevByDoc.set(item.documentId, item);
    }

    const stickers = stickerSet.stickers;
    const lastIndex = stickers.length - 1;

    const records = await runWithConcurrency(
      stickers,
      4,
      async (info, index): Promise<StickerItemRecord> => {
        const st = info.sticker;
        const docId = st.raw.id.toString();
        const mimeType = st.mimeType || null;
        const size = st.fileSize ?? null;
        const isVideo = st.sourceType === 'video';
        const uniqueId = st.uniqueFileId || null;

        const prior = prevByDoc.get(docId);
        if (
          prior &&
          prior.verified &&
          prior.mimeType === mimeType &&
          prior.size === size &&
          prior.isVideo === isVideo
        ) {
          return {
            ...prior,
            packId,
            fileUniqueId: uniqueId ?? prior.fileUniqueId,
          };
        }

        if (
          knownLastFingerprint &&
          index === lastIndex &&
          mimeType === knownLastFingerprint.mimeType &&
          size === knownLastFingerprint.size
        ) {
          return {
            packId,
            documentId: docId,
            fileUniqueId: uniqueId,
            mimeType,
            size,
            isVideo,
            fingerprintKind: knownLastFingerprint.exactHash
              ? 'sha256'
              : 'phash64',
            fingerprint: knownLastFingerprint.fingerprint,
            verified: true,
          };
        }

        const fp = await fingerprintStickerOnClient(client, mediaBridge, st);
        attemptedDocIds.add(docId);
        return {
          packId,
          documentId: docId,
          fileUniqueId: uniqueId,
          mimeType,
          size,
          isVideo,
          fingerprintKind: fp ? fp.kind : null,
          fingerprint: fp ? fp.value : null,
          verified: fp !== null,
        };
      },
    );

    const packRecord: StickerPackRecord = {
      packId,
      shortName: stickerSet.shortName,
      isEmoji: stickerSet.type === 'emoji',
      isArchived: stickerSet.isArchived,
      updatedAt: Date.now() / 1000,
    };
    await store.upsertPack(packRecord);
    await store.replacePackItems(packId, records);
    return packRecord;
  }

  async function ensureIndexForPacks(
    client: NekoClient,
    store: StickerIndexStore,
    mediaBridge: PluginHostContext['native']['media'],
    me: TelegramUserProfile,
    packs: OwnedPackInfo[],
  ): Promise<string[]> {
    if (packs.length === 0) return [];

    const existingUser = await store.getMetadata('user_id');
    if (existingUser !== null && existingUser !== String(me.id)) {
      await store.clearAll();
    }

    const nowSec = Date.now() / 1000;
    const toRefresh: OwnedPackInfo[] = [];
    const resolvedPackIds: string[] = [];

    for (const pack of packs) {
      const stored = await store.getPackByShortName(pack.shortName);
      if (!stored) {
        toRefresh.push(pack);
        continue;
      }
      const items = await store.getPackItems(stored.packId);
      const stale = nowSec - stored.updatedAt > OWNED_PACK_REUSE_TTL_SEC;
      if (items.length !== pack.count || stale) {
        toRefresh.push(pack);
      } else {
        resolvedPackIds.push(stored.packId);
      }
    }

    if (toRefresh.length > 0) {
      const indexed = await runWithConcurrency(toRefresh, 3, (pack) =>
        indexPackFromTelegram(client, store, mediaBridge, pack),
      );
      for (const rec of indexed) {
        resolvedPackIds.push(rec.packId);
      }
      await store.setMetadata('user_id', String(me.id));
      await store.setMetadata('refreshed_at', String(Date.now() / 1000));
      await store.setMetadata('complete', '1');
    }

    return resolvedPackIds;
  }

  async function getDuplicateScopePacks(
    client: NekoClient,
    store: StickerIndexStore,
    me: TelegramUserProfile,
    config: NekoConfig,
    target: PackTarget | null,
  ): Promise<OwnedPackInfo[]> {
    if (target && !target.suffix) {
      if (target.create) return [];
      const owned = await getCachedOwnedPacks(client, store, me);
      const match = owned.find((p) => p.shortName === target.shortName);
      return match
        ? [match]
        : [
            {
              id: target.id || target.shortName,
              accessHash: target.accessHash || '0',
              title: target.title,
              shortName: target.shortName,
              count: target.count ?? 0,
              isEmoji: Boolean(target.isEmoji),
              isArchived: Boolean(target.isArchived),
              creator: true,
              type: target.type,
              limit: getPackLimit(target.type),
              icon: PACK_TYPE_ICONS[target.type],
            },
          ];
    }

    const owned = (await getCachedOwnedPacks(client, store, me)).filter(
      (p) => !p.isArchived,
    );

    if (!target) {
      const autoRe = compileVolumeShortNameRegex(
        (vol) => buildDefaultPackNames(me, vol, config).shortName,
      );
      return owned.filter((p) => autoRe.test(p.shortName));
    }

    const themeRe = compileVolumeShortNameRegex(
      (vol) =>
        buildThemedPackNames(me, target.suffix!, vol, config, target.type)
          .shortName,
    );
    const isEmoji = target.type === 'emoji';
    return owned.filter(
      (p) => p.isEmoji === isEmoji && themeRe.test(p.shortName),
    );
  }

  async function runScheduledIndexRefresh(): Promise<void> {
    if (!pluginActive || refreshRunning || !hostRef) return;
    refreshRunning = true;
    try {
      const { client, engine, config, native } = hostRef;
      if (!client.isConnected) return;
      const me = await client.getMe();
      const store = engine.stores.stickerIndex;
      const owned = (await getCachedOwnedPacks(client, store, me)).filter(
        (p) => !p.isArchived && p.creator,
      );
      const autoRe = compileVolumeShortNameRegex(
        (vol) => buildDefaultPackNames(me, vol, config).shortName,
      );
      const existingPacks = await store.listPacks();
      const indexedNames = new Set(existingPacks.map((p) => p.shortName));
      const activePacks = owned.filter(
        (p) => indexedNames.has(p.shortName) || autoRe.test(p.shortName),
      );
      const nowSec = Date.now() / 1000;
      const needing: OwnedPackInfo[] = [];
      for (const pack of activePacks) {
        const stored = existingPacks.find((p) => p.shortName === pack.shortName);
        if (!stored || nowSec - stored.updatedAt > INDEX_STALE_SEC) {
          needing.push(pack);
          continue;
        }
        const items = await store.getPackItems(stored.packId);
        const hasRetryableUnverified = items.some(
          (i) => !i.verified && !attemptedDocIds.has(i.documentId),
        );
        if (items.length !== pack.count || hasRetryableUnverified) {
          needing.push(pack);
        }
      }
      if (needing.length > 0) {
        await runWithConcurrency(needing, 2, (pack) =>
          indexPackFromTelegram(client, store, native.media, pack),
        );
        await store.setMetadata('user_id', String(me.id));
        await store.setMetadata('refreshed_at', String(Date.now() / 1000));
        await store.setMetadata('complete', '1');
      }
    } catch (err) {
      hostRef?.log(
        'WARNING',
        `[STICKER] Scheduled index refresh failed: ${String(err)}`,
      );
    } finally {
      refreshRunning = false;
    }
  }

  // --- Core Add With Auto-Rollover ---

  async function addStickerWithAutoPack(
    client: NekoClient,
    store: StickerIndexStore,
    me: TelegramUserProfile,
    config: NekoConfig,
    source: PreparedStickerSource,
    emojiStr: string | null,
    depth: number = 0,
    explicitCursor?: DefaultPackCursor,
  ): Promise<{ shortName: string; stickerSet: StickerSet; added: boolean }> {
    if (depth > 5) {
      throw new Error('Exceeded max pack rollover retries.');
    }
    const packType: PackVisualType = 'normal';
    const cursor =
      explicitCursor ??
      (await ensureAutoPackCursor(client, store, me, config, packType));

    try {
      if (!cursor.currentPackShortName) {
        const { title, shortName } = buildDefaultPackNames(
          me,
          cursor.currentPackNumber,
          config,
          packType,
        );
        const created = await createPackSafe(
          client,
          title,
          shortName,
          source,
          emojiStr,
          packType,
        );
        cursor.currentPackShortName = created.shortName;
        cursor.currentPackCount = 1;
        await saveAutoPackCursor(store, cursor);
        return {
          shortName: created.shortName,
          stickerSet: created.stickerSet,
          added: true,
        };
      }

      const { stickerSet, added } = await addStickerToExistingPack(
        client,
        cursor.currentPackShortName,
        source,
        emojiStr,
      );
      const usedShortName = cursor.currentPackShortName;
      if (added) {
        cursor.currentPackCount += 1;
      }
      if (cursor.currentPackCount >= getPackLimit(packType)) {
        cursor.currentPackNumber += 1;
        cursor.currentPackShortName = null;
        cursor.currentPackCount = 0;
      }
      await saveAutoPackCursor(store, cursor);
      return { shortName: usedShortName, stickerSet, added };
    } catch (err) {
      if (
        errorLooksLike(err, 'STICKERPACK_STICKERS_TOO_MUCH', 'STICKERS_TOO_MUCH')
      ) {
        const nextCursor: DefaultPackCursor = {
          ...cursor,
          currentPackNumber: cursor.currentPackNumber + 1,
          currentPackShortName: null,
          currentPackCount: 0,
        };
        await saveAutoPackCursor(store, nextCursor);
        return await addStickerWithAutoPack(
          client,
          store,
          me,
          config,
          source,
          emojiStr,
          depth + 1,
          nextCursor,
        );
      }
      if (errorLooksLike(err, 'STICKERSET_INVALID')) {
        cursor.currentPackShortName = null;
        cursor.currentPackCount = 0;
        await saveAutoPackCursor(store, cursor);
        return await addStickerWithAutoPack(
          client,
          store,
          me,
          config,
          source,
          emojiStr,
          depth + 1,
        );
      }
      throw err;
    }
  }

  async function addStickerToTargetPack(
    client: NekoClient,
    store: StickerIndexStore,
    me: TelegramUserProfile,
    config: NekoConfig,
    target: PackTarget,
    source: PreparedStickerSource,
    emojiStr: string | null,
    depth: number = 0,
  ): Promise<{ shortName: string; stickerSet: StickerSet; added: boolean }> {
    if (depth > 4) {
      throw new Error('Exceeded max target pack retries.');
    }
    try {
      if (target.create) {
        const created = await createPackSafe(
          client,
          target.title,
          target.shortName,
          source,
          emojiStr,
          target.type,
        );
        await sendNewPackNotification(client, target.title, created.shortName);
        return {
          shortName: created.shortName,
          stickerSet: created.stickerSet,
          added: true,
        };
      }
      const { stickerSet, added } = await addStickerToExistingPack(
        client,
        target.shortName,
        source,
        emojiStr,
      );
      return { shortName: target.shortName, stickerSet, added };
    } catch (err) {
      if (
        errorLooksLike(
          err,
          'STICKERPACK_STICKERS_TOO_MUCH',
          'STICKERS_TOO_MUCH',
          'STICKERSET_INVALID',
        )
      ) {
        if (target.suffix) {
          const fresh = await resolveThemedTarget(
            client,
            store,
            me,
            config,
            target.suffix,
            target.type,
          );
          return await addStickerToTargetPack(
            client,
            store,
            me,
            config,
            fresh,
            source,
            emojiStr,
            depth + 1,
          );
        }
        return await addStickerWithAutoPack(
          client,
          store,
          me,
          config,
          source,
          emojiStr,
          depth + 1,
        );
      }
      throw err;
    }
  }

  function isRestrictedContext(ctx: PluginContext): boolean {
    return ctx.isRestrictedChat ?? isChatRestricted(ctx.chatId, ctx.config);
  }

  async function sendResultFeedback(
    ctx: PluginContext,
    commandMessage: Message,
    reaction: string,
    fallbackText: string,
  ): Promise<void> {
    const ok = await ctx.react(reaction, commandMessage);
    if (!ok) {
      try {
        await ctx.client.replyText(commandMessage, fallbackText);
      } catch {
        // Ignore fallback failure.
      }
    }
  }

  async function uploadDebugJsonIfConfigured(
    ctx: PluginContext,
    repliedMessage: Message,
    source: PreparedStickerSource,
    stickerSet: StickerSet | null,
  ): Promise<void> {
    const debugChatId = ctx.config.debugChatId;
    if (!debugChatId) return;
    try {
      const payload = safeJsonSerialize({
        replied_msg: repliedMessage.raw,
        input_sticker: {
          kind: source.kind,
          mimeType: source.mimeType,
          fileSize: source.fileSize,
          isVideo: source.isVideo,
          isAnimated: source.isAnimated,
          emoji: source.emoji,
        },
        response_stickerset: stickerSet?.full ?? stickerSet?.brief ?? null,
      });
      const bytes = new TextEncoder().encode(payload);
      await ctx.client.sendDocument(debugChatId, {
        file: bytes,
        fileName: 'kang-sticker-set-response.json',
        fileMime: 'application/json',
        silent: true,
      });
    } catch (err) {
      ctx.log('WARNING', `[STICKER] Failed to upload debug JSON: ${String(err)}`);
    }
  }

  // --- Sequential Queue Worker ---

  async function processKangItem(item: KangQueueItem): Promise<void> {
    const {
      ctx,
      mediaMessage,
      emojiStr,
      commandMessage,
      target,
      showSticker,
      allowDuplicates,
    } = item;
    const store = ctx.engine.stores.stickerIndex;
    const wakeTag = `sticker-kang:${ctx.chatId}:${commandMessage.id}`;
    const kangStartMs = Date.now();

    try {
      await ctx.native.foregroundService.acquireCommandWakeLock(wakeTag, 180_000);
    } catch {
      // Best-effort.
    }

    try {
      await withTempDir('nekoub-kang-', async (dirPath, fs) => {
        const classified = classifyMessageMedia(mediaMessage);
        if (!classified) {
          await sendResultFeedback(ctx, commandMessage, '💔', 'Fail');
          ctx.log('WARNING', `[KANG] Unsupported media (total ${formatElapsedSec(kangStartMs)})`);
          return;
        }

        let source: PreparedStickerSource;
        if (classified.kind === 'sticker' && classified.sticker) {
          source = {
            kind: 'sticker',
            telegramSticker: classified.sticker,
            fileId: classified.sticker.fileId,
            uniqueFileId: classified.uniqueFileId,
            mimeType: classified.mimeType || 'image/webp',
            fileSize: classified.fileSize,
            isVideo: classified.isVideo,
            isAnimated: classified.isAnimated,
            emoji: classified.emoji,
          };
        } else {
          if (!ctx.native.media.isAvailable) {
            throw new Error(
              'Native Android media/FFmpeg bridge is unavailable for sticker conversion.',
            );
          }
          const srcPath = fs.joinPath(dirPath, 'source');
          const dlStartMs = Date.now();
          const downloaded = await ctx.client.downloadToFile(
            classified.location,
            srcPath,
          );
          const dlBytes = classified.fileSize ?? (await fs.fileSize(downloaded).catch(() => 0));
          ctx.log(
            'INFO',
            `[KANG] Downloaded ${classified.kind} (${formatSizeKb(dlBytes)} in ${formatElapsedSec(dlStartMs)})`,
          );

          const isVideo = classified.kind === 'video';
          const outPath = fs.joinPath(
            dirPath,
            isVideo ? 'sticker.webm' : 'sticker.webp',
          );
          const convStartMs = Date.now();
          const converted = isVideo
            ? await ctx.native.media.videoToSticker(downloaded, outPath, {
                maxSide: STICKER_SIDE,
                fps: VIDEO_FPS,
                maxSeconds: VIDEO_MAX_SECONDS,
                maxBytes: VIDEO_MAX_BYTES,
                initialBitrateKbps: VIDEO_BITRATE_KBPS,
              })
            : await ctx.native.media.imageToSticker(downloaded, outPath, {
                maxSide: STICKER_SIDE,
                maxBytes: STATIC_MAX_BYTES,
                qualities: STATIC_QUALITY_LADDER,
              });
          const finalPath = converted.path || outPath;
          const bytes = await fs.readBytes(finalPath);
          const dims =
            converted.width && converted.height ? `${converted.width}x${converted.height}` : `${STICKER_SIDE}px`;
          const metric =
            converted.qualityOrBitrate != null
              ? isVideo
                ? ` @ ${converted.qualityOrBitrate}k`
                : ` q=${converted.qualityOrBitrate}`
              : '';
          ctx.log(
            'INFO',
            `[KANG] ${isVideo ? 'FFmpeg videoToSticker' : 'Bitmap imageToSticker'} ${dims} (${formatSizeKb(bytes.byteLength)}${metric} in ${formatElapsedSec(convStartMs)})`,
          );
          source = {
            kind: classified.kind,
            localPath: finalPath,
            localBytes: bytes,
            uniqueFileId: null,
            mimeType: isVideo ? 'video/webm' : 'image/webp',
            fileSize: bytes.byteLength,
            isVideo,
            isAnimated: false,
            emoji: null,
          };
        }

        const me = await ctx.client.getMe();
        let duplicateMatch: StickerDuplicateMatch | null = null;
        let sourceFingerprint: FingerprintMeta | null = null;

        if (!allowDuplicates) {
          const scopePacks = await getDuplicateScopePacks(
            ctx.client,
            store,
            me,
            ctx.config,
            target,
          );
          const candidatePackIds = await ensureIndexForPacks(
            ctx.client,
            store,
            ctx.native.media,
            me,
            scopePacks,
          );

          if (candidatePackIds.length > 0) {
            if (source.uniqueFileId) {
              duplicateMatch = await store.findDuplicateByUniqueId(
                candidatePackIds,
                source.uniqueFileId,
              );
            }

            if (!duplicateMatch) {
              const exact = usesExactFingerprint(
                source.mimeType,
                source.isVideo,
                source.isAnimated,
              );
              let fpHex: string | null = null;

              if (exact) {
                const bytes =
                  source.localBytes ??
                  (source.telegramSticker
                    ? await ctx.client.downloadAsBuffer(source.telegramSticker)
                    : null);
                if (bytes) {
                  fpHex = sha256Hex(bytes);
                }
              } else if (ctx.native.media.isAvailable) {
                const imgPath =
                  source.localPath ??
                  (source.telegramSticker
                    ? await ctx.client.downloadToFile(
                        source.telegramSticker,
                        fs.joinPath(dirPath, 'source-check.webp'),
                      )
                    : null);
                if (imgPath) {
                  fpHex = await computeImagePhash64(ctx.native.media, imgPath);
                }
              }

              if (fpHex) {
                sourceFingerprint = {
                  mimeType: source.mimeType,
                  size: source.fileSize,
                  exactHash: exact,
                  fingerprint: fpHex,
                };
                duplicateMatch = exact
                  ? await store.findDuplicateBySha256(candidatePackIds, fpHex)
                  : await store.findDuplicateByPhash64(
                      candidatePackIds,
                      fpHex,
                      DEFAULT_PHASH_MAX_HAMMING,
                    );
              }
            }
          }
        }

        let packShortName: string;
        let stickerSet: StickerSet;
        let added: boolean;

        if (duplicateMatch) {
          packShortName = duplicateMatch.shortName;
          added = false;
          stickerSet = await ctx.client.getStickerSet(packShortName);
        } else if (target === null) {
          const res = await addStickerWithAutoPack(
            ctx.client,
            store,
            me,
            ctx.config,
            source,
            emojiStr,
          );
          packShortName = res.shortName;
          stickerSet = res.stickerSet;
          added = res.added;
        } else {
          const res = await addStickerToTargetPack(
            ctx.client,
            store,
            me,
            ctx.config,
            target,
            source,
            emojiStr,
          );
          packShortName = res.shortName;
          stickerSet = res.stickerSet;
          added = res.added;
        }

        // Immediate reaction feedback before post-ack index sync
        if (!added) {
          await sendResultFeedback(
            ctx,
            commandMessage,
            '🤬',
            isRestrictedContext(ctx) ? 'Fail' : 'Duplicate',
          );
          ctx.log(
            'INFO',
            `[KANG] Finished: duplicate already in ${packShortName} (${formatElapsedSec(kangStartMs)})`,
          );
        } else {
          await sendResultFeedback(ctx, commandMessage, '👍', 'Done');
          ctx.log(
            'INFO',
            `[KANG] Finished: added ${source.isVideo ? 'video' : 'static'} sticker to ${packShortName} in ${formatElapsedSec(kangStartMs)}`,
          );
        }

        // Optional `-s` / `--show` sticker reply
        if (showSticker) {
          try {
            const fullSet = stickerSet.isFull
              ? stickerSet
              : await ctx.client.getStickerSet(packShortName);
            let selected: Sticker | undefined;
            if (added) {
              selected = fullSet.stickers[fullSet.stickers.length - 1]?.sticker;
            } else if (duplicateMatch) {
              selected = fullSet.stickers.find(
                (s) => s.sticker.raw.id.toString() === duplicateMatch!.documentId,
              )?.sticker;
            }
            if (!selected && source.uniqueFileId) {
              selected = fullSet.stickers.find(
                (s) => s.sticker.uniqueFileId === source.uniqueFileId,
              )?.sticker;
            }
            if (!selected) {
              selected = fullSet.stickers[fullSet.stickers.length - 1]?.sticker;
            }
            if (selected) {
              await ctx.client.sendSticker(ctx.chatId, selected.fileId, {
                replyTo: commandMessage.id,
              });
            }
          } catch (showErr) {
            ctx.log(
              'WARNING',
              `[STICKER] Added to ${packShortName} but could not send sticker: ${String(showErr)}`,
            );
          }
        }

        // Optional debug JSON upload
        await uploadDebugJsonIfConfigured(ctx, mediaMessage, source, stickerSet);

        // Post-ack cache + SQLite duplicate index sync
        if (added) {
          await refreshOwnedPacksCache(ctx.client, store, me, {
            updatedPack: target ?? packShortName,
            stickerSet,
          });
          await indexPackFromTelegram(
            ctx.client,
            store,
            ctx.native.media,
            {
              id: stickerSet.brief.id.toString(),
              shortName: packShortName,
              isEmoji: stickerSet.type === 'emoji',
              isArchived: stickerSet.isArchived,
            },
            stickerSet,
            sourceFingerprint,
          );
        }
      });
    } catch (err) {
      ctx.log(
        'ERROR',
        `[STICKER] Kang worker error: ${err instanceof Error ? err.message : String(err)}`,
      );
      await sendResultFeedback(ctx, commandMessage, '💔', 'Fail');
    } finally {
      try {
        await ctx.native.foregroundService.releaseCommandWakeLock(wakeTag);
      } catch {
        // Ignore WakeLock errors.
      }
    }
  }

  async function drainKangQueue(): Promise<void> {
    if (workerRunning) return;
    workerRunning = true;
    try {
      while (pluginActive && kangQueue.length > 0) {
        const next = kangQueue.shift()!;
        await processKangItem(next);
        if (pluginActive && kangQueue.length > 0) {
          await sleep(ADD_COOLDOWN_MS);
        }
      }
    } finally {
      workerRunning = false;
    }
  }

  function enqueueKang(item: KangQueueItem): void {
    kangQueue.push(item);
    void drainKangQueue();
  }

  // --- `.packs` Command Implementation ---

  async function handlePacksSearch(
    ctx: PluginContext,
    query: string,
  ): Promise<void> {
    const p = escapeHtml(ctx.matchedPrefix);
    if (!query.trim()) {
      await ctx.respond(
        `Usage: <code>${p}packs search &lt;keyword&gt;</code>\nSearches all public Telegram sticker packs.`,
        { parseMode: 'html' },
      );
      return;
    }

    await ctx.respond(
      `🔎 Searching sticker packs for <b>${escapeHtml(query)}</b>…`,
      { parseMode: 'html' },
    );

    try {
      const resp = await ctx.client.searchStickerSets(query);
      const sets =
        resp._ === 'messages.foundStickerSets' ? resp.sets : [];
      if (sets.length === 0) {
        await ctx.respond(
          `No sticker packs found for <b>${escapeHtml(query)}</b>.`,
          { parseMode: 'html' },
        );
        return;
      }

      const lines = [
        `<b>Sticker packs matching</b> ${escapeHtml(query)} (${sets.length})\n`,
      ];
      for (let i = 0; i < Math.min(sets.length, MAX_DISPLAY_SEARCH); i++) {
        const s = sets[i].set;
        const tags: string[] = [];
        if (s.official) tags.push('official');
        if (s.masks) tags.push('masks');
        if (s.emojis) tags.push('emoji');
        const tag = tags.length ? ` · ${tags.join(' · ')}` : '';
        const packType: PackVisualType = s.emojis ? 'emoji' : 'normal';
        const icon = PACK_TYPE_ICONS[packType];
        const limit = getPackLimit(packType);
        const url = `${STICKER_PACK_URL_PREFIX}${s.shortName}`;
        lines.push(
          `<blockquote>${i + 1}. <a href="${escapeHtml(url)}">${escapeHtml(s.title)}</a> ${icon}${escapeHtml(tag)}\n` +
            `    ${escapeHtml(s.shortName)} · ${s.count}/${limit}</blockquote>`,
        );
      }
      if (sets.length > MAX_DISPLAY_SEARCH) {
        lines.push(`\n…and ${sets.length - MAX_DISPLAY_SEARCH} more.`);
      }
      await ctx.respond(lines.join('\n'), {
        parseMode: 'html',
        disableWebPreview: true,
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : 'Error';
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.respond(
        `❌ Search failed: ${escapeHtml(name)}: ${escapeHtml(msg)}`,
        { parseMode: 'html' },
      );
    }
  }

  // --- Plugin Definition ---

  return {
    id: 'sticker',
    displayName: 'Stickers',
    category: 'Stickers',
    description: 'Manage sticker packs, kang media, and search public packs.',

    onEnable(host: PluginHostContext) {
      pluginActive = true;
      hostRef = host;
      if (refreshDelayTimer) clearTimeout(refreshDelayTimer);
      if (refreshIntervalTimer) clearInterval(refreshIntervalTimer);

      // Delay initial index refresh (45s) so startup & immediate user commands have
      // zero media-download contention on the MTProto connection.
      refreshDelayTimer = setTimeout(() => {
        void runScheduledIndexRefresh();
        if (pluginActive) {
          refreshIntervalTimer = setInterval(() => {
            void runScheduledIndexRefresh();
          }, INDEX_REFRESH_INTERVAL_MS);
        }
      }, 45_000);
    },

    onDisable() {
      pluginActive = false;
      hostRef = null;
      monitoringChats.clear();
      kangQueue.length = 0;
      if (refreshDelayTimer) {
        clearTimeout(refreshDelayTimer);
        refreshDelayTimer = null;
      }
      if (refreshIntervalTimer) {
        clearInterval(refreshIntervalTimer);
        refreshIntervalTimer = null;
      }
    },

    messageListeners: [
      {
        id: 'monitor-outgoing-stickers',
        outgoing: true,
        ignoreService: true,
        filter: (msg) =>
          monitoringChats.has(msg.chat.id) && msg.media?.type === 'sticker',
        handler: async (evCtx) => {
          if (!monitoringChats.has(evCtx.chatId)) return;
          if (evCtx.message.media?.type !== 'sticker') return;

          // Build a minimal PluginContext-compatible shim for queue processing
          const synthCtx: PluginContext = {
            client: evCtx.client,
            botClient: evCtx.botClient,
            engine: evCtx.engine,
            message: evCtx.message,
            chatId: evCtx.chatId,
            senderId: evCtx.senderId,
            trigger: 'kang',
            matchedPrefix: evCtx.config.cmdPrefix.charAt(0) || '.',
            rawText: '',
            argsText: '',
            options: {
              values: {},
              positional: [],
              rawTail: '',
              getString: () => undefined,
              getNumber: () => undefined,
              getBoolean: (_n, fb = false) => fb,
              getArray: () => [],
            },
            actorIsOwner: true,
            accessRoute: 'owner',
            config: evCtx.config,
            native: evCtx.native,
            getConfig: (key) => evCtx.config[key],
            send: (text, opts) => evCtx.send(text, opts),
            edit: async (text, opts) =>
              evCtx.client.editMessage({
                chatId: evCtx.chatId,
                message: opts?.message ?? evCtx.message,
                text,
                parseMode: opts?.parseMode,
                disableWebPreview: opts?.disableWebPreview,
              }),
            respond: (text, opts) => evCtx.send(text, opts),
            delete: async (msg) => {
              const ids = Array.isArray(msg)
                ? msg
                : [typeof msg === 'number' ? msg : (msg ?? evCtx.message).id];
              await evCtx.client.deleteMessages(evCtx.chatId, ids, true);
            },
            react: async (emoji, msg) => {
              try {
                const msgId =
                  typeof msg === 'number' ? msg : (msg ?? evCtx.message).id;
                await evCtx.client.sendReaction(evCtx.chatId, msgId, emoji);
                return true;
              } catch {
                return false;
              }
            },
            reactOrSend: async (emoji, fallback, opts) => {
              try {
                await evCtx.client.sendReaction(
                  evCtx.chatId,
                  evCtx.message.id,
                  emoji,
                );
              } catch {
                await evCtx.send(fallback, opts);
              }
            },
            reactOrEdit: async (emoji, fallback, opts) => {
              try {
                await evCtx.client.sendReaction(
                  evCtx.chatId,
                  evCtx.message.id,
                  emoji,
                );
              } catch {
                await evCtx.send(fallback, opts);
              }
            },
            getReply: () => evCtx.getReply(),
            log: (level, msg, meta) => evCtx.log(level, msg, meta),
          };

          enqueueKang({
            ctx: synthCtx,
            mediaMessage: evCtx.message,
            emojiStr: null,
            commandMessage: evCtx.message,
            target: null,
            showSticker: false,
            allowDuplicates: false,
          });
        },
      },
    ],

    commands: [
      {
        trigger: 'kang',
        description:
          'Add replied sticker, photo, GIF, or video to an automatic, themed, or named sticker pack.',
        usage: '[pack] [emoji] [-a] [-t theme] [-d] [-s]',
        examples: [
          { command: '.kang', description: 'Add replied media to your automatic pack.' },
          { command: '.kang 2 🐱', description: 'Add to pack #2 with emoji 🐱.' },
          { command: '.kang -t anime -a 🐱', description: 'Use anime themed pack and append 🐱.' },
          { command: '.kang mypack -d -s', description: 'Allow duplicate and send resulting sticker.' },
        ],
        ownerOnly: true,
        options: [
          {
            name: 'append_mode',
            short: 'a',
            long: 'append-mode',
            action: 'store_true',
            description: "Append supplied emojis to the sticker's existing emoji list.",
          },
          {
            name: 'theme',
            short: 't',
            long: 'theme',
            type: 'string',
            description: 'Select or create a themed sticker pack volume.',
          },
          {
            name: 'duplicate',
            short: 'd',
            long: 'duplicate',
            aliases: ['-duplicate'],
            action: 'store_true',
            description: 'Allow adding a duplicate sticker.',
          },
          {
            name: 'show',
            short: 's',
            long: 'show',
            aliases: ['-show', '-send', '--send'],
            action: 'store_true',
            description: 'Send the matching sticker from the pack after processing.',
          },
        ],
        handler: async (ctx: PluginContext) => {
          const restricted = isRestrictedContext(ctx);
          const reply = await ctx.getReply();
          if (!reply) {
            if (restricted) {
              await sendResultFeedback(ctx, ctx.message, '👎', 'Fail');
              return;
            }
            await ctx.respond(
              'Reply to a sticker, image, GIF, or video to kang it.',
            );
            return;
          }

          const classified = classifyMessageMedia(reply);
          if (!classified) {
            if (restricted) {
              await sendResultFeedback(ctx, ctx.message, '👎', 'Fail');
              return;
            }
            await ctx.respond(
              'Unsupported media. Reply to a sticker, image, GIF, or video.',
            );
            return;
          }

          const appendMode = ctx.options.getBoolean('append_mode', false);
          const theme = ctx.options.getString('theme') ?? null;
          const allowDuplicates =
            ctx.options.getBoolean('duplicate', false) ||
            Boolean(ctx.config.kangIgnoreDuplicates);
          const showSticker =
            ctx.options.getBoolean('show', false) ||
            Boolean(ctx.config.kangAlwaysShow);
          const { packRef, emojiText } = parseKangPositional(
            ctx.options.positional,
            Boolean(theme),
          );

          if (!(await ctx.react('👨‍💻'))) {
            await ctx.react('👀');
          }

          const store = ctx.engine.stores.stickerIndex;
          const me = await ctx.client.getMe();
          let target: PackTarget | null = null;

          if (theme) {
            try {
              target = await resolveThemedTarget(
                ctx.client,
                store,
                me,
                ctx.config,
                theme,
                'normal',
              );
            } catch (err) {
              const name = err instanceof Error ? err.name : 'Error';
              if (restricted) {
                ctx.log('WARNING', `[KANG] Couldn't resolve theme "${theme}": ${name}`);
                await sendResultFeedback(ctx, ctx.message, '👎', 'Fail');
                return;
              }
              await ctx.client.replyText(
                ctx.message,
                `Couldn't resolve theme \`${theme}\`: ${name}`,
                { parseMode: 'markdown' },
              );
              return;
            }
          } else if (packRef) {
            try {
              target = await resolvePackReference(ctx.client, store, me, packRef);
            } catch {
              target = null;
            }
            if (!target) {
              if (restricted) {
                ctx.log('WARNING', `[KANG] Couldn't find pack matching "${packRef}"`);
                await sendResultFeedback(ctx, ctx.message, '👎', 'Fail');
                return;
              }
              await ctx.client.replyText(
                ctx.message,
                `Couldn't find a pack matching \`${packRef}\`. Use \`-t ${packRef}\` to select or create a themed pack.`,
                { parseMode: 'markdown' },
              );
              return;
            }
          }

          const userEmojis = extractEmojis(emojiText);
          if (userEmojis.length === 0) {
            if (emojiText.trim()) {
              if (restricted) {
                await sendResultFeedback(ctx, ctx.message, '👎', 'Fail');
                return;
              }
              await ctx.client.replyText(
                ctx.message,
                'no emoji huh, its fine but not recommended. try again',
              );
              return;
            }
            enqueueKang({
              ctx,
              mediaMessage: reply,
              emojiStr: null,
              commandMessage: ctx.message,
              target,
              showSticker,
              allowDuplicates,
            });
            return;
          }

          let finalEmojiStr: string;
          if (appendMode) {
            const stickerEmojis = extractEmojis(classified.emoji || '');
            const combined: string[] = [];
            for (const e of [...stickerEmojis, ...userEmojis]) {
              if (!combined.includes(e)) combined.push(e);
            }
            if (combined.length > MAX_EMOJI_COUNT) {
              if (restricted) {
                await sendResultFeedback(ctx, ctx.message, '👎', 'Fail');
                return;
              }
              await ctx.client.replyText(
                ctx.message,
                `Too many emojis (${combined.length}/${MAX_EMOJI_COUNT}). Sticker has ${stickerEmojis.length}, you added ${userEmojis.length}.`,
              );
              return;
            }
            finalEmojiStr = combined.join('');
          } else {
            if (userEmojis.length > MAX_EMOJI_COUNT) {
              if (restricted) {
                await sendResultFeedback(ctx, ctx.message, '👎', 'Fail');
                return;
              }
              await ctx.client.replyText(
                ctx.message,
                `Too many emojis (${userEmojis.length}/${MAX_EMOJI_COUNT}).`,
              );
              return;
            }
            finalEmojiStr = userEmojis.join('');
          }

          enqueueKang({
            ctx,
            mediaMessage: reply,
            emojiStr: finalEmojiStr,
            commandMessage: ctx.message,
            target,
            showSticker,
            allowDuplicates,
          });
        },
      },

      {
        trigger: 'packs',
        aliases: ['mypacks'],
        description:
          'List your owned sticker packs with paging, show pack counts, or search public packs.',
        usage: '[page] [-c] [-e] [-a] [-n] [-s] | search <keyword>',
        examples: [
          { command: '.packs', description: 'List your sticker packs (page 1).' },
          { command: '.packs -c', description: 'Show owned and overall pack counts.' },
          { command: '.packs -e', description: 'Filter to custom emoji packs.' },
          { command: '.packs search cats', description: 'Search all public packs.' },
        ],
        ownerOnly: true,
        options: [
          {
            name: 'count',
            short: 'c',
            long: 'count',
            aliases: ['-count'],
            action: 'store_true',
            description: 'Show owned and overall pack counts.',
          },
          {
            name: 'emoji',
            short: 'e',
            long: 'emoji',
            aliases: ['-emoji'],
            action: 'store_true',
            description: 'Filter to emoji packs.',
          },
          {
            name: 'animated',
            short: 'a',
            long: 'animated',
            aliases: ['-animated'],
            action: 'store_true',
            description: 'Include animated and video packs.',
          },
          {
            name: 'normal',
            short: 'n',
            long: 'normal',
            aliases: ['-normal'],
            action: 'store_true',
            description: 'Include static and mixed packs.',
          },
          {
            name: 'sticker',
            short: 's',
            long: 'sticker',
            aliases: ['-sticker'],
            action: 'store_true',
            description: 'Include regular sticker packs.',
          },
        ],
        handler: async (ctx: PluginContext) => {
          const tokens = [...ctx.options.positional];
          if (
            tokens.length > 0 &&
            (tokens[0].toLowerCase() === 'search' ||
              tokens[0].toLowerCase() === 'find')
          ) {
            await handlePacksSearch(ctx, tokens.slice(1).join(' '));
            return;
          }

          const countOnly = ctx.options.getBoolean('count', false);
          const selectedTypes = new Set<PackVisualType>();
          if (ctx.options.getBoolean('emoji', false)) selectedTypes.add('emoji');
          if (ctx.options.getBoolean('animated', false)) {
            selectedTypes.add('animated');
            selectedTypes.add('mixed');
          }
          if (ctx.options.getBoolean('normal', false)) {
            selectedTypes.add('normal');
            selectedTypes.add('mixed');
          }
          if (ctx.options.getBoolean('sticker', false)) {
            selectedTypes.add('normal');
            selectedTypes.add('animated');
            selectedTypes.add('mixed');
          }

          let page = 1;
          let pageSet = false;
          for (const token of tokens) {
            if (/^\d+$/.test(token) && !pageSet) {
              page = Number.parseInt(token, 10);
              pageSet = true;
            } else {
              const p = escapeHtml(ctx.matchedPrefix);
              await ctx.respond(
                `Usage: <code>${p}packs [page] [-c] [-e] [-a] [-n] [-s]</code> or ` +
                  `<code>${p}packs search &lt;keyword&gt;</code>`,
                { parseMode: 'html' },
              );
              return;
            }
          }

          try {
            const allOwned = await fetchAllOwnedPacks(ctx.client, true);
            const creatorOwned = allOwned.filter((p) => p.creator);
            const installed = await fetchInstalledPackTypes(ctx.client);
            const archivedPacks = await fetchArchivedPacks(ctx.client);

            const archivedById = new Map(archivedPacks.map((p) => [p.id, p]));
            const installedById = new Map(installed.map((p) => [p.id, p]));

            const ownedActive: OwnedPackInfo[] = [];
            const ownedArchived: OwnedPackInfo[] = [];
            for (const pack of creatorOwned) {
              if (archivedById.has(pack.id) || pack.isArchived) {
                ownedArchived.push({ ...pack, isArchived: true });
              } else if (installedById.has(pack.id) || !pack.isArchived) {
                ownedActive.push({ ...pack, isArchived: false });
              }
            }
            const ownedCombined = [...ownedActive, ...ownedArchived].sort(
              comparePacks,
            );
            const ownedCounts = countByPackType(ownedCombined);
            const ownedArchivedCounts = countByPackType(ownedArchived);

            const overallActive = installed.filter((p) => !archivedById.has(p.id));
            const overallTotalMap = new Map<string, { type: PackVisualType }>();
            for (const p of overallActive) overallTotalMap.set(p.id, p);
            for (const p of archivedPacks) overallTotalMap.set(p.id, p);
            const overallTotalList = Array.from(overallTotalMap.values());

            if (countOnly) {
              await ctx.respond(
                '<b>Sticker pack counts</b>\n\n' +
                  '<b>Owned ✨</b>\n' +
                  '<blockquote>' +
                  `Total: ${ownedCombined.length} (${formatPackTypeCounts(ownedCounts)})\n` +
                  `Active: ${ownedActive.length}\n` +
                  `🗃️ Archived: ${ownedArchived.length} (${formatPackTypeCounts(ownedArchivedCounts)})` +
                  '</blockquote>\n\n' +
                  '<b>Overall 🌐</b>\n' +
                  '<blockquote>' +
                  `Total: ${overallTotalList.length} (${formatPackTypeCounts(countByPackType(overallTotalList))})\n` +
                  `Active: ${overallActive.length}\n` +
                  `🗃️ Archived: ${archivedPacks.length} (${formatPackTypeCounts(countByPackType(archivedPacks))})` +
                  '</blockquote>',
                { parseMode: 'html' },
              );
              return;
            }

            const hasFilter = selectedTypes.size > 0 && selectedTypes.size < 4;
            const filterSet = hasFilter
              ? selectedTypes
              : new Set<PackVisualType>(['normal', 'animated', 'mixed', 'emoji']);

            const filteredPacks = hasFilter
              ? ownedCombined.filter((p) => filterSet.has(p.type))
              : ownedCombined;

            if (filteredPacks.length === 0) {
              await ctx.respond('No sticker packs match that filter.', {
                parseMode: 'html',
              });
              return;
            }

            packIndexCache = ownedCombined;
            const totalPages = Math.max(
              1,
              Math.ceil(filteredPacks.length / PACKS_PAGE_SIZE),
            );
            if (page < 1 || page > totalPages) {
              await ctx.respond(
                `Page must be between 1 and ${totalPages}.`,
                { parseMode: 'html' },
              );
              return;
            }

            const start = (page - 1) * PACKS_PAGE_SIZE;
            const pagePacks = filteredPacks.slice(start, start + PACKS_PAGE_SIZE);
            const globalNumberById = new Map(
              ownedCombined.map((p, idx) => [p.id, idx + 1]),
            );

            const filterLabel = Array.from(filterSet).sort().join(', ');
            const lines = [
              `<b>Your sticker packs</b> · page ${page}/${totalPages} · ` +
                `${filteredPacks.length} shown · ${ownedCombined.length} owned · ` +
                `${ownedArchived.length} archived\n`,
              `Counts: 📄 ${ownedCounts.normal} static · 💿 ${ownedCounts.animated} animated · ` +
                `📺 ${ownedCounts.mixed} mixed · 🪎 ${ownedCounts.emoji} emoji` +
                `${hasFilter ? ` · filter: ${escapeHtml(filterLabel)}` : ''}\n`,
              '<blockquote>',
            ];

            for (const pack of pagePacks) {
              const num = globalNumberById.get(pack.id) ?? 0;
              const itemLabel = pack.type === 'emoji' ? 'emoji' : 'stickers';
              const url = `${STICKER_PACK_URL_PREFIX}${pack.shortName}`;
              lines.push(
                `${num}. <a href="${escapeHtml(url)}">${escapeHtml(pack.title)}</a> ${pack.icon} ` +
                  `(${pack.count}/${pack.limit} ${itemLabel})${pack.isArchived ? ' 🗃️' : ''}\n` +
                  `    short: ${escapeHtml(pack.shortName)}\n` +
                  `    id: ${pack.id}  •  ${pack.count}/${pack.limit} ${itemLabel}\n`,
              );
            }
            lines.push('</blockquote>');

            const p = escapeHtml(ctx.matchedPrefix);
            const nav: string[] = [];
            if (page > 1) {
              nav.push(`◀ <code>${p}packs ${page - 1}</code>`);
            }
            if (page < totalPages) {
              nav.push(`<code>${p}packs ${page + 1}</code> ▶`);
            }
            if (nav.length > 0) {
              lines.push(nav.join('  ·  '));
            }
            lines.push(
              `Search public packs with <code>${p}packs search &lt;keyword&gt;</code>. ` +
                `Use <code>${p}kang &lt;number|shortname|id&gt;</code> for an existing pack, ` +
                `or <code>${p}kang -t &lt;theme&gt;</code> to select or create a themed pack.`,
            );

            await ctx.respond(lines.join('\n'), {
              parseMode: 'html',
              disableWebPreview: true,
            });
          } catch (err) {
            const name = err instanceof Error ? err.name : 'Error';
            const msg = err instanceof Error ? err.message : String(err);
            await ctx.respond(`❌ Failed to fetch packs: ${name}: ${msg}`);
          }
        },
      },

      {
        trigger: 'sticker',
        description: 'Convert replied photo, GIF, or video into a standalone sticker.',
        usage: '(reply to media)',
        examples: [
          { command: '.sticker', description: 'Convert replied media into a sticker.' },
        ],
        ownerOnly: true,
        handler: async (ctx: PluginContext) => {
          const restricted = isRestrictedContext(ctx);
          const reply = await ctx.getReply();
          if (!reply) {
            if (restricted) {
              await sendResultFeedback(ctx, ctx.message, '👎', 'Fail');
              return;
            }
            await ctx.respond(
              'Reply to a sticker, image, GIF, or video with `.sticker`.',
              { parseMode: 'markdown' },
            );
            return;
          }
          const classified = classifyMessageMedia(reply);
          if (!classified) {
            if (restricted) {
              await sendResultFeedback(ctx, ctx.message, '👎', 'Fail');
              return;
            }
            await ctx.respond(
              'Unsupported media. Reply to a sticker, image, GIF, or video.',
            );
            return;
          }

          const cmdStartMs = Date.now();
          if (!(await ctx.react('👨‍💻'))) {
            await ctx.react('👀');
          }

          try {
            if (classified.kind === 'sticker' && classified.sticker) {
              await ctx.client.sendSticker(ctx.chatId, classified.sticker.fileId, {
                replyTo: reply.id,
              });
              if (restricted) {
                await ctx.react('👍', ctx.message).catch(() => false);
              } else {
                await sendResultFeedback(ctx, ctx.message, '👍', 'Done');
              }
              ctx.log(
                'INFO',
                `[STICKER] .sticker finished: resent sticker in ${formatElapsedSec(cmdStartMs)}`,
              );
              return;
            }

            if (!ctx.native.media.isAvailable) {
              if (restricted) {
                await sendResultFeedback(ctx, ctx.message, '💔', 'Fail');
                return;
              }
              await sendResultFeedback(ctx, ctx.message, '💔', 'Unavailable');
              await ctx.respond(
                '❌ Native Android media/FFmpeg bridge is unavailable on this device.',
              );
              return;
            }

            await withTempDir('nekoub-sticker-', async (dirPath, fs) => {
              const srcPath = fs.joinPath(dirPath, 'source');
              const dlStartMs = Date.now();
              const downloaded = await ctx.client.downloadToFile(
                classified.location,
                srcPath,
              );
              const dlBytes = classified.fileSize ?? (await fs.fileSize(downloaded).catch(() => 0));
              ctx.log(
                'INFO',
                `[STICKER] .sticker downloaded ${classified.kind} (${formatSizeKb(dlBytes)} in ${formatElapsedSec(dlStartMs)})`,
              );

              const isVideo = classified.kind === 'video';
              const outPath = fs.joinPath(
                dirPath,
                isVideo ? 'sticker.webm' : 'sticker.webp',
              );
              const convStartMs = Date.now();
              const converted = isVideo
                ? await ctx.native.media.videoToSticker(downloaded, outPath, {
                    maxSide: STICKER_SIDE,
                    fps: VIDEO_FPS,
                    maxSeconds: VIDEO_MAX_SECONDS,
                    maxBytes: VIDEO_MAX_BYTES,
                    initialBitrateKbps: VIDEO_BITRATE_KBPS,
                  })
                : await ctx.native.media.imageToSticker(downloaded, outPath, {
                    maxSide: STICKER_SIDE,
                    maxBytes: STATIC_MAX_BYTES,
                    qualities: STATIC_QUALITY_LADDER,
                  });
              const bytes = await fs.readBytes(converted.path || outPath);
              const dims =
                converted.width && converted.height
                  ? `${converted.width}x${converted.height}`
                  : `${STICKER_SIDE}px`;
              const metric =
                converted.qualityOrBitrate != null
                  ? isVideo
                    ? ` @ ${converted.qualityOrBitrate}k`
                    : ` q=${converted.qualityOrBitrate}`
                  : '';
              ctx.log(
                'INFO',
                `[STICKER] .sticker ${isVideo ? 'FFmpeg videoToSticker' : 'Bitmap imageToSticker'} ${dims} (${formatSizeKb(bytes.byteLength)}${metric} in ${formatElapsedSec(convStartMs)})`,
              );

              const fileName = isVideo ? 'sticker.webm' : 'sticker.webp';
              const fileMime = isVideo ? 'video/webm' : 'image/webp';
              const sendStartMs = Date.now();
              const uploaded = await ctx.client.uploadFile({
                file: bytes,
                fileName,
                fileMime,
              });
              const stickerMedia: InputMediaLike = {
                type: 'sticker',
                file: uploaded,
                fileName,
                fileMime,
                isAnimated: false,
              };
              await ctx.client.sendSticker(ctx.chatId, stickerMedia, {
                replyTo: reply.id,
              });
              ctx.log(
                'INFO',
                `[STICKER] .sticker uploaded & sent ${fileMime} in ${formatElapsedSec(sendStartMs)}`,
              );
            });

            if (restricted) {
              await ctx.react('👍', ctx.message).catch(() => false);
            } else {
              await sendResultFeedback(ctx, ctx.message, '👍', 'Done');
            }
            ctx.log(
              'INFO',
              `[STICKER] .sticker finished in ${formatElapsedSec(cmdStartMs)}`,
            );
          } catch (err) {
            const name = err instanceof Error ? err.name : 'Error';
            const msg = err instanceof Error ? err.message : String(err);
            ctx.log(
              'ERROR',
              `[STICKER] .sticker failed after ${formatElapsedSec(cmdStartMs)}: ${msg}`,
            );
            if (restricted) {
              await sendResultFeedback(ctx, ctx.message, '💔', 'Fail');
              return;
            }
            await ctx.react('💔', ctx.message).catch(() => false);
            await ctx.respond(`Could not create sticker: ${name}: ${msg}`);
          }
        },
      },

      {
        trigger: 'stickerdebug',
        description: 'Export replied sticker and pack metadata as a JSON file.',
        usage: '(reply to a sticker)',
        examples: [
          { command: '.stickerdebug', description: 'Export metadata for the replied sticker.' },
        ],
        ownerOnly: true,
        handler: async (ctx: PluginContext) => {
          const reply = await ctx.getReply();
          if (!reply || reply.media?.type !== 'sticker') {
            await ctx.respond('Reply to a sticker with `.stickerdebug`.', {
              parseMode: 'markdown',
            });
            return;
          }

          const sticker = reply.media;
          const inputSet = sticker.inputStickerSet;
          if (!inputSet) {
            await ctx.respond(
              'The replied sticker is not associated with a sticker pack.',
            );
            return;
          }

          try {
            const stickerSet = await ctx.client.getStickerSet(inputSet);
            const payload = safeJsonSerialize({
              replied_msg: reply.raw,
              replied_sticker: sticker.raw,
              response_stickerset: stickerSet.full ?? stickerSet.brief,
            });
            const bytes = new TextEncoder().encode(payload);
            const safeName = slugify(stickerSet.shortName) || 'pack';
            await ctx.client.sendDocument(ctx.chatId, {
              file: bytes,
              fileName: `sticker-debug-${safeName}.json`,
              fileMime: 'application/json',
              replyTo: ctx.message.id,
            });
            await ctx.delete();
          } catch (err) {
            const name = err instanceof Error ? err.name : 'Error';
            const msg = err instanceof Error ? err.message : String(err);
            await ctx.respond(
              `Could not fetch sticker pack data: ${name}: ${msg}`,
            );
          }
        },
      },

      {
        trigger: 'start_sticker_monitor',
        description:
          'Auto-kang every sticker you send in this chat into your automatic pack.',
        examples: [
          { command: '.start_sticker_monitor', description: 'Enable monitor in current chat.' },
        ],
        ownerOnly: true,
        handler: async (ctx: PluginContext) => {
          monitoringChats.add(ctx.chatId);
          await ctx.respond(
            `Started sticker monitor in this chat (${ctx.chatId})`,
          );
        },
      },

      {
        trigger: 'stop_sticker_monitor',
        description: 'Stop sticker monitoring in all chats.',
        examples: [
          { command: '.stop_sticker_monitor', description: 'Disable monitor everywhere.' },
        ],
        ownerOnly: true,
        handler: async (ctx: PluginContext) => {
          monitoringChats.clear();
          await ctx.respond('Stopped sticker monitor in all chats');
        },
      },
    ],
  };
}
