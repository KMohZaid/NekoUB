import { describe, expect, it, vi } from 'vitest';
import type { AccessStore, CommandDef } from '../../src/engine/types';
import {
  canonicalizeCommandNames,
  parseCommandNames,
  sudoAndSharePlugin,
} from '../../src/plugins/core/sudo_and_share';
import { fakeMessage, mockContext } from './helpers/mock';

function cmd(trigger: string) {
  const def = sudoAndSharePlugin.commands.find((c) => c.trigger === trigger);
  if (!def) throw new Error(`Missing command ${trigger}`);
  return def;
}

function makeAccessStore(): AccessStore {
  const sudoers = new Map<number, { userId: number; firstName: string | null; lastName: string | null }>();
  const shares = new Map<number, { userId: number; firstName: string | null; lastName: string | null }>();
  const grants = new Map<number, Set<string>>();
  const ignored = new Map<number, { chatId: number; title: string | null }>();
  return {
    isSudoer: async (id) => sudoers.has(id),
    addSudoer: async (id, fn = null, ln = null) => {
      if (sudoers.has(id)) return false;
      sudoers.set(id, { userId: id, firstName: fn, lastName: ln });
      return true;
    },
    removeSudoer: async (id) => sudoers.delete(id),
    listSudoers: async () => [...sudoers.values()],
    isShareUser: async (id) => shares.has(id),
    addShareUser: async (id, fn = null, ln = null) => {
      if (shares.has(id)) return false;
      shares.set(id, { userId: id, firstName: fn, lastName: ln });
      return true;
    },
    removeShareUser: async (id) => shares.delete(id),
    listShareUsers: async () => [...shares.values()],
    hasGrant: async (id, c) => grants.get(id)?.has(c) ?? false,
    grantCommand: async (id, c) => {
      const set = grants.get(id) ?? new Set<string>();
      const existed = set.has(c);
      set.add(c);
      grants.set(id, set);
      return !existed;
    },
    revokeCommand: async (id, c) => grants.get(id)?.delete(c) ?? false,
    resetGrants: async (id) => {
      const n = grants.get(id)?.size ?? 0;
      grants.delete(id);
      return n;
    },
    listGrantsForUser: async (id) => [...(grants.get(id) ?? [])],
    listAllGrants: async () =>
      [...grants.entries()]
        .filter(([, s]) => s.size > 0)
        .map(([userId, s]) => ({
          userId,
          firstName: shares.get(userId)?.firstName ?? null,
          lastName: shares.get(userId)?.lastName ?? null,
          commands: [...s],
        })),
    isIgnoredChat: async (chatId) => ignored.has(chatId),
    ignoreChat: async (chatId, title = null) => {
      if (ignored.has(chatId)) return false;
      ignored.set(chatId, { chatId, title });
      return true;
    },
    unignoreChat: async (chatId) => ignored.delete(chatId),
    listIgnoredChats: async () => [...ignored.values()],
    getSavedProfileName: async () => null,
    saveProfileNameIfAbsent: async () => false,
    deleteSavedProfileName: async () => false,
  };
}

describe('sudo_and_share normalization & grants', () => {
  it('strips all configured owner and delegated prefixes (., $, ,, #, ?)', () => {
    expect(parseCommandNames('.ping, $AI, ,tr, #Help, ?info, ping', '.$,#?')).toEqual([
      'ping',
      'ai',
      'tr',
      'help',
      'info',
    ]);
    expect(parseCommandNames('!ping, /info', '!/')).toEqual(['ping', 'info']);
  });

  it('rejects empty or invalid command tokens', () => {
    expect(() => parseCommandNames('')).toThrow();
    expect(() => parseCommandNames('ping, bad-cmd')).toThrow();
    expect(() => parseCommandNames('...')).toThrow();
  });

  it('canonicalizes aliases to declared triggers and deduplicates', () => {
    const cmds: Array<Pick<CommandDef, 'trigger' | 'aliases'>> = [
      { trigger: 'ai', aliases: ['ask'] },
      { trigger: 'translate', aliases: ['tr'] },
    ];
    expect(canonicalizeCommandNames(['ask', 'ai', 'TR'], cmds)).toEqual(['ai', 'translate']);
  });

  it('blocks granting non-grantable commands and grants canonical aliases', async () => {
    const store = makeAccessStore();
    const registered: Array<{ plugin: typeof sudoAndSharePlugin; command: CommandDef }> = [
      {
        plugin: sudoAndSharePlugin,
        command: {
          trigger: 'ai',
          aliases: ['ask'],
          description: 'AI',
          grantable: true,
          handler: vi.fn(),
        },
      },
      {
        plugin: sudoAndSharePlugin,
        command: {
          trigger: 'eval',
          description: 'Eval',
          grantable: false,
          handler: vi.fn(),
        },
      },
    ];

    const blocked = mockContext({ argsText: '42 $eval', trigger: 'grant' });
    blocked.engine.stores = { access: store };
    blocked.engine.getAllCommands.mockReturnValue(registered);
    await cmd('grant').handler(blocked.ctx);
    expect(blocked.responses[0]).toContain('not grantable: eval');

    const ok = mockContext({
      argsText: '$ask, ,ai',
      trigger: 'grant',
      reply: fakeMessage({ senderId: 77, senderFirstName: 'Bob' }),
    });
    ok.engine.stores = { access: store };
    ok.engine.getAllCommands.mockReturnValue(registered);
    await cmd('grant').handler(ok.ctx);
    expect(ok.responses[0]).toContain('ai: granted');
    expect(await store.hasGrant(77, 'ai')).toBe(true);

    const list = mockContext({ trigger: 'grantlist' });
    list.engine.stores = { access: store };
    await cmd('grantlist').handler(list.ctx);
    expect(list.responses[0]).toContain('77');
    expect(list.responses[0]).toContain('ai');
  });

  it('manages sudoers, share users, and ignored chats', async () => {
    const store = makeAccessStore();

    const add = mockContext({
      argsText: '1234',
      trigger: 'addsudo',
    });
    add.engine.stores = { access: store };
    add.client.getUsers.mockResolvedValue([
      { id: 1234, firstName: 'Neko', lastName: 'Chan' } as never,
    ]);
    await cmd('addsudo').handler(add.ctx);
    expect(add.responses[0]).toContain('Added: <code>1234</code>');

    const list = mockContext({ trigger: 'sudolist' });
    list.engine.stores = { access: store };
    await cmd('sudolist').handler(list.ctx);
    expect(list.responses[0]).toContain('Neko Chan');

    const ign = mockContext({ trigger: 'ignorechat' });
    ign.engine.stores = { access: store };
    await cmd('ignorechat').handler(ign.ctx);
    expect(ign.responses[0]).toContain('Ignored');

    const ignList = mockContext({ trigger: 'ignorechatlist' });
    ignList.engine.stores = { access: store };
    await cmd('ignorechatlist').handler(ignList.ctx);
    expect(ignList.responses[0]).toContain('https://t.me/c/1234567890/1');
  });
});
