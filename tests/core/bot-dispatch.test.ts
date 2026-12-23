import { describe, expect, it, vi } from 'vitest';
import { Long } from '@mtcute/core';
import { PluginManager } from '../../src/engine/plugin-manager';
import { DEFAULT_NEKO_CONFIG, type INekoEngine, type NekoClient, type Plugin } from '../../src/engine/types';
import type { INekoNativeBridge } from '../../src/native/types';

describe('PluginManager assistant bot inline & callback dispatch', () => {
  it('routes botInlineQueries and botCallbacks by prefix and owner/public rules', async () => {
    const inlineHandler = vi.fn();
    const callbackHandler = vi.fn();
    const privateCallbackHandler = vi.fn();

    const plugin: Plugin = {
      id: 'help_test',
      category: 'Core',
      description: 'test',
      commands: [],
      botInlineQueries: [
        {
          id: 'help_inline',
          prefix: 'help',
          public: true,
          handler: inlineHandler,
        },
      ],
      botCallbacks: [
        {
          id: 'help_cb',
          prefix: 'help:',
          public: true,
          handler: callbackHandler,
        },
        {
          id: 'owner_cb',
          prefix: 'owner:',
          public: false,
          handler: privateCallbackHandler,
        },
      ],
    };

    const engine = { log: vi.fn() } as unknown as INekoEngine;
    const native = {} as INekoNativeBridge;
    const pm = new PluginManager(engine, native);
    pm.registerAll([plugin]);

    const userClient = { selfId: 100 } as unknown as NekoClient;
    const botClient = { selfId: 999 } as unknown as NekoClient;
    await pm.activateAll(userClient, botClient, DEFAULT_NEKO_CONFIG);

    await pm.handleBotInlineQuery(botClient, userClient, {
      queryId: Long.fromNumber(1),
      userId: 100,
      query: 'help actor:100',
      offset: '',
    });
    expect(inlineHandler).toHaveBeenCalledOnce();
    expect(inlineHandler.mock.calls[0][0].query).toBe('help actor:100');

    // Non-matching prefix ignored
    await pm.handleBotInlineQuery(botClient, userClient, {
      queryId: Long.fromNumber(2),
      userId: 100,
      query: 'other',
      offset: '',
    });
    expect(inlineHandler).toHaveBeenCalledOnce();

    // Public inline callback matches
    await pm.handleBotCallbackQuery(botClient, userClient, {
      queryId: Long.fromNumber(3),
      userId: 200,
      data: 'help:100:cat:0',
    });
    expect(callbackHandler).toHaveBeenCalledOnce();

    // Non-public callback blocks non-owner, allows owner
    await pm.handleBotCallbackQuery(botClient, userClient, {
      queryId: Long.fromNumber(4),
      userId: 200,
      data: 'owner:test',
    });
    expect(privateCallbackHandler).not.toHaveBeenCalled();

    await pm.handleBotCallbackQuery(botClient, userClient, {
      queryId: Long.fromNumber(5),
      userId: 100,
      data: 'owner:test',
    });
    expect(privateCallbackHandler).toHaveBeenCalledOnce();
  });
});
