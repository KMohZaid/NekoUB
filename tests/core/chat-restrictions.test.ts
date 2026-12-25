import type { Long, Message } from '@mtcute/core';
import { describe, expect, it, vi } from 'vitest';
import {
  RESTRICTED_CHAT_ALLOWED_COMMANDS,
  RESTRICTED_CHAT_IDS,
  buildTelegramChatDeepLinks,
  canRunCommandInChat,
  isChatRestricted,
  verifyRestrictedChatsPassphrase,
} from '../../src/engine/chat-restrictions';
import { hashPluginPassphrase } from '../../src/engine/plugin-lock';
import { PluginManager } from '../../src/engine/plugin-manager';
import {
  DEFAULT_NEKO_CONFIG,
  type AccessStore,
  type AutomationRule,
  type AutomationsStore,
  type INekoEngine,
  type NekoClient,
  type NekoConfig,
  type Plugin,
  type PluginHostContext,
} from '../../src/engine/types';
import type { INekoNativeBridge } from '../../src/native/types';
import { runSchedulerTick } from '../../src/plugins/productivity/automessages';
import { exportSettingsToJson, parseImportedSettingsJson } from '../../src/ui/constants/presets';

const RESTRICTED_CHAT_A = -1003346545393;
const RESTRICTED_CHAT_B = -1001030085238;
const ALL_RESTRICTED_CHATS = [RESTRICTED_CHAT_A, RESTRICTED_CHAT_B] as const;
const NORMAL_CHAT = -1009999999999;

function makeStubNative(): INekoNativeBridge {
  return {
    media: { isAvailable: false } as INekoNativeBridge['media'],
    shell: { isAvailable: false } as INekoNativeBridge['shell'],
    foregroundService: {
      isAvailable: false,
      acquireCommandWakeLock: vi.fn().mockResolvedValue(undefined),
      releaseCommandWakeLock: vi.fn().mockResolvedValue(undefined),
    } as unknown as INekoNativeBridge['foregroundService'],
  };
}

function makeFakeMessage(text: string, chatId: number, id = 100): Message {
  return {
    id,
    text,
    isOutgoing: true,
    isService: false,
    isScheduled: false,
    chat: { id: chatId, type: 'chat', title: 'Restricted Group' },
    sender: { id: 1, type: 'user', isBot: false },
  } as unknown as Message;
}

function makeMockClient() {
  return {
    selfId: 1,
    isConnected: true,
    isBotClient: false,
    sendText: vi.fn().mockResolvedValue({ id: 200 }),
    replyText: vi.fn().mockResolvedValue({ id: 201 }),
    editMessage: vi.fn().mockResolvedValue({ id: 100 }),
    sendReaction: vi.fn().mockResolvedValue(null),
    getReplyTo: vi.fn().mockResolvedValue(null),
    deleteMessages: vi.fn().mockResolvedValue(undefined),
  } as unknown as NekoClient & {
    sendText: ReturnType<typeof vi.fn>;
    replyText: ReturnType<typeof vi.fn>;
    editMessage: ReturnType<typeof vi.fn>;
    sendReaction: ReturnType<typeof vi.fn>;
    getReplyTo: ReturnType<typeof vi.fn>;
  };
}

function makeMockAccessStore(): AccessStore {
  return {
    isSudoer: vi.fn().mockResolvedValue(false),
    isShareUser: vi.fn().mockResolvedValue(false),
    hasGrant: vi.fn().mockResolvedValue(false),
    isIgnoredChat: vi.fn().mockResolvedValue(false),
  } as unknown as AccessStore;
}

describe('hardcoded chat restrictions policy', () => {
  it('hardcodes -1003346545393 and -1001030085238 and blocks every command (even todo, kang, sticker)', () => {
    expect(RESTRICTED_CHAT_IDS).toContain(RESTRICTED_CHAT_A);
    expect(RESTRICTED_CHAT_IDS).toContain(RESTRICTED_CHAT_B);
    expect([...RESTRICTED_CHAT_ALLOWED_COMMANDS]).toEqual([]);

    const lockedCfg: NekoConfig = { ...DEFAULT_NEKO_CONFIG, restrictedChatsUnlocked: false };
    expect(isChatRestricted(NORMAL_CHAT, lockedCfg)).toBe(false);

    for (const chatId of ALL_RESTRICTED_CHATS) {
      expect(isChatRestricted(chatId, lockedCfg)).toBe(true);
      expect(canRunCommandInChat(chatId, 'todo', lockedCfg)).toBe(false);
      expect(canRunCommandInChat(chatId, 'kang', lockedCfg)).toBe(false);
      expect(canRunCommandInChat(chatId, 'sticker', lockedCfg)).toBe(false);
      expect(canRunCommandInChat(chatId, 'ping', lockedCfg)).toBe(false);
      expect(canRunCommandInChat(chatId, 'help', lockedCfg)).toBe(false);
      expect(canRunCommandInChat(chatId, 'packs', lockedCfg)).toBe(false);
      expect(canRunCommandInChat(chatId, 'ai', lockedCfg)).toBe(false);
    }

    const unlockedCfg: NekoConfig = { ...DEFAULT_NEKO_CONFIG, restrictedChatsUnlocked: true };
    for (const chatId of ALL_RESTRICTED_CHATS) {
      expect(isChatRestricted(chatId, unlockedCfg)).toBe(false);
      expect(canRunCommandInChat(chatId, 'todo', unlockedCfg)).toBe(true);
      expect(canRunCommandInChat(chatId, 'ping', unlockedCfg)).toBe(true);
      expect(canRunCommandInChat(chatId, 'help', unlockedCfg)).toBe(true);
    }
  });

  it('verifies restricted chats passphrase with SHA-256', () => {
    const hash = hashPluginPassphrase('chat-unlock-secret');
    expect(verifyRestrictedChatsPassphrase('chat-unlock-secret', hash)).toBe(true);
    expect(verifyRestrictedChatsPassphrase('  chat-unlock-secret ', hash)).toBe(true);
    expect(verifyRestrictedChatsPassphrase('wrong-secret', hash)).toBe(false);
    expect(verifyRestrictedChatsPassphrase('chat-unlock-secret', '')).toBe(false);
  });

  it('builds Telegram deep links for both public usernames and private supergroup IDs', () => {
    expect(
      buildTelegramChatDeepLinks({ chatId: RESTRICTED_CHAT_B, username: '@ExampleGroup' }),
    ).toEqual({
      primary: 'tg://resolve?domain=ExampleGroup',
      fallback: 'https://t.me/ExampleGroup',
    });

    expect(
      buildTelegramChatDeepLinks({ chatId: RESTRICTED_CHAT_A, username: null }),
    ).toEqual({
      primary: 'tg://openmessage?chat_id=3346545393',
      fallback: 'https://t.me/c/3346545393/1',
    });

    expect(
      buildTelegramChatDeepLinks({ chatId: RESTRICTED_CHAT_B, username: null }),
    ).toEqual({
      primary: 'tg://openmessage?chat_id=1030085238',
      fallback: 'https://t.me/c/1030085238/1',
    });
  });

  it('never exports or imports restrictedChatsUnlocked in Settings JSON backups', () => {
    const unlockedCfg: NekoConfig = {
      ...DEFAULT_NEKO_CONFIG,
      restrictedChatsUnlocked: true,
      cachedRestrictedChats: [
        {
          chatId: RESTRICTED_CHAT_A,
          title: 'Test Group',
          username: 'testgroup',
          photoDataUri: 'data:image/jpeg;base64,abc',
          chatType: 'supergroup',
        },
      ],
    };

    const exported = exportSettingsToJson(unlockedCfg);
    expect(exported).not.toContain('restrictedChatsUnlocked');
    expect(exported).not.toContain('cachedRestrictedChats');
    expect(exported).not.toContain('usageNoticeAccepted');

    const tampered = JSON.stringify({
      format: 'nekoub-settings-v1',
      settings: {
        cmdPrefix: '.$',
        restrictedChatsUnlocked: true,
        usageNoticeAccepted: true,
      },
    });
    const parsed = parseImportedSettingsJson(tampered);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.patch.restrictedChatsUnlocked).toBeUndefined();
      expect(parsed.patch.usageNoticeAccepted).toBeUndefined();
    }
  });
});

describe('PluginManager enforcement in restricted chats', () => {
  it('blocks ALL commands (including todo/kang/sticker/invalid flags), listeners, and bot callbacks in both restricted chats while locked', async () => {
    const pingHandler = vi.fn();
    const todoHandler = vi.fn();
    const kangHandler = vi.fn();
    const stickerHandler = vi.fn();
    const listenerHandler = vi.fn();
    const callbackHandler = vi.fn();

    const testPlugin: Plugin = {
      id: 'test_restricted',
      category: 'Core',
      description: 'test',
      commands: [
        { trigger: 'ping', description: 'ping', handler: pingHandler },
        { trigger: 'todo', aliases: ['todoist'], description: 'todo', handler: todoHandler },
        {
          trigger: 'kang',
          description: 'kang',
          options: [{ name: 'show', short: 's', action: 'store_true' }],
          handler: kangHandler,
        },
        { trigger: 'sticker', description: 'sticker', handler: stickerHandler },
      ],
      messageListeners: [
        {
          id: 'auto-listener',
          handler: listenerHandler,
        },
      ],
      botCallbacks: [
        {
          id: 'cb',
          prefix: 'test:',
          handler: callbackHandler,
        },
      ],
    };

    let currentConfig: NekoConfig = {
      ...DEFAULT_NEKO_CONFIG,
      restrictedChatsUnlocked: false,
      enabledPlugins: { ...DEFAULT_NEKO_CONFIG.enabledPlugins, test_restricted: true },
    };

    const client = makeMockClient();
    const engine = {
      log: vi.fn(),
      stores: {
        access: makeMockAccessStore(),
        settings: { get: () => currentConfig },
      },
    } as unknown as INekoEngine;

    const pm = new PluginManager(engine, makeStubNative());
    pm.registerAll([testPlugin]);
    await pm.activateAll(client, client, currentConfig);

    // 1. Every command (including .todo, .kang, .sticker, .ping, invalid flags),
    //    every message listener, and every bot callback is ignored completely in both chats.
    for (const chatId of ALL_RESTRICTED_CHATS) {
      for (const cmdText of [
        '.ping',
        '.todo buy milk',
        '.kang',
        '.kang --unknown-flag',
        '.sticker',
      ]) {
        const dispatched = await pm.handleMessage(
          makeFakeMessage(cmdText, chatId),
          false,
          client,
          client,
          currentConfig,
        );
        expect(dispatched).toBe(false);
      }

      await pm.handleBotCallbackQuery(client, client, {
        queryId: 1n as unknown as Long,
        userId: 1,
        data: 'test:click',
        chatId,
        messageId: 100,
      });
    }

    expect(pingHandler).not.toHaveBeenCalled();
    expect(todoHandler).not.toHaveBeenCalled();
    expect(kangHandler).not.toHaveBeenCalled();
    expect(stickerHandler).not.toHaveBeenCalled();
    expect(listenerHandler).not.toHaveBeenCalled();
    expect(callbackHandler).not.toHaveBeenCalled();
    expect(client.sendText).not.toHaveBeenCalled();
    expect(client.editMessage).not.toHaveBeenCalled();
    expect(client.sendReaction).not.toHaveBeenCalled();

    // 2. Normal chats continue working while restricted chats stay locked
    expect(
      await pm.handleMessage(
        makeFakeMessage('.todo buy milk', NORMAL_CHAT),
        false,
        client,
        client,
        currentConfig,
      ),
    ).toBe(true);
    expect(todoHandler).toHaveBeenCalledTimes(1);
    expect(listenerHandler).toHaveBeenCalledTimes(1);

    // 3. Once unlocked via Settings passphrase, commands, listeners, and callbacks work in both restricted chats
    currentConfig = { ...currentConfig, restrictedChatsUnlocked: true };
    for (const chatId of ALL_RESTRICTED_CHATS) {
      expect(
        await pm.handleMessage(
          makeFakeMessage('.ping', chatId),
          false,
          client,
          client,
          currentConfig,
        ),
      ).toBe(true);

      await pm.handleBotCallbackQuery(client, client, {
        queryId: 2n as unknown as Long,
        userId: 1,
        data: 'test:click',
        chatId,
        messageId: 101,
      });
    }

    expect(pingHandler).toHaveBeenCalledTimes(ALL_RESTRICTED_CHATS.length);
    expect(callbackHandler).toHaveBeenCalledTimes(ALL_RESTRICTED_CHATS.length);
  });
});

describe('automessages scheduler enforcement in restricted chats', () => {
  it('skips scheduled automessages in both restricted chats while locked and sends after unlock', async () => {
    const now = 1_700_000_000;
    const makeRule = (chatId: number, id: number): AutomationRule => ({
      chatId,
      id,
      kind: 'every',
      matchText: '',
      output: 'Scheduled message',
      flagTag: false,
      flagReply: false,
      flagExact: false,
      enabled: true,
      intervalS: 60,
      delayS: null,
      atHhmm: null,
      nextRun: now - 5,
      lastFired: null,
      createdAt: now - 120,
    });

    const rules = [makeRule(RESTRICTED_CHAT_A, 1), makeRule(RESTRICTED_CHAT_B, 2)];
    const updateSchedule = vi.fn().mockResolvedValue(undefined);
    const automationsStore: AutomationsStore = {
      listDueScheduled: vi.fn().mockResolvedValue(rules),
      updateSchedule,
      remove: vi.fn().mockResolvedValue(true),
    } as unknown as AutomationsStore;

    const client = makeMockClient();
    const lockedCfg: NekoConfig = { ...DEFAULT_NEKO_CONFIG, restrictedChatsUnlocked: false };
    const host: PluginHostContext = {
      client,
      botClient: null,
      config: lockedCfg,
      native: makeStubNative(),
      log: vi.fn(),
      engine: {
        stores: {
          automations: automationsStore,
          settings: { get: () => lockedCfg },
        },
      } as unknown as INekoEngine,
    };

    await runSchedulerTick(host, now);
    expect(client.sendText).not.toHaveBeenCalled();
    expect(updateSchedule).toHaveBeenCalledTimes(2);

    const unlockedCfg: NekoConfig = { ...lockedCfg, restrictedChatsUnlocked: true };
    const unlockedHost: PluginHostContext = {
      ...host,
      config: unlockedCfg,
      engine: {
        stores: {
          automations: automationsStore,
          settings: { get: () => unlockedCfg },
        },
      } as unknown as INekoEngine,
    };
    await runSchedulerTick(unlockedHost, now);
    expect(client.sendText).toHaveBeenCalledTimes(2);
  });
});
