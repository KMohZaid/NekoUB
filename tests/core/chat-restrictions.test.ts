import type { Message } from '@mtcute/core';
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
  type PluginContext,
  type PluginHostContext,
} from '../../src/engine/types';
import type { INekoNativeBridge } from '../../src/native/types';
import { createStickerPlugin } from '../../src/plugins/media-stickers/sticker';
import { runSchedulerTick } from '../../src/plugins/productivity/automessages';
import { todoistPlugin } from '../../src/plugins/productivity/todoist';
import { exportSettingsToJson, parseImportedSettingsJson } from '../../src/ui/constants/presets';

const TARGET_RESTRICTED_CHAT = -1001030085238;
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
  it('hardcodes -1001030085238 and allows strictly todo, kang, and sticker', () => {
    expect(RESTRICTED_CHAT_IDS).toContain(TARGET_RESTRICTED_CHAT);
    expect([...RESTRICTED_CHAT_ALLOWED_COMMANDS]).toEqual(['todo', 'kang', 'sticker']);

    const lockedCfg: NekoConfig = { ...DEFAULT_NEKO_CONFIG, restrictedChatsUnlocked: false };
    expect(isChatRestricted(TARGET_RESTRICTED_CHAT, lockedCfg)).toBe(true);
    expect(isChatRestricted(NORMAL_CHAT, lockedCfg)).toBe(false);

    expect(canRunCommandInChat(TARGET_RESTRICTED_CHAT, 'todo', lockedCfg)).toBe(true);
    expect(canRunCommandInChat(TARGET_RESTRICTED_CHAT, 'kang', lockedCfg)).toBe(true);
    expect(canRunCommandInChat(TARGET_RESTRICTED_CHAT, 'sticker', lockedCfg)).toBe(true);
    expect(canRunCommandInChat(TARGET_RESTRICTED_CHAT, 'ping', lockedCfg)).toBe(false);
    expect(canRunCommandInChat(TARGET_RESTRICTED_CHAT, 'help', lockedCfg)).toBe(false);
    expect(canRunCommandInChat(TARGET_RESTRICTED_CHAT, 'packs', lockedCfg)).toBe(false);
    expect(canRunCommandInChat(TARGET_RESTRICTED_CHAT, 'ai', lockedCfg)).toBe(false);

    const unlockedCfg: NekoConfig = { ...DEFAULT_NEKO_CONFIG, restrictedChatsUnlocked: true };
    expect(isChatRestricted(TARGET_RESTRICTED_CHAT, unlockedCfg)).toBe(false);
    expect(canRunCommandInChat(TARGET_RESTRICTED_CHAT, 'ping', unlockedCfg)).toBe(true);
    expect(canRunCommandInChat(TARGET_RESTRICTED_CHAT, 'help', unlockedCfg)).toBe(true);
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
      buildTelegramChatDeepLinks({ chatId: TARGET_RESTRICTED_CHAT, username: '@ExampleGroup' }),
    ).toEqual({
      primary: 'tg://resolve?domain=ExampleGroup',
      fallback: 'https://t.me/ExampleGroup',
    });

    expect(
      buildTelegramChatDeepLinks({ chatId: TARGET_RESTRICTED_CHAT, username: null }),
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
          chatId: TARGET_RESTRICTED_CHAT,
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
  it('blocks non-allowed commands and listeners while locked, allows todo/kang/sticker, and keeps option parse errors stealthy', async () => {
    const pingHandler = vi.fn();
    const todoHandler = vi.fn();
    const kangHandler = vi.fn();
    const stickerHandler = vi.fn();
    const listenerHandler = vi.fn();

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
    };

    const client = makeMockClient();
    const engine = {
      log: vi.fn(),
      stores: { access: makeMockAccessStore() },
    } as unknown as INekoEngine;

    const pm = new PluginManager(engine, makeStubNative());
    pm.registerAll([testPlugin]);
    const lockedCfg: NekoConfig = {
      ...DEFAULT_NEKO_CONFIG,
      restrictedChatsUnlocked: false,
      enabledPlugins: { ...DEFAULT_NEKO_CONFIG.enabledPlugins, test_restricted: true },
    };
    await pm.activateAll(client, null, lockedCfg);

    // 1. Disallowed command `.ping` is ignored silently, and listener does not fire
    const pingDispatched = await pm.handleMessage(
      makeFakeMessage('.ping', TARGET_RESTRICTED_CHAT),
      false,
      client,
      null,
      lockedCfg,
    );
    expect(pingDispatched).toBe(false);
    expect(pingHandler).not.toHaveBeenCalled();
    expect(listenerHandler).not.toHaveBeenCalled();
    expect(client.sendText).not.toHaveBeenCalled();
    expect(client.editMessage).not.toHaveBeenCalled();

    // 2. Allowed commands `.todo`, `.kang`, `.sticker` run with `ctx.isRestrictedChat === true`
    expect(
      await pm.handleMessage(
        makeFakeMessage('.todo buy milk', TARGET_RESTRICTED_CHAT),
        false,
        client,
        null,
        lockedCfg,
      ),
    ).toBe(true);
    expect(todoHandler).toHaveBeenCalledTimes(1);
    expect((todoHandler.mock.calls[0][0] as PluginContext).isRestrictedChat).toBe(true);

    expect(
      await pm.handleMessage(
        makeFakeMessage('.kang', TARGET_RESTRICTED_CHAT),
        false,
        client,
        null,
        lockedCfg,
      ),
    ).toBe(true);
    expect(kangHandler).toHaveBeenCalledTimes(1);

    expect(
      await pm.handleMessage(
        makeFakeMessage('.sticker', TARGET_RESTRICTED_CHAT),
        false,
        client,
        null,
        lockedCfg,
      ),
    ).toBe(true);
    expect(stickerHandler).toHaveBeenCalledTimes(1);

    // 3. Invalid flag on `.kang` reacts 👎 instead of editing message with HTML error banner
    expect(
      await pm.handleMessage(
        makeFakeMessage('.kang --unknown-flag', TARGET_RESTRICTED_CHAT, 105),
        false,
        client,
        null,
        lockedCfg,
      ),
    ).toBe(true);
    expect(client.sendReaction).toHaveBeenCalledWith(TARGET_RESTRICTED_CHAT, 105, '👎');
    expect(client.editMessage).not.toHaveBeenCalled();

    // 4. Once unlocked in Settings, `.ping` and listeners both work in `-1001030085238`
    const unlockedCfg: NekoConfig = { ...lockedCfg, restrictedChatsUnlocked: true };
    expect(
      await pm.handleMessage(
        makeFakeMessage('.ping', TARGET_RESTRICTED_CHAT),
        false,
        client,
        null,
        unlockedCfg,
      ),
    ).toBe(true);
    expect(pingHandler).toHaveBeenCalledTimes(1);
    expect(listenerHandler).toHaveBeenCalledTimes(1);
  });
});

describe('stealth behavior of allowed commands and automessages in restricted chats', () => {
  it('keeps .todo list and empty .todo stealthy (reacts 👎 only, no usage/list messages)', async () => {
    const react = vi.fn().mockResolvedValue(true);
    const respond = vi.fn();
    const send = vi.fn();
    const baseCtx = {
      chatId: TARGET_RESTRICTED_CHAT,
      senderId: 1,
      message: makeFakeMessage('.todo list', TARGET_RESTRICTED_CHAT),
      trigger: 'todo',
      matchedPrefix: '.',
      rawText: '.todo list',
      argsText: 'list',
      actorIsOwner: true,
      accessRoute: 'owner' as const,
      isRestrictedChat: true,
      config: { ...DEFAULT_NEKO_CONFIG, todoistApiToken: 'tok', restrictedChatsUnlocked: false },
      getConfig: (k: keyof NekoConfig) =>
        k === 'todoistApiToken' ? 'tok' : DEFAULT_NEKO_CONFIG[k],
      react,
      respond,
      send,
      log: vi.fn(),
      client: makeMockClient(),
    } as unknown as PluginContext;

    const todoCmd = todoistPlugin.commands[0];
    await todoCmd.handler(baseCtx);
    expect(react).toHaveBeenCalledWith('👎');
    expect(respond).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();

    // Empty .todo should also react 👎 instead of sending buildUsageText
    react.mockClear();
    await todoCmd.handler({ ...baseCtx, rawText: '.todo', argsText: '' } as PluginContext);
    expect(react).toHaveBeenCalledWith('👎');
    expect(respond).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps .kang and .sticker stealthy on missing reply (reacts 👎, no text wall)', async () => {
    const stickerPlugin = createStickerPlugin();
    const kangCmd = stickerPlugin.commands.find((c) => c.trigger === 'kang')!;
    const stickerCmd = stickerPlugin.commands.find((c) => c.trigger === 'sticker')!;

    const client = makeMockClient();
    const react = vi.fn().mockResolvedValue(true);
    const respond = vi.fn();
    const send = vi.fn();

    const makeCtx = (trigger: string) =>
      ({
        chatId: TARGET_RESTRICTED_CHAT,
        senderId: 1,
        message: makeFakeMessage(`.${trigger}`, TARGET_RESTRICTED_CHAT),
        trigger,
        matchedPrefix: '.',
        rawText: `.${trigger}`,
        argsText: '',
        options: {
          values: {},
          positional: [],
          rawTail: '',
          getString: () => undefined,
          getNumber: () => undefined,
          getBoolean: (_n: string, fb = false) => fb,
          getArray: () => [],
        },
        actorIsOwner: true,
        accessRoute: 'owner' as const,
        isRestrictedChat: true,
        config: { ...DEFAULT_NEKO_CONFIG, restrictedChatsUnlocked: false },
        native: makeStubNative(),
        client,
        getReply: vi.fn().mockResolvedValue(null),
        react,
        respond,
        send,
        log: vi.fn(),
      }) as unknown as PluginContext;

    await kangCmd.handler(makeCtx('kang'));
    expect(react).toHaveBeenCalledWith('👎', expect.anything());
    expect(respond).not.toHaveBeenCalled();
    expect(client.replyText).not.toHaveBeenCalled();

    react.mockClear();
    await stickerCmd.handler(makeCtx('sticker'));
    expect(react).toHaveBeenCalledWith('👎', expect.anything());
    expect(respond).not.toHaveBeenCalled();
    expect(client.replyText).not.toHaveBeenCalled();
  });

  it('skips scheduled automessages in restricted chats while locked', async () => {
    const now = 1_700_000_000;
    const rule: AutomationRule = {
      chatId: TARGET_RESTRICTED_CHAT,
      id: 1,
      kind: 'every',
      matchText: '',
      output: 'Scheduled spam',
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
    };

    const updateSchedule = vi.fn().mockResolvedValue(undefined);
    const automationsStore: AutomationsStore = {
      listDueScheduled: vi.fn().mockResolvedValue([rule]),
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
    expect(updateSchedule).toHaveBeenCalledTimes(1);

    // Once unlocked, scheduled message sends normally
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
    expect(client.sendText).toHaveBeenCalledTimes(1);
  });
});
