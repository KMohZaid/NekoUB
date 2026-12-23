import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  NekoClient,
  NekoConfig,
  PluginContext,
  StickerIndexStore,
  StickerItemRecord,
  StickerPackRecord,
  TelegramUserProfile,
} from '../../src/engine/types';
import { DEFAULT_NEKO_CONFIG } from '../../src/engine/types';
import type { INekoNativeBridge } from '../../src/native/types';
import {
  MAX_STICKER_SHORT_NAME_LENGTH,
  buildDefaultPackNames,
  buildThemedPackNames,
  comparePacks,
  compileVolumeShortNameRegex,
  createStickerPlugin,
  extractEmojis,
  limitPackShortName,
  parseKangPositional,
  parseVolumeFromTitle,
  slugify,
} from '../../src/plugins/media-stickers/sticker';
import {
  setTempFsAdapter,
  type TempFsAdapter,
} from '../../src/plugins/media-stickers/temp-fs';
import { hammingDistance64 } from '../../src/utils/phash';

const SAMPLE_USER: TelegramUserProfile = {
  id: 123456789,
  firstName: 'Neko',
  lastName: 'Chan',
  displayName: 'Neko Chan',
  username: 'neko_dev',
  phoneNumber: null,
  isBot: false,
  isPremium: true,
  isVerified: false,
  dcId: 5,
  hasPhoto: false,
};

function createInMemoryTempFs(): TempFsAdapter {
  const files = new Map<string, Uint8Array>();
  let seq = 0;
  return {
    async createTempDir(prefix: string) {
      return `/mem/${prefix}${++seq}`;
    },
    joinPath(dir: string, ...segments: string[]) {
      return [dir, ...segments].join('/').replace(/\/+/g, '/');
    },
    async writeBytes(path: string, data: Uint8Array) {
      files.set(path, new Uint8Array(data));
    },
    async writeText(path: string, text: string) {
      files.set(path, new TextEncoder().encode(text));
    },
    async readBytes(path: string) {
      return files.get(path) ?? new Uint8Array([1, 2, 3, 4]);
    },
    async fileSize(path: string) {
      return files.get(path)?.byteLength ?? 4;
    },
    async remove(targetPath: string) {
      for (const k of Array.from(files.keys())) {
        if (k === targetPath || k.startsWith(`${targetPath}/`)) {
          files.delete(k);
        }
      }
    },
  };
}

function createInMemoryStickerIndexStore(): StickerIndexStore {
  const meta = new Map<string, string>();
  const kv = new Map<string, unknown>();
  const packs = new Map<string, StickerPackRecord>();
  const itemsByPack = new Map<string, StickerItemRecord[]>();

  return {
    async getMetadata(k) {
      return meta.get(k) ?? null;
    },
    async setMetadata(k, v) {
      meta.set(k, v);
    },
    async getKv<T>(k: string) {
      return (kv.get(k) as T | undefined) ?? null;
    },
    async setKv(k, v) {
      kv.set(k, v);
    },
    async getPack(id) {
      return packs.get(id) ?? null;
    },
    async getPackByShortName(shortName) {
      for (const p of packs.values()) {
        if (p.shortName === shortName) return p;
      }
      return null;
    },
    async listPacks() {
      return Array.from(packs.values());
    },
    async upsertPack(pack) {
      packs.set(pack.packId, pack);
    },
    async deletePack(packId) {
      packs.delete(packId);
      itemsByPack.delete(packId);
    },
    async getPackItems(packId) {
      return itemsByPack.get(packId) ?? [];
    },
    async replacePackItems(packId, items) {
      itemsByPack.set(packId, [...items]);
    },
    async upsertStickerItem(item) {
      const list = itemsByPack.get(item.packId) ?? [];
      const idx = list.findIndex((i) => i.documentId === item.documentId);
      if (idx >= 0) list[idx] = item;
      else list.push(item);
      itemsByPack.set(item.packId, list);
    },
    async findDuplicateByUniqueId(packIds, uniqueId) {
      for (const packId of packIds) {
        const pack = packs.get(packId);
        if (!pack) continue;
        const found = (itemsByPack.get(packId) ?? []).find(
          (i) => i.fileUniqueId === uniqueId,
        );
        if (found) {
          return {
            packId,
            shortName: pack.shortName,
            documentId: found.documentId,
            matchKind: 'unique_id',
          };
        }
      }
      return null;
    },
    async findDuplicateBySha256(packIds, sha256Hex) {
      for (const packId of packIds) {
        const pack = packs.get(packId);
        if (!pack || pack.isArchived) continue;
        const found = (itemsByPack.get(packId) ?? []).find(
          (i) =>
            i.verified &&
            i.fingerprintKind === 'sha256' &&
            i.fingerprint === sha256Hex,
        );
        if (found) {
          return {
            packId,
            shortName: pack.shortName,
            documentId: found.documentId,
            matchKind: 'sha256',
          };
        }
      }
      return null;
    },
    async findDuplicateByPhash64(packIds, phashHex, maxHamming = 4) {
      for (const packId of packIds) {
        const pack = packs.get(packId);
        if (!pack || pack.isArchived) continue;
        for (const item of itemsByPack.get(packId) ?? []) {
          if (
            item.verified &&
            item.fingerprintKind === 'phash64' &&
            item.fingerprint
          ) {
            const dist = hammingDistance64(item.fingerprint, phashHex);
            if (dist <= maxHamming) {
              return {
                packId,
                shortName: pack.shortName,
                documentId: item.documentId,
                matchKind: 'phash64',
                distance: dist,
              };
            }
          }
        }
      }
      return null;
    },
    async clearAll() {
      meta.clear();
      packs.clear();
      itemsByPack.clear();
    },
  };
}

describe('sticker pack naming, rollover helpers & parsing', () => {
  it('builds default auto pack names using @username (fixing Python missing base bug)', () => {
    const res = buildDefaultPackNames(SAMPLE_USER, 1);
    expect(res.title).toBe("@neko_dev's Pack Vol. 1");
    expect(res.shortName).toBe('a123456789_vol1');
    expect(res.shortName.length).toBeLessThanOrEqual(
      MAX_STICKER_SHORT_NAME_LENGTH,
    );

    const emojiPack = buildDefaultPackNames(SAMPLE_USER, 2, undefined, 'emoji');
    expect(emojiPack.title).toBe("@neko_dev's Pack Vol. 2 Emojis");
  });

  it('falls back to full name when username is null and respects stickersetBase override', () => {
    const noUsername = { ...SAMPLE_USER, username: null };
    expect(buildDefaultPackNames(noUsername, 1).title).toBe(
      "Neko Chan's Pack Vol. 1",
    );
    expect(
      buildDefaultPackNames(noUsername, 3, {
        stickersetBase: 'Nyaa',
        stickersetNameFormat: '',
        stickersetTitleFormat: '',
      }).title,
    ).toBe("Nyaa's Pack Vol. 3");
  });

  it('applies valid custom naming templates and falls back on missing required fields', () => {
    const custom = buildDefaultPackNames(SAMPLE_USER, 4, {
      stickersetBase: '',
      stickersetNameFormat: 'neko_{username}_v{index}',
      stickersetTitleFormat: '{base} Custom #{index}',
    });
    expect(custom.shortName).toBe('neko_neko_dev_v4');
    expect(custom.title).toBe('@neko_dev Custom #4');

    // Missing {index} -> falls back to default format
    const invalid = buildDefaultPackNames(SAMPLE_USER, 4, {
      stickersetBase: '',
      stickersetNameFormat: 'static_without_index',
      stickersetTitleFormat: 'Static Title',
    });
    expect(invalid.shortName).toBe('a123456789_vol4');
    expect(invalid.title).toBe("@neko_dev's Pack Vol. 4");
  });

  it('enforces the 62-character short-name cap and strips trailing underscores', () => {
    const longSuffix = 'super_long_theme_name_'.repeat(5);
    const themed = buildThemedPackNames(SAMPLE_USER, longSuffix, 12);
    expect(themed.shortName.length).toBeLessThanOrEqual(
      MAX_STICKER_SHORT_NAME_LENGTH,
    );
    expect(themed.shortName.endsWith('_')).toBe(false);
    expect(limitPackShortName(`${'a'.repeat(61)}___`)).toBe('a'.repeat(61));
  });

  it('builds themed pack names with custom {suffix}/{index} templates', () => {
    const themed = buildThemedPackNames(SAMPLE_USER, 'Anime Cats!', 2, {
      stickersetBase: '',
      themedStickersetShortname: 'pack_{suffix}_{index}',
      themedStickersetDisplayName: '{base} [{suffix}] #{index}',
    });
    expect(themed.shortName).toBe('pack_anime_cats_2');
    expect(themed.title).toBe('@neko_dev [Anime Cats!] #2');
    expect(slugify('Anime Cats! 🐱')).toBe('anime_cats');
  });

  it('matches themed and auto volume regexes and sorts packs (symbols -> digits -> alpha)', () => {
    expect(parseVolumeFromTitle('@neko_dev anime', '@neko_dev anime')).toBe(1);
    expect(
      parseVolumeFromTitle('@neko_dev anime Vol3', '@neko_dev anime'),
    ).toBe(3);

    const re = compileVolumeShortNameRegex(
      (v) => buildDefaultPackNames(SAMPLE_USER, v).shortName,
    );
    expect(re.exec('a123456789_vol7')?.[1]).toBe('7');
    expect(re.exec('other_pack_vol7')).toBeNull();

    const sorted = [
      { title: 'Zebra' },
      { title: '123 Numbers' },
      { title: '@AtPack' },
      { title: 'alpha' },
    ].sort(comparePacks);
    expect(sorted.map((p) => p.title)).toEqual([
      '@AtPack',
      '123 Numbers',
      'alpha',
      'Zebra',
    ]);
  });

  it('extracts deduplicated Unicode emojis and separates pack refs from emojis', () => {
    expect(extractEmojis('🐱🔥🐱🇺🇸')).toEqual(['🐱', '🔥', '🇺🇸']);
    expect(parseKangPositional(['mypack', '🐱', '✨'], false)).toEqual({
      packRef: 'mypack',
      emojiText: '🐱 ✨',
    });
    expect(parseKangPositional(['🐱', '✨'], false)).toEqual({
      packRef: null,
      emojiText: '🐱 ✨',
    });
    expect(parseKangPositional(['notapack', '🐱'], true)).toEqual({
      packRef: null,
      emojiText: 'notapack 🐱',
    });
  });
});

describe('StickerPlugin end-to-end kang, rollover & dedupe flows', () => {
  beforeEach(() => {
    setTempFsAdapter(createInMemoryTempFs());
  });

  afterEach(() => {
    setTempFsAdapter(null);
  });

  it('converts replied image -> 512px WebP, rolls over on full pack, and detects phash duplicate', async () => {
    const store = createInMemoryStickerIndexStore();
    const reactions: string[] = [];
    const createdPacks: string[] = [];
    const addedToPacks: string[] = [];

    const makeMockSet = (shortName: string, idNum: number, count: number) => ({
      brief: {
        _: 'stickerSet',
        id: { toString: () => String(idNum) },
        accessHash: { toString: () => '999' },
        title: `Pack ${shortName}`,
        shortName,
        count,
        emojis: false,
        archived: false,
        creator: true,
      },
      isFull: true,
      shortName,
      title: `Pack ${shortName}`,
      count,
      type: 'sticker',
      isArchived: false,
      isCreator: true,
      stickers: Array.from({ length: count }, (_, idx) => ({
        alt: '🐱',
        emoji: '🐱',
        sticker: {
          raw: { id: { toString: () => String(idNum * 1000 + idx) } },
          fileId: `fid_${shortName}_${idx}`,
          uniqueFileId: `uid_${shortName}_${idx}`,
          mimeType: 'image/webp',
          fileSize: 4,
          sourceType: 'static',
          stickerType: 'sticker',
          emoji: '🐱',
        },
      })),
    });

    let vol1Count = 120;
    const client = {
      isConnected: true,
      getMe: vi.fn().mockResolvedValue(SAMPLE_USER),
      downloadToFile: vi.fn().mockImplementation(async (_loc, dest) => dest),
      uploadFile: vi.fn().mockResolvedValue({
        inputFile: { _: 'inputFile', id: 1, parts: 1, name: 'sticker.webp', md5Checksum: '' },
        size: 4,
        mime: 'image/webp',
      }),
      getMyStickerSets: vi.fn().mockResolvedValue({
        _: 'messages.myStickers',
        count: 1,
        sets: [
          {
            _: 'stickerSetNoCovered',
            set: makeMockSet('a123456789_vol1', 10, vol1Count).brief,
          },
        ],
      }),
      getStickerSet: vi.fn().mockImplementation(async (name: string) => {
        if (name === 'a123456789_vol1') {
          return makeMockSet('a123456789_vol1', 10, vol1Count);
        }
        if (name === 'a123456789_vol2' && createdPacks.includes('a123456789_vol2')) {
          return makeMockSet('a123456789_vol2', 20, 1);
        }
        throw new Error('STICKERSET_INVALID');
      }),
      checkStickerShortName: vi.fn().mockResolvedValue(true),
      createStickerSet: vi.fn().mockImplementation(async (params: { shortName: string }) => {
        createdPacks.push(params.shortName);
        return makeMockSet(params.shortName, 20, 1);
      }),
      addStickerToSet: vi.fn().mockImplementation(async (name: string) => {
        addedToPacks.push(name);
        throw new Error('STICKERPACK_STICKERS_TOO_MUCH');
      }),
      sendReaction: vi.fn().mockImplementation(async (_chat, _id, emoji) => {
        reactions.push(String(emoji));
        return null;
      }),
      replyText: vi.fn().mockResolvedValue({}),
      sendText: vi.fn().mockResolvedValue({}),
    } as unknown as NekoClient;

    const native = {
      media: {
        isAvailable: true,
        imageToSticker: vi.fn().mockImplementation(async (_src, dst) => ({
          path: dst,
          width: 512,
          height: 512,
          bytes: 4,
          qualityOrBitrate: 90,
        })),
        computePhash64: vi.fn().mockResolvedValue('00ff00ff00ff00ff'),
        extractGrayscale32x32: vi.fn(),
        videoToSticker: vi.fn(),
        runFFmpeg: vi.fn(),
        probeMedia: vi.fn(),
        extractVoiceMetadata: vi.fn(),
        audioToVoiceNote: vi.fn(),
      },
      shell: { isAvailable: false, exec: vi.fn(), kill: vi.fn(), killAll: vi.fn() },
      foregroundService: {
        isAvailable: false,
        start: vi.fn(),
        stop: vi.fn(),
        isRunning: vi.fn(),
        updateNotification: vi.fn(),
        isBatteryOptimizationIgnored: vi.fn(),
        requestBatteryOptimizationExemption: vi.fn(),
        acquireCommandWakeLock: vi.fn().mockResolvedValue(undefined),
        releaseCommandWakeLock: vi.fn().mockResolvedValue(undefined),
        onServiceAction: vi.fn().mockReturnValue(() => {}),
      },
    } as unknown as INekoNativeBridge;

    const config: NekoConfig = { ...DEFAULT_NEKO_CONFIG };
    const plugin = createStickerPlugin();
    plugin.onEnable?.({
      engine: { stores: { stickerIndex: store } } as never,
      client,
      botClient: null,
      config,
      native,
      log: vi.fn(),
    });

    // Seed vol1 with 1 item that has a DIFFERENT hash so first kang isn't a duplicate,
    // and vol1Count = 120 so auto-pack skips full vol1 and creates vol2!
    vol1Count = 1;
    await store.upsertPack({
      packId: '10',
      shortName: 'a123456789_vol1',
      isEmoji: false,
      isArchived: false,
      updatedAt: Date.now() / 1000,
    });
    await store.replacePackItems('10', [
      {
        packId: '10',
        documentId: '10000',
        fileUniqueId: 'other_uid',
        mimeType: 'image/webp',
        size: 4,
        isVideo: false,
        fingerprintKind: 'phash64',
        fingerprint: 'ffffffffffffffff',
        verified: true,
      },
    ]);

    const replyMessage = {
      id: 42,
      chat: { id: 100 },
      media: { type: 'photo', fileSize: 4, uniqueFileId: 'photo_1' },
      raw: {},
    };

    const makeCtx = (duplicateFlag: boolean): PluginContext =>
      ({
        client,
        botClient: null,
        engine: { stores: { stickerIndex: store } },
        message: { id: 43, chat: { id: 100 }, raw: {} },
        chatId: 100,
        senderId: SAMPLE_USER.id,
        trigger: 'kang',
        matchedPrefix: '.',
        rawText: duplicateFlag ? '.kang -d 🐱' : '.kang 🐱',
        argsText: duplicateFlag ? '-d 🐱' : '🐱',
        options: {
          values: { duplicate: duplicateFlag },
          positional: ['🐱'],
          rawTail: '🐱',
          getString: () => undefined,
          getNumber: () => undefined,
          getBoolean: (name: string, fb = false) =>
            name === 'duplicate' ? duplicateFlag : fb,
          getArray: () => [],
        },
        actorIsOwner: true,
        accessRoute: 'owner',
        config,
        native,
        getConfig: (k: keyof NekoConfig) => config[k],
        send: vi.fn().mockResolvedValue([]),
        edit: vi.fn(),
        respond: vi.fn().mockResolvedValue([]),
        delete: vi.fn(),
        react: vi.fn().mockImplementation(async (emoji: string) => {
          reactions.push(emoji);
          return true;
        }),
        reactOrSend: vi.fn(),
        reactOrEdit: vi.fn(),
        getReply: vi.fn().mockResolvedValue(replyMessage),
        log: vi.fn(),
      }) as unknown as PluginContext;

    const kangCmd = plugin.commands.find((c) => c.trigger === 'kang')!;

    // 1st kang: tries adding to vol1 -> STICKERPACK_STICKERS_TOO_MUCH -> rolls over & creates vol2!
    await kangCmd.handler(makeCtx(false));
    await new Promise((r) => setTimeout(r, 80));

    expect(native.media.imageToSticker).toHaveBeenCalledTimes(1);
    expect(addedToPacks).toEqual(['a123456789_vol1']);
    expect(createdPacks).toEqual(['a123456789_vol2']);
    expect(reactions).toContain('👨‍💻');
    expect(reactions).toContain('👍');

    // 2nd kang with same image phash -> detected as duplicate in vol2 -> reacts 🤬!
    reactions.length = 0;
    await kangCmd.handler(makeCtx(false));
    await new Promise((r) => setTimeout(r, 80));

    expect(reactions).toContain('🤬');

    plugin.onDisable?.();
  });
});
