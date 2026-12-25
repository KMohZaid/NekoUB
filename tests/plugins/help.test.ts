import { describe, expect, it, vi } from 'vitest';
import type { Long, tl } from '@mtcute/core';
import {
  DEFAULT_NEKO_CONFIG,
  type AccessStore,
  type CommandDef,
  type INekoEngine,
  type NekoClient,
  type Plugin,
  type PluginRuntimeInfo,
} from '../../src/engine/types';
import {
  CALLBACK_OWNERSHIP_ALERT,
  CALLBACK_UNAVAILABLE_ALERT,
  HELP_CATEGORIES,
  MAX_HELP_TEXT,
  NON_OWNER_FOOTER_TEXT,
  authorizeCommand,
  buildHelpKeyboard,
  callbackBelongsToUser,
  categoryKey,
  collectHelpCommands,
  encodeCallbackData,
  filterVisibleCommands,
  formatCommandExample,
  formatCommandUsage,
  formatOptionLabel,
  helpPlugin,
  parseInlineHelpQuery,
  renderHelpAll,
  renderHelpView,
  renderPluginsStatus,
  toReplyInlineMarkup,
  utf8ByteLength,
} from '../../src/plugins/core/help';
import { fakeMessage, mockContext } from './helpers/mock';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const noop = async () => undefined;

function makePlugin(
  id: string,
  category: Plugin['category'],
  description: string,
  commands: CommandDef[],
  displayName?: string,
): Plugin {
  return {
    id,
    displayName,
    category,
    description,
    commands,
  };
}

function sampleFixture() {
  const pingPlugin = makePlugin(
    'ping',
    'Core',
    'Measure latency.',
    [
      {
        trigger: 'ping',
        description: 'Check bot latency.',
        sudo: true,
        share: true,
        grantable: true,
        handler: noop,
      },
    ],
    'Ping',
  );

  const aiPlugin = makePlugin(
    'ai',
    'AI & Tools',
    'Chat with LLMs.',
    [
      {
        trigger: 'ai',
        aliases: ['ask'],
        description: 'Ask an AI assistant a question.',
        usage: '[-c <n>] [-s] <prompt>',
        sudo: true,
        share: true,
        grantable: true,
        options: [
          {
            name: 'context',
            short: 'c',
            long: 'context',
            aliases: ['-ctx', 'history'],
            type: 'int',
            metavar: '<n>',
            description: 'Include last N chat messages.',
          },
          {
            name: 'stream',
            short: 's',
            long: 'stream',
            action: 'store_true',
            description: 'Stream the response.',
          },
        ],
        examples: [
          { command: '{cmd} hello', description: 'Simple prompt' },
          { command: '.ai -c 10 summarize', description: 'Summarize recent chat' },
        ],
        handler: noop,
      },
    ],
    'AI',
  );

  const evalPlugin = makePlugin(
    'eval',
    'Utility',
    'Evaluate JavaScript code.',
    [
      {
        trigger: 'eval',
        description: 'Run JS snippet in Hermes.',
        usage: '<code>',
        sudo: true,
        share: false,
        grantable: false,
        handler: noop,
      },
    ],
    'Eval',
  );

  const namePlugin = makePlugin(
    'name',
    'Utility',
    'Temporarily change profile name.',
    [
      {
        trigger: 'name',
        description: 'Change Telegram first name.',
        ownerOnly: true,
        handler: noop,
      },
    ],
    'Name',
  );

  const automessagesPlugin = makePlugin(
    'automessages',
    'Automations',
    'Keyword and scheduled messages.',
    [
      {
        trigger: 'am',
        aliases: ['auto'],
        description: 'Manage automessages.',
        sudo: true,
        share: false,
        grantable: true,
        handler: noop,
      },
    ],
    'Automessages',
  );

  const spamPlugin = makePlugin(
    'spam',
    'Fun / Spam',
    'Repeat sending.',
    [
      {
        trigger: 'spam',
        description: 'Send repeated messages.',
        sudo: true,
        share: false,
        grantable: true,
        handler: noop,
      },
    ],
    'Spam',
  );

  const stickerPlugin = makePlugin(
    'sticker',
    'Stickers',
    'Manage sticker packs.',
    [
      {
        trigger: 'kang',
        description: 'Add a sticker to your pack.',
        usage: '[pack] [emoji]',
        ownerOnly: true,
        handler: noop,
      },
      {
        trigger: 'packs',
        aliases: ['mypacks'],
        description: 'List owned sticker packs.',
        ownerOnly: true,
        handler: noop,
      },
    ],
    'Sticker',
  );

  const ttsPlugin = makePlugin(
    'tts',
    'Media',
    'Text to speech.',
    [
      {
        trigger: 'say',
        aliases: ['tts'],
        description: 'Synthesize speech.',
        sudo: true,
        share: true,
        grantable: true,
        handler: noop,
      },
    ],
    'TTS',
  );

  const todoistPlugin = makePlugin(
    'todoist',
    'Productivity',
    'Manage Todoist tasks.',
    [
      {
        trigger: 'todo',
        description: 'Create or list tasks.',
        ownerOnly: true,
        handler: noop,
      },
    ],
    'Todoist',
  );

  const demoPlugin = makePlugin(
    'demo',
    'Examples',
    'Example managed plugin.',
    [
      {
        trigger: 'hello',
        aliases: ['hi'],
        description: 'Say hello.',
        sudo: true,
        share: false,
        grantable: true,
        handler: noop,
      },
    ],
    'Demo',
  );

  const loadedPlugins: Plugin[] = [
    helpPlugin,
    pingPlugin,
    aiPlugin,
    evalPlugin,
    namePlugin,
    automessagesPlugin,
    spamPlugin,
    stickerPlugin,
    ttsPlugin,
  ];

  const registered: Array<{ plugin: Plugin; command: CommandDef }> = [
    ...loadedPlugins,
    todoistPlugin,
    demoPlugin,
  ].flatMap((plugin) => plugin.commands.map((command) => ({ plugin, command })));

  const pluginInfos: PluginRuntimeInfo[] = [
    ...loadedPlugins.map((p) => ({
      id: p.id,
      displayName: p.displayName ?? p.id,
      category: p.category,
      description: p.description,
      enabled: true,
      status: 'loaded' as const,
      note: null,
      commandCount: p.commands.length,
      triggers: p.commands.map((c) => c.trigger),
    })),
    {
      id: 'todoist',
      displayName: 'Todoist',
      category: 'Productivity',
      description: 'Manage Todoist tasks.',
      enabled: true,
      status: 'skipped',
      note: 'TODOIST_API_TOKEN is missing',
      commandCount: 1,
      triggers: ['todo'],
    },
    {
      id: 'demo',
      displayName: 'Demo',
      category: 'Examples',
      description: 'Example managed plugin.',
      enabled: false,
      status: 'disabled',
      note: null,
      commandCount: 1,
      triggers: ['hello'],
    },
    {
      id: 'broken',
      displayName: 'Broken',
      category: 'Utility',
      description: 'Failed plugin.',
      enabled: true,
      status: 'failed',
      note: 'Init boom <bad>',
      commandCount: 0,
      triggers: [],
    },
  ];

  return { registered, pluginInfos, loadedPlugins };
}

function makeAccessStore(opts: {
  sudoers?: number[];
  shareUsers?: number[];
  ignoredChats?: number[];
  grants?: Record<number, string[]>;
  throwOn?: keyof Pick<AccessStore, 'isSudoer' | 'isShareUser' | 'isIgnoredChat' | 'hasGrant' | 'listGrantsForUser'>;
  omitListGrants?: boolean;
}): AccessStore {
  const sudoers = new Set(opts.sudoers ?? []);
  const shareUsers = new Set(opts.shareUsers ?? []);
  const ignoredChats = new Set(opts.ignoredChats ?? []);
  const grants = opts.grants ?? {};

  const maybeThrow = (name: string) => {
    if (opts.throwOn === name) throw new Error(`DB error in ${name}`);
  };

  const store = {
    isSudoer: vi.fn(async (uid: number) => {
      maybeThrow('isSudoer');
      return sudoers.has(uid);
    }),
    isShareUser: vi.fn(async (uid: number) => {
      maybeThrow('isShareUser');
      return shareUsers.has(uid);
    }),
    isIgnoredChat: vi.fn(async (cid: number) => {
      maybeThrow('isIgnoredChat');
      return ignoredChats.has(cid);
    }),
    hasGrant: vi.fn(async (uid: number, cmd: string) => {
      maybeThrow('hasGrant');
      return (grants[uid] ?? []).map((c) => c.toLowerCase()).includes(cmd.toLowerCase());
    }),
    listGrantsForUser: opts.omitListGrants
      ? undefined
      : vi.fn(async (uid: number) => {
          maybeThrow('listGrantsForUser');
          return grants[uid] ?? [];
        }),
  };

  return store as unknown as AccessStore;
}

// ---------------------------------------------------------------------------
// 1. Plugin Contract & Metadata
// ---------------------------------------------------------------------------

describe('helpPlugin contract', () => {
  it('exports plugin metadata, commands, and bot handlers matching frozen contracts', () => {
    expect(helpPlugin.id).toBe('help');
    expect(helpPlugin.category).toBe('Core');

    const helpCmd = helpPlugin.commands.find((c) => c.trigger === 'help');
    expect(helpCmd).toBeDefined();
    expect(helpCmd?.aliases).toEqual(['commands', 'cmds', 'menu']);
    expect(helpCmd?.sudo).toBe(true);
    expect(helpCmd?.share).toBe(true);
    expect(helpCmd?.grantable).toBe(true);

    const pluginsCmd = helpPlugin.commands.find((c) => c.trigger === 'plugins');
    expect(pluginsCmd).toBeDefined();
    expect(pluginsCmd?.sudo).toBe(true);
    expect(pluginsCmd?.share).toBe(false);
    expect(pluginsCmd?.grantable).toBe(true);

    expect(helpPlugin.botInlineQueries).toHaveLength(1);
    expect(helpPlugin.botInlineQueries?.[0].prefix).toBe('help');
    expect(helpPlugin.botInlineQueries?.[0].public).toBe(true);

    expect(helpPlugin.botCallbacks).toHaveLength(1);
    expect(helpPlugin.botCallbacks?.[0].prefix).toBe('help:');
    expect(helpPlugin.botCallbacks?.[0].public).toBe(true);
  });

  it('defines all 10 required category emojis', () => {
    expect(HELP_CATEGORIES.Core.emoji).toBe('🧭');
    expect(HELP_CATEGORIES['AI & Tools'].emoji).toBe('🤖');
    expect(HELP_CATEGORIES.Utility.emoji).toBe('🧰');
    expect(HELP_CATEGORIES.Automations.emoji).toBe('⏰');
    expect(HELP_CATEGORIES['Fun / Spam'].emoji).toBe('🎉');
    expect(HELP_CATEGORIES.Stickers.emoji).toBe('🖼️');
    expect(HELP_CATEGORIES.Productivity.emoji).toBe('✅');
    expect(HELP_CATEGORIES.Media.emoji).toBe('🎙️');
    expect(HELP_CATEGORIES.Examples.emoji).toBe('🧪');
    expect(HELP_CATEGORIES.Disabled.emoji).toBe('⏸️');
  });
});

// ---------------------------------------------------------------------------
// 2. Access Control (Spec 2.3 Exact Algorithm)
// ---------------------------------------------------------------------------

describe('authorizeCommand (Spec 2.3)', () => {
  it('denies null userId', async () => {
    const store = makeAccessStore({ sudoers: [10] });
    const d = await authorizeCommand({
      store,
      userId: null,
      ownerId: 1,
      prefix: '.',
      command: 'ping',
    });
    expect(d).toEqual({ allowed: false, route: '', isOwner: false });
  });

  it('allows owner strictly on ownerPrefixes and bypasses ignored chats', async () => {
    const store = makeAccessStore({ ignoredChats: [-100], throwOn: 'isSudoer' });
    const allowedDot = await authorizeCommand({
      store,
      userId: 1,
      ownerId: 1,
      prefix: '.',
      command: 'name',
      chatId: -100,
      ownerOnly: true,
    });
    expect(allowedDot).toEqual({ allowed: true, route: 'owner', isOwner: true });

    const allowedDollar = await authorizeCommand({
      store,
      userId: 1,
      ownerId: 1,
      prefix: '$',
      command: 'name',
      chatId: -100,
      ownerOnly: true,
    });
    expect(allowedDollar).toEqual({ allowed: true, route: 'owner', isOwner: true });

    const deniedDelegated = await authorizeCommand({
      store,
      userId: 1,
      ownerId: 1,
      prefix: ',',
      command: 'ping',
    });
    expect(deniedDelegated).toEqual({ allowed: false, route: 'owner', isOwner: true });
  });

  it('denies non-owners on owner prefixes or when store is missing', async () => {
    const store = makeAccessStore({ sudoers: [10] });
    expect(
      await authorizeCommand({
        store,
        userId: 10,
        ownerId: 1,
        prefix: '.',
        command: 'ping',
        sudo: true,
      }),
    ).toEqual({ allowed: false, route: '', isOwner: false });

    expect(
      await authorizeCommand({
        store: null,
        userId: 10,
        ownerId: 1,
        prefix: ',',
        command: 'ping',
        sudo: true,
      }),
    ).toEqual({ allowed: false, route: 'delegated', isOwner: false });
  });

  it('enforces ignored chats for share/grant users while exempting sudoers', async () => {
    const store = makeAccessStore({
      sudoers: [10],
      shareUsers: [20],
      grants: { 30: ['ping'] },
      ignoredChats: [-500],
    });

    // Sudoer is exempt from ignored chat
    const sudoDecision = await authorizeCommand({
      store,
      userId: 10,
      ownerId: 1,
      prefix: '#',
      command: 'ping',
      chatId: -500,
      sudo: true,
    });
    expect(sudoDecision).toEqual({ allowed: true, route: 'sudo', isOwner: false });

    // Share user is blocked in ignored chat
    const shareBlocked = await authorizeCommand({
      store,
      userId: 20,
      ownerId: 1,
      prefix: '?',
      command: 'ping',
      chatId: -500,
      share: true,
    });
    expect(shareBlocked).toEqual({ allowed: false, route: 'delegated', isOwner: false });

    // Grant user is blocked in ignored chat
    const grantBlocked = await authorizeCommand({
      store,
      userId: 30,
      ownerId: 1,
      prefix: ',',
      command: 'ping',
      chatId: -500,
      grantable: true,
    });
    expect(grantBlocked).toEqual({ allowed: false, route: 'delegated', isOwner: false });
  });

  it('enforces sudo > share > grant precedence, ownerOnly, and grantable=false', async () => {
    const store = makeAccessStore({
      sudoers: [10],
      shareUsers: [10, 20],
      grants: { 10: ['ping'], 20: ['ping', 'eval'], 30: ['ping', 'eval', 'name'] },
    });

    expect(
      (
        await authorizeCommand({
          store,
          userId: 10,
          ownerId: 1,
          prefix: ',',
          command: 'ping',
          sudo: true,
          share: true,
          grantable: true,
        })
      ).route,
    ).toBe('sudo');

    expect(
      (
        await authorizeCommand({
          store,
          userId: 20,
          ownerId: 1,
          prefix: '?',
          command: 'ping',
          sudo: true,
          share: true,
          grantable: true,
        })
      ).route,
    ).toBe('share');

    expect(
      (
        await authorizeCommand({
          store,
          userId: 30,
          ownerId: 1,
          prefix: ',',
          command: 'ping',
          sudo: true,
          share: false,
          grantable: true,
        })
      ).route,
    ).toBe('grant');

    // grantable: false denies explicit grant
    expect(
      (
        await authorizeCommand({
          store,
          userId: 30,
          ownerId: 1,
          prefix: ',',
          command: 'eval',
          sudo: true,
          share: false,
          grantable: false,
        })
      ).allowed,
    ).toBe(false);

    // ownerOnly denies sudoer, share user, and grant holder
    expect(
      (
        await authorizeCommand({
          store,
          userId: 10,
          ownerId: 1,
          prefix: '#',
          command: 'name',
          ownerOnly: true,
        })
      ).allowed,
    ).toBe(false);
  });

  it('fails closed on AccessStore errors', async () => {
    for (const throwOn of ['isSudoer', 'isShareUser', 'isIgnoredChat', 'hasGrant'] as const) {
      const store = makeAccessStore({
        sudoers: throwOn === 'isSudoer' ? [10] : [],
        shareUsers: [10],
        grants: { 10: ['ping'] },
        throwOn,
      });
      const decision = await authorizeCommand({
        store,
        userId: 10,
        ownerId: 1,
        prefix: ',',
        command: 'ping',
        chatId: -100,
        sudo: true,
        share: true,
        grantable: true,
      });
      expect(decision.allowed).toBe(false);
    }
  });
});

describe('filterVisibleCommands', () => {
  it('caches store lookups once across all commands and filters accurately', async () => {
    const { registered, pluginInfos } = sampleFixture();
    const all = collectHelpCommands(registered, pluginInfos, '.');
    const store = makeAccessStore({
      shareUsers: [20],
      grants: { 20: ['am', 'eval', 'name'] }, // eval is grantable:false, name is ownerOnly
    });

    const visible = await filterVisibleCommands({
      commands: all,
      actorId: 20,
      ownerId: 999,
      prefix: '?',
      chatId: -100,
      store,
      config: DEFAULT_NEKO_CONFIG,
    });

    const triggers = visible.map((c) => c.trigger);
    expect(triggers).toContain('help');
    expect(triggers).toContain('ping');
    expect(triggers).toContain('ai');
    expect(triggers).toContain('say');
    expect(triggers).toContain('am');
    // Denied commands must not leak
    expect(triggers).not.toContain('plugins');
    expect(triggers).not.toContain('eval');
    expect(triggers).not.toContain('name');
    expect(triggers).not.toContain('kang');
    expect(triggers).not.toContain('spam');
    // Every visible command uses the delegated prefix they used
    expect(visible.every((c) => c.prefix === '?')).toBe(true);

    // Memoized: each store method called at most once
    expect(store.isSudoer).toHaveBeenCalledTimes(1);
    expect(store.isShareUser).toHaveBeenCalledTimes(1);
    expect(store.isIgnoredChat).toHaveBeenCalledTimes(1);
    expect(store.listGrantsForUser).toHaveBeenCalledTimes(1);
  });

  it('falls back to hasGrant when listGrantsForUser is absent', async () => {
    const { registered, pluginInfos } = sampleFixture();
    const all = collectHelpCommands(registered, pluginInfos, '.');
    const store = makeAccessStore({
      grants: { 30: ['spam'] },
      omitListGrants: true,
    });

    const visible = await filterVisibleCommands({
      commands: all,
      actorId: 30,
      ownerId: 999,
      prefix: ',',
      store,
      config: DEFAULT_NEKO_CONFIG,
    });

    expect(visible.map((c) => c.trigger)).toEqual(['spam']);
  });
});

// ---------------------------------------------------------------------------
// 3. Pure Views & Formatting
// ---------------------------------------------------------------------------

describe('pure formatting helpers', () => {
  it('formats option labels with short, long, aliases, and metavar', () => {
    expect(
      formatOptionLabel({
        name: 'context',
        short: 'c',
        long: 'context',
        aliases: ['-ctx', 'history'],
        metavar: '<n>',
      }),
    ).toBe('-c, --context, -ctx, -history <n>');

    expect(
      formatOptionLabel({
        name: 'stream',
        short: 's',
        long: 'stream',
        action: 'store_true',
        metavar: 'IGNORED',
      }),
    ).toBe('-s, --stream');

    expect(formatOptionLabel({ name: 'dry_run' })).toBe('--dry-run');
  });

  it('formats usage and examples with active prefix', () => {
    expect(formatCommandUsage({ prefix: '?', trigger: 'ai', usage: '[-c <n>] <prompt>' })).toBe(
      '?ai [-c <n>] <prompt>',
    );
    expect(formatCommandUsage({ prefix: '?', trigger: 'ping', usage: '.ping' })).toBe('?ping');
    expect(formatCommandUsage({ prefix: ',', trigger: 'help', usage: 'help [cat]' })).toBe(
      ',help [cat]',
    );

    expect(
      formatCommandExample(
        { prefix: '?', trigger: 'ai', aliases: ['ask'] },
        { command: '{cmd} hello' },
      ),
    ).toBe('?ai hello');
    expect(
      formatCommandExample(
        { prefix: '?', trigger: 'ai', aliases: ['ask'] },
        { command: '.ai -c 5 hi' },
      ),
    ).toBe('?ai -c 5 hi');
    expect(
      formatCommandExample(
        { prefix: '#', trigger: 'ai', aliases: ['ask'] },
        { command: 'ask something' },
      ),
    ).toBe('#ask something');
  });

  it('normalizes category keys cleanly', () => {
    expect(categoryKey('AI & Tools')).toBe('ai_tools');
    expect(categoryKey('Fun / Spam')).toBe('fun_spam');
    expect(categoryKey('Core')).toBe('core');
  });
});

describe('help views (owner & non-owner)', () => {
  it('renders owner root menu with prefixes, delegated prefixes, counts, emojis, and Disabled', () => {
    const { registered, pluginInfos } = sampleFixture();
    const commands = collectHelpCommands(registered, pluginInfos, '.');

    const { html, action } = renderHelpView('', {
      commands,
      plugins: pluginInfos,
      isOwner: true,
      displayPrefix: '.',
      config: { ...DEFAULT_NEKO_CONFIG, accessSharingUnlocked: true },
    });

    expect(action).toBe('root');
    expect(html).toContain('<b>🐱 NekoUB — Help</b>');
    expect(html).toContain('Prefixes: <code>.$</code>');
    expect(html).toContain('Sudo/Share/Grant Prefixes: <code>,#?</code>');
    expect(html).toContain(`Plugins: <code>9</code>  •  Commands: <code>${commands.length}</code>`);

    // When Sharing Account Access is locked, Sudo/Share/Grant Prefixes are hidden from owner root menu
    const lockedRoot = renderHelpView('', {
      commands,
      plugins: pluginInfos,
      isOwner: true,
      displayPrefix: '.',
      config: { ...DEFAULT_NEKO_CONFIG, accessSharingUnlocked: false },
    });
    expect(lockedRoot.html).not.toContain('Sudo/Share/Grant Prefixes:');
    expect(html).toContain('🤖 <b>AI &amp; Tools</b>');
    expect(html).toContain('🧭 <b>Core</b>');
    expect(html).toContain('⏰ <b>Automations</b>');
    expect(html).toContain('🎉 <b>Fun / Spam</b>');
    expect(html).toContain('🖼️ <b>Stickers</b>');
    expect(html).toContain('🎙️ <b>Media</b>');
    expect(html).toContain('🧰 <b>Utility</b>');
    expect(html).toContain('⏸️ <b>Disabled</b> — 3 disabled plugins');
    expect(html).toContain('Everything: <code>.help all</code>');
    expect(html).toContain('Managed commands: <code>.help managed</code>');
    expect(html).not.toContain(NON_OWNER_FOOTER_TEXT);
  });

  it('renders non-owner root menu with delegated prefix only, hides Disabled, and adds footer', () => {
    const { registered, pluginInfos } = sampleFixture();
    const commands = collectHelpCommands(registered, pluginInfos, '?').filter((c) => c.share);

    const { html } = renderHelpView('', {
      commands,
      plugins: pluginInfos,
      isOwner: false,
      displayPrefix: '?',
      config: DEFAULT_NEKO_CONFIG,
    });

    expect(html).toContain('Prefix: <code>?</code>');
    expect(html).not.toContain('Sudo/Share/Grant Prefixes:');
    expect(html).not.toContain('Disabled');
    expect(html).not.toContain('Stickers');
    expect(html).toContain('Everything: <code>?help all</code>');
    expect(html).toContain(`<blockquote>${NON_OWNER_FOOTER_TEXT}</blockquote>`);
  });

  it('navigates categories by number, key, title, disabled, and <category> <n>', () => {
    const { registered, pluginInfos } = sampleFixture();
    const commands = collectHelpCommands(registered, pluginInfos, '.');
    const baseOpts = {
      commands,
      plugins: pluginInfos,
      isOwner: true,
      displayPrefix: '.',
      config: DEFAULT_NEKO_CONFIG,
    };

    // Multi-plugin category (Core has Help + Ping) -> plugin chooser
    const core = renderHelpView('core', baseOpts);
    expect(core.html).toContain('🧭 <b>Core</b>');
    expect(core.html).toContain('Choose a plugin:');
    expect(core.html).toContain('<b>Help</b>');
    expect(core.html).toContain('<b>Ping</b>');

    // Single-plugin, multi-command category (Stickers) -> command list
    const stickers = renderHelpView('stickers', baseOpts);
    expect(stickers.html).toContain('🖼️ <b>Sticker</b>');
    expect(stickers.html).toContain('1. <code>.kang [pack] [emoji]</code>');
    expect(stickers.html).toContain('2. <code>.packs</code>');

    // Single-plugin, single-command category (AI & Tools -> ai) -> jumps straight to detail
    const aiByTitle = renderHelpView('AI & Tools', baseOpts);
    expect(aiByTitle.html).toContain('<b><code>.ai [-c &lt;n&gt;] [-s] &lt;prompt&gt;</code></b>');
    expect(aiByTitle.html).toContain('<b>Options:</b>');
    expect(aiByTitle.html).toContain('-c, --context, -ctx, -history &lt;n&gt;');
    expect(aiByTitle.html).toContain('<b>Examples:</b>');
    expect(aiByTitle.html).toContain('.ai hello');

    // Numbered category (1 = AI & Tools alphabetically)
    const num1 = renderHelpView('1', baseOpts);
    expect(num1.html).toContain('.ai');

    // `<category> <n>` (Stickers 2 -> packs detail)
    const stickers2 = renderHelpView('stickers 2', baseOpts);
    expect(stickers2.html).toContain('<b><code>.packs</code></b>');
    expect(stickers2.html).toContain('<code>.mypacks</code>');

    // `<category> <n>` on multi-plugin category (Core 3 -> ping)
    const core3 = renderHelpView('core 3', baseOpts);
    expect(core3.html).toContain('<b><code>.ping</code></b>');

    // Disabled category
    const disabled = renderHelpView('disabled', baseOpts);
    expect(disabled.html).toContain('⏸️ <b>Disabled plugins</b>');
    expect(disabled.html).toContain('<b>Todoist</b> — Disabled: TODOIST_API_TOKEN is missing');
    expect(disabled.html).toContain('<b>Demo</b> — Disabled: disabled');
    expect(disabled.html).toContain('Init boom &lt;bad&gt;');
  });

  it('supports plugin lookup, command/alias lookup, disambiguation, and unknown fallback', () => {
    const { registered, pluginInfos } = sampleFixture();
    const commands = collectHelpCommands(registered, pluginInfos, '.');
    const baseOpts = {
      commands,
      plugins: pluginInfos,
      isOwner: true,
      displayPrefix: '.',
      config: DEFAULT_NEKO_CONFIG,
    };

    // Plugin lookup (multi-command)
    const stickerPlug = renderHelpView('sticker', baseOpts);
    expect(stickerPlug.action).toBe('plugin:stickers:sticker');
    expect(stickerPlug.html).toContain('1. <code>.kang [pack] [emoji]</code>');

    // Alias lookup (`ask` -> ai)
    const aliasView = renderHelpView('ask', baseOpts);
    expect(aliasView.action).toBe('command:ai_tools:ai:ai');
    expect(aliasView.html).toContain('Ask an AI assistant a question.');
    expect(aliasView.html).toContain('<b>Aliases:</b> <code>.ask</code>');

    // Prefixed lookup (`.tts` -> say)
    const prefixedView = renderHelpView('.tts', baseOpts);
    expect(prefixedView.action).toBe('command:media:tts:say');
    expect(prefixedView.html).toContain('Synthesize speech.');

    // Disambiguation when two commands share an alias
    const dupPlugin = makePlugin('alt', 'Utility', 'Alt plugin.', [
      {
        trigger: 'alt_ask',
        aliases: ['ask'],
        description: 'Alternative ask command.',
        handler: noop,
      },
    ]);
    const withDup = collectHelpCommands(
      [...registered, { plugin: dupPlugin, command: dupPlugin.commands[0] }],
      pluginInfos,
      '.',
    );
    const disambig = renderHelpView('ask', { ...baseOpts, commands: withDup });
    expect(disambig.html).toContain('<b>Multiple commands named <code>ask</code></b>');
    expect(disambig.html).toContain('.ai');
    expect(disambig.html).toContain('.alt_ask');

    // Unknown command escapes HTML safely
    const unknown = renderHelpView('<script>', baseOpts);
    expect(unknown.html).toContain('❓ Unknown command <code>&lt;script&gt;</code>.');
    expect(unknown.html).toContain('<b>🐱 NekoUB — Help</b>');
  });

  it('caps `.help all` strictly at 3800 chars without splitting HTML tags', () => {
    const bigPlugin = makePlugin(
      'bulk',
      'Utility',
      'Many commands.',
      Array.from({ length: 120 }, (_, i) => ({
        trigger: `cmd_${i}`,
        description: `Long description for command number ${i} with extra details <tag> & info.`,
        handler: noop,
      })),
      'Bulk',
    );
    const commands = collectHelpCommands(
      bigPlugin.commands.map((command) => ({ plugin: bigPlugin, command })),
      [],
      '.',
    );

    const rendered = renderHelpAll(commands);
    expect(rendered.length).toBeLessThanOrEqual(MAX_HELP_TEXT);
    expect(rendered.endsWith('\n… (truncated)')).toBe(true);
    // Verify balanced HTML tags (no half-cut <code> or <b>)
    const openCode = (rendered.match(/<code>/g) ?? []).length;
    const closeCode = (rendered.match(/<\/code>/g) ?? []).length;
    expect(openCode).toBe(closeCode);
  });

  it('renders `.help managed` and `.help plugins` / `.plugins` status report', () => {
    const { registered, pluginInfos } = sampleFixture();
    const commands = collectHelpCommands(registered, pluginInfos, '.');

    const managed = renderHelpView('managed', {
      commands,
      plugins: pluginInfos,
      isOwner: true,
      displayPrefix: '.',
      config: DEFAULT_NEKO_CONFIG,
    });
    expect(managed.html).toContain('<b>Managed plugin commands</b>');
    expect(managed.html).toContain('Example: <code>.ai hello</code> — Simple prompt');

    const status = renderPluginsStatus(pluginInfos, commands);
    expect(status).toContain('<b>Public plugins:</b>');
    expect(status).toContain('Loaded: 9');
    expect(status).toContain('Not loaded: 3');
    expect(status).toContain('Total: 12');
    expect(status).toContain(`Total commands available: ${commands.length}`);
    expect(status).toContain('<blockquote>');
    expect(status).toContain('<b>todoist</b>: [skipped] TODOIST_API_TOKEN is missing');
    expect(status).toContain('<b>demo</b>: disabled');
    expect(status).toContain('<b>broken</b>: [failed] Init boom &lt;bad&gt;');
  });

  it('blocks non-owner without plugins access from reading plugin status via `,help plugins`', () => {
    const { registered, pluginInfos } = sampleFixture();
    const shareOnlyCommands = collectHelpCommands(registered, pluginInfos, '?').filter((c) => c.share);
    const res = renderHelpView('plugins', {
      commands: shareOnlyCommands,
      plugins: pluginInfos,
      isOwner: false,
      displayPrefix: '?',
      config: DEFAULT_NEKO_CONFIG,
    });
    expect(res.html).not.toContain('Public plugins notes');
    expect(res.html).toContain('Unknown command');
    expect(res.html).toContain(NON_OWNER_FOOTER_TEXT);
  });
});

// ---------------------------------------------------------------------------
// 4. Callback Encoding, Ownership & Keyboards
// ---------------------------------------------------------------------------

describe('callback ownership & 2-column keyboard', () => {
  it('encodes callback data <= 64 UTF-8 bytes and rejects oversized payloads', () => {
    const payload = encodeCallbackData('help', 101, 'root');
    expect(payload).toBe('help:101:root');
    expect(callbackBelongsToUser(payload, 101)).toBe(true);
    expect(callbackBelongsToUser(payload, 202)).toBe(false);

    for (const bad of ['help.root', 'help:NaN:root', 'other:101:root', 'help:101:', '', null, undefined]) {
      expect(callbackBelongsToUser(bad, 101)).toBe(false);
    }
    expect(callbackBelongsToUser(payload, null)).toBe(false);

    // Reject >64 ASCII bytes and >64 UTF-8 multibyte chars
    expect(() => encodeCallbackData('help', 101, 'x'.repeat(60))).toThrow(RangeError);
    expect(() => encodeCallbackData('help', 101, '🐱'.repeat(16))).toThrow(RangeError);
  });

  it('builds 2-column grid + Back buttons all bound to userId and <= 64 bytes', () => {
    const { registered, pluginInfos } = sampleFixture();
    const commands = collectHelpCommands(registered, pluginInfos, '.');
    const disabled = pluginInfos.filter((p) => p.status !== 'loaded');

    for (const page of [
      'root',
      'category:core',
      'category:stickers',
      'category:disabled',
      'plugin:core:help',
      'command:core:help:help',
      'command:ai_tools:ai:ai',
      'all',
    ]) {
      const rows = buildHelpKeyboard(page, 101, commands, disabled);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.length).toBeLessThanOrEqual(2);
        for (const btn of row) {
          expect(callbackBelongsToUser(btn.callbackData, 101)).toBe(true);
          expect(utf8ByteLength(btn.callbackData)).toBeLessThanOrEqual(64);
        }
      }
      if (page !== 'root') {
        const lastRow = rows[rows.length - 1];
        expect(lastRow[0].text).toContain('⬅️ Back');
      }
    }

    // Long trigger fallback to `detail:` stays within 64 bytes
    const longPlugin = makePlugin('very_long_sticker_management_plugin', 'Stickers', 'Long.', [
      { trigger: 'start_very_long_sticker_monitor_command', description: 'Long', handler: noop },
    ]);
    const longCmds = collectHelpCommands(
      [{ plugin: longPlugin, command: longPlugin.commands[0] }],
      [],
      '.',
    );
    const rows = buildHelpKeyboard(
      'plugin:stickers:very_long_sticker_management_plugin',
      123456789012,
      longCmds,
    );
    expect(rows[0][0].callbackData).toBe('help:123456789012:detail:stickers:0');
    expect(utf8ByteLength(rows[0][0].callbackData)).toBeLessThanOrEqual(64);

    // Converts cleanly to mtcute TL replyInlineMarkup
    const markup = toReplyInlineMarkup(rows);
    expect(markup?._).toBe('replyInlineMarkup');
    expect(markup?.rows[0]._).toBe('keyboardInlineButtonRow');
    expect(markup?.rows[0].buttons[0]._).toBe('keyboardInlineButton');
    expect(markup?.rows[0].buttons[0].type._).toBe('inlineButtonTypeCallback');
  });

  it('parses inline help query with optional actor:<id>', () => {
    expect(parseInlineHelpQuery('actor:42 stickers')).toEqual({ actorId: 42, args: 'stickers' });
    expect(parseInlineHelpQuery('actor:42')).toEqual({ actorId: 42, args: '' });
    expect(parseInlineHelpQuery('all')).toEqual({ actorId: null, args: 'all' });
    expect(parseInlineHelpQuery('')).toEqual({ actorId: null, args: '' });
  });
});

// ---------------------------------------------------------------------------
// 5. End-to-End Handler Execution (Direct + Inline Bot + Callbacks)
// ---------------------------------------------------------------------------

describe('helpPlugin handlers', () => {
  const helpHandler = helpPlugin.commands.find((c) => c.trigger === 'help')!.handler;
  const pluginsHandler = helpPlugin.commands.find((c) => c.trigger === 'plugins')!.handler;
  const inlineHandler = helpPlugin.botInlineQueries![0].handler;
  const callbackHandler = helpPlugin.botCallbacks![0].handler;

  function wireEngine(
    engine: Record<string, unknown>,
    accessStore: AccessStore,
  ) {
    const { registered, pluginInfos } = sampleFixture();
    engine.getAllCommands = vi.fn(() => registered);
    engine.getPlugins = vi.fn(() => pluginInfos);
    engine.stores = {
      access: accessStore,
      settings: { get: () => DEFAULT_NEKO_CONFIG },
    };
  }

  it('renders HTML via ctx.respond when botClient is null (owner and delegated)', async () => {
    const store = makeAccessStore({ shareUsers: [55] });

    // Owner (with Sharing Account Access unlocked)
    const ownerMock = mockContext({
      trigger: 'help',
      argsText: '',
      actorIsOwner: true,
      selfId: 999,
      config: { accessSharingUnlocked: true },
    });
    wireEngine(ownerMock.engine, store);
    await helpHandler(ownerMock.ctx);

    expect(ownerMock.raw.respond).toHaveBeenCalledTimes(1);
    expect(ownerMock.raw.respond).toHaveBeenCalledWith(
      expect.stringContaining('<b>🐱 NekoUB — Help</b>'),
      expect.objectContaining({ parseMode: 'html' }),
    );
    expect(ownerMock.responses[0]).toContain('Sudo/Share/Grant Prefixes:');

    // Delegated share user using '?'
    const shareMock = mockContext({
      trigger: 'help',
      argsText: '',
      actorIsOwner: false,
      accessRoute: 'share',
      selfId: 999,
      message: fakeMessage({ text: '?help', senderId: 55, isOutgoing: false }),
    });
    shareMock.raw.matchedPrefix = '?';
    wireEngine(shareMock.engine, store);
    await helpHandler(shareMock.ctx);

    expect(shareMock.raw.respond).toHaveBeenCalledTimes(1);
    expect(shareMock.raw.respond).toHaveBeenCalledWith(
      expect.stringContaining('Prefix: <code>?</code>'),
      expect.objectContaining({ parseMode: 'html' }),
    );
    expect(shareMock.responses[0]).toContain(NON_OWNER_FOOTER_TEXT);
    expect(shareMock.responses[0]).not.toContain('Stickers');
    expect(shareMock.responses[0]).not.toContain('Sudo/Share/Grant Prefixes:');
  });

  it('renders `.plugins` via ctx.respond with HTML parseMode', async () => {
    const store = makeAccessStore({});
    const mock = mockContext({ trigger: 'plugins', actorIsOwner: true, selfId: 999 });
    wireEngine(mock.engine, store);

    await pluginsHandler(mock.ctx);

    expect(mock.raw.respond).toHaveBeenCalledTimes(1);
    expect(mock.raw.respond).toHaveBeenCalledWith(
      expect.stringContaining('<b>Public plugins:</b>'),
      expect.objectContaining({ parseMode: 'html' }),
    );
    expect(mock.responses[0]).toContain('<blockquote>');
    expect(mock.responses[0]).toContain('TODOIST_API_TOKEN is missing');
  });

  it('delivers via inline bot when botClient is present and falls back to text on error', async () => {
    const store = makeAccessStore({ shareUsers: [55] });
    const mock = mockContext({
      trigger: 'help',
      argsText: 'stickers',
      actorIsOwner: false,
      accessRoute: 'share',
      selfId: 999,
      message: fakeMessage({ id: 77, chatId: -1001, text: '?help stickers', senderId: 55 }),
    });
    wireEngine(mock.engine, store);

    const getInlineBotResults = vi.fn(async () => ({
      _: 'messages.botResults' as const,
      queryId: 12345 as unknown as Long,
      results: [{ id: 'help-0' }],
    }));
    const sendInlineBotResult = vi.fn(async () => ({}));
    Object.assign(mock.client, { getInlineBotResults, sendInlineBotResult });

    const botClient = {
      getMe: vi.fn(async () => ({ id: 888, username: 'helperbot' })),
      call: vi.fn(async () => true),
    };
    (mock.raw as unknown as { botClient: unknown }).botClient = botClient;

    await helpHandler(mock.ctx);

    expect(getInlineBotResults).toHaveBeenCalledWith({
      bot: 'helperbot',
      peer: -1001,
      query: 'help actor:55 stickers',
    });
    expect(sendInlineBotResult).toHaveBeenCalledWith({
      peer: -1001,
      queryId: 12345,
      resultId: 'help-0',
      replyTo: 77,
    });
    expect(mock.raw.respond).not.toHaveBeenCalled();

    // Now test fallback when inline query fails
    getInlineBotResults.mockRejectedValueOnce(new Error('BOT_INLINE_DISABLED'));
    await helpHandler(mock.ctx);
    expect(mock.raw.respond).toHaveBeenCalledTimes(1);
    expect(mock.raw.respond).toHaveBeenCalledWith(
      expect.stringContaining(NON_OWNER_FOOTER_TEXT),
      expect.objectContaining({ parseMode: 'html' }),
    );
  });

  it('answers bot inline query using raw messages.setInlineBotResults with access filtering', async () => {
    const store = makeAccessStore({ shareUsers: [42] });
    const engine: Record<string, unknown> = {};
    wireEngine(engine, store);

    const botCall = vi.fn(async (_req: unknown) => true);
    const botClient = { call: botCall } as unknown as NekoClient;
    const userClient = { selfId: 999, getMe: vi.fn(async () => ({ id: 999 })) } as unknown as NekoClient;

    await inlineHandler({
      botClient,
      userClient,
      engine: engine as unknown as INekoEngine,
      queryId: 777 as unknown as Long,
      userId: 999,
      query: 'help actor:42',
      offset: '',
    });

    expect(botCall).toHaveBeenCalledTimes(1);
    const req = botCall.mock.calls[0][0] as unknown as tl.messages.RawSetInlineBotResultsRequest;
    expect(req._).toBe('messages.setInlineBotResults');
    expect(req.private).toBe(true);
    expect(req.cacheTime).toBe(0);
    expect(req.results).toHaveLength(1);
    const first = req.results[0] as tl.RawInputBotInlineResult;
    const msg = first.sendMessage as tl.RawInputBotInlineMessageText;
    expect(msg.message).toContain('NekoUB — Help');
    expect(msg.message).toContain(NON_OWNER_FOOTER_TEXT);
    expect(msg.message).not.toContain('Stickers');
    expect(msg.replyMarkup?._).toBe('replyInlineMarkup');
  });

  it('rejects foreign user clicks with ownership alert before editing', async () => {
    const store = makeAccessStore({});
    const engine: Record<string, unknown> = {};
    wireEngine(engine, store);

    const botCall = vi.fn(async (_req: unknown) => true);
    const botClient = { call: botCall } as unknown as NekoClient;
    const userClient = { selfId: 999 } as unknown as NekoClient;

    await callbackHandler({
      botClient,
      userClient,
      engine: engine as unknown as INekoEngine,
      queryId: 555 as unknown as Long,
      userId: 202,
      data: encodeCallbackData('help', 101, 'root'),
      inlineMessageId: { _: 'inputBotInlineMessageID' } as tl.TypeInputBotInlineMessageID,
    });

    expect(botCall).toHaveBeenCalledTimes(1);
    expect(botCall).toHaveBeenCalledWith({
      _: 'messages.setBotCallbackAnswer',
      queryId: 555,
      message: CALLBACK_OWNERSHIP_ALERT,
      alert: true,
      cacheTime: 0,
    });
  });

  it('updates inline and chat messages on valid callback clicks and rejects unavailable pages', async () => {
    const store = makeAccessStore({});
    const engine: Record<string, unknown> = {};
    wireEngine(engine, store);

    const botCall = vi.fn(async (_req: unknown) => true);
    const resolvePeer = vi.fn(async () => ({ _: 'inputPeerChat', chatId: 123 }));
    const botClient = { call: botCall, resolvePeer } as unknown as NekoClient;
    const userClient = { selfId: 999 } as unknown as NekoClient;

    // 1. Inline message navigation to Stickers category
    const inlineId = { _: 'inputBotInlineMessageID' } as tl.TypeInputBotInlineMessageID;
    await callbackHandler({
      botClient,
      userClient,
      engine: engine as unknown as INekoEngine,
      queryId: 1 as unknown as Long,
      userId: 999,
      data: encodeCallbackData('help', 999, 'category:stickers'),
      inlineMessageId: inlineId,
    });

    expect(botCall).toHaveBeenNthCalledWith(1, {
      _: 'messages.setBotCallbackAnswer',
      queryId: 1,
      cacheTime: 0,
    });
    const editInlineReq = botCall.mock.calls[1][0] as unknown as tl.messages.RawEditInlineBotMessageRequest;
    expect(editInlineReq._).toBe('messages.editInlineBotMessage');
    expect(editInlineReq.id).toBe(inlineId);
    expect(editInlineReq.message).toContain('.kang');
    expect(editInlineReq.replyMarkup?._).toBe('replyInlineMarkup');

    // 2. Regular chat message navigation back to root
    botCall.mockClear();
    await callbackHandler({
      botClient,
      userClient,
      engine: engine as unknown as INekoEngine,
      queryId: 2 as unknown as Long,
      userId: 999,
      data: encodeCallbackData('help', 999, 'root'),
      chatId: -123,
      messageId: 45,
    });

    expect(resolvePeer).toHaveBeenCalledWith(-123);
    const editMsgReq = botCall.mock.calls[1][0] as unknown as tl.messages.RawEditMessageRequest;
    expect(editMsgReq._).toBe('messages.editMessage');
    expect(editMsgReq.id).toBe(45);
    expect(editMsgReq.message).toContain('NekoUB — Help');

    // 3. Unavailable page alert
    botCall.mockClear();
    await callbackHandler({
      botClient,
      userClient,
      engine: engine as unknown as INekoEngine,
      queryId: 3 as unknown as Long,
      userId: 999,
      data: encodeCallbackData('help', 999, 'category:nonexistent'),
      inlineMessageId: inlineId,
    });

    expect(botCall).toHaveBeenCalledTimes(1);
    expect(botCall).toHaveBeenCalledWith({
      _: 'messages.setBotCallbackAnswer',
      queryId: 3,
      message: CALLBACK_UNAVAILABLE_ALERT,
      alert: true,
      cacheTime: 0,
    });

    // 4. MESSAGE_NOT_MODIFIED error on edit is swallowed cleanly
    botCall.mockReset();
    botCall.mockImplementationOnce(async () => true);
    botCall.mockRejectedValueOnce(new Error('MESSAGE_NOT_MODIFIED'));
    await expect(
      callbackHandler({
        botClient,
        userClient,
        engine: engine as unknown as INekoEngine,
        queryId: 4 as unknown as Long,
        userId: 999,
        data: encodeCallbackData('help', 999, 'root'),
        inlineMessageId: inlineId,
      }),
    ).resolves.toBeUndefined();
  });

  it('supports resolveCanonicalCommand fallback while still enforcing access control', async () => {
    const secretPlugin = makePlugin('secret', 'Utility', 'Secret.', [
      { trigger: 'secret', description: 'Owner-only secret.', ownerOnly: true, handler: noop },
    ]);
    const store = makeAccessStore({ sudoers: [42] });

    // Owner resolves it
    const ownerMock = mockContext({ trigger: 'help', argsText: 'secret', actorIsOwner: true, selfId: 999 });
    ownerMock.engine.getAllCommands = vi.fn(() => []);
    (ownerMock.engine as Record<string, unknown>).resolveCanonicalCommand = vi.fn(() => ({
      plugin: secretPlugin,
      command: secretPlugin.commands[0],
    }));
    ownerMock.engine.stores = { access: store, settings: { get: () => DEFAULT_NEKO_CONFIG } };
    await helpHandler(ownerMock.ctx);
    expect(ownerMock.responses[0]).toContain('Owner-only secret.');

    // Sudoer cannot bypass ownerOnly via resolveCanonicalCommand
    const sudoMock = mockContext({
      trigger: 'help',
      argsText: 'secret',
      actorIsOwner: false,
      accessRoute: 'sudo',
      selfId: 999,
      message: fakeMessage({ text: '#help secret', senderId: 42 }),
    });
    sudoMock.raw.matchedPrefix = '#';
    sudoMock.engine.getAllCommands = vi.fn(() => []);
    (sudoMock.engine as Record<string, unknown>).resolveCanonicalCommand = vi.fn(() => ({
      plugin: secretPlugin,
      command: secretPlugin.commands[0],
    }));
    sudoMock.engine.stores = { access: store, settings: { get: () => DEFAULT_NEKO_CONFIG } };
    await helpHandler(sudoMock.ctx);
    expect(sudoMock.responses[0]).not.toContain('Owner-only secret.');
    expect(sudoMock.responses[0]).toContain(NON_OWNER_FOOTER_TEXT);
  });
});
