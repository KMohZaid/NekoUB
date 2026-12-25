/**
 * NekoUB Core Help & Plugin Status plugin.
 *
 * Pure TypeScript (ZERO react / react-native / expo-* imports).
 * Ported faithfully from Python `plugins/help.py` + `core/access/policy.py`.
 */
import type { tl } from '@mtcute/core';
import { thtml } from '@mtcute/html-parser';
import {
  DEFAULT_NEKO_CONFIG,
  type AccessRoute,
  type AccessStore,
  type CommandAccessPolicy,
  type CommandDef,
  type CommandExample,
  type INekoEngine,
  type NekoConfig,
  type OptionDef,
  type Plugin,
  type PluginContext,
  type PluginRuntimeInfo,
} from '../../engine/types';
import { actorPrefix, allPrefixChars, errorMessage, escapeHtml, ownerPrefix } from './helpers';

// ---------------------------------------------------------------------------
// 1. Constants & Metadata
// ---------------------------------------------------------------------------

/** Keep safely under Telegram's 4096 UTF-16 limit (leaves room for footer). */
export const MAX_HELP_TEXT = 3800;

export const NON_OWNER_FOOTER_TEXT = 'NOTE: You can only see what you have access to use';
export const NON_OWNER_FOOTER_HTML = `<blockquote>${NON_OWNER_FOOTER_TEXT}</blockquote>`;
export const CALLBACK_OWNERSHIP_ALERT = 'This help menu belongs to someone else.';
export const CALLBACK_UNAVAILABLE_ALERT = 'That help page is no longer available.';
export const CALLBACK_UNEDITABLE_ALERT = 'This help message can no longer be updated.';

export interface CategoryMeta {
  readonly emoji: string;
  readonly title: string;
  readonly desc: string;
}

export const HELP_CATEGORIES: Readonly<Record<string, CategoryMeta>> = {
  Core: { emoji: '🧭', title: 'Core', desc: 'Basic bot commands.' },
  'AI & Tools': {
    emoji: '🤖',
    title: 'AI & Tools',
    desc: 'AI chat, web search, page reading, and translation.',
  },
  Utility: { emoji: '🧰', title: 'Utility', desc: 'Info and message helpers.' },
  Automations: { emoji: '⏰', title: 'Automations', desc: 'Keyword and scheduled messages.' },
  'Fun / Spam': { emoji: '🎉', title: 'Fun / Spam', desc: 'Repeat sending. Use responsibly.' },
  Stickers: { emoji: '🖼️', title: 'Stickers', desc: 'Kang stickers into your own packs.' },
  Productivity: { emoji: '✅', title: 'Productivity', desc: 'Tasks and personal workflow tools.' },
  Media: { emoji: '🎙️', title: 'Media', desc: 'Audio and media tools.' },
  Examples: { emoji: '🧪', title: 'Examples', desc: 'Example managed plugin.' },
  Disabled: { emoji: '⏸️', title: 'Disabled', desc: 'Plugins unavailable until configured.' },
};

const utf8Encoder = new TextEncoder();

// ---------------------------------------------------------------------------
// 2. Types
// ---------------------------------------------------------------------------

export interface AccessDecision {
  readonly allowed: boolean;
  readonly route: AccessRoute | 'delegated' | '';
  readonly isOwner: boolean;
}

export interface AuthorizeCommandParams {
  store: AccessStore | null | undefined;
  userId: number | null | undefined;
  ownerId: number | null | undefined;
  prefix: string;
  command: string;
  chatId?: number | null;
  sudo?: boolean;
  share?: boolean;
  grantable?: boolean;
  ownerOnly?: boolean;
  ownerPrefixes?: readonly string[] | string;
  delegatedPrefixes?: readonly string[] | string;
}

export interface HelpCommandEntry {
  readonly pluginId: string;
  readonly pluginDisplayName: string;
  readonly pluginCategory: string;
  readonly pluginDescription: string;
  readonly trigger: string;
  readonly aliases: readonly string[];
  readonly description: string;
  readonly usage?: string;
  readonly examples: readonly CommandExample[];
  readonly options: readonly OptionDef[];
  readonly sudo: boolean;
  readonly share: boolean;
  readonly grantable: boolean;
  readonly ownerOnly: boolean;
  readonly prefix: string;
}

export interface HelpPluginGroup {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly commands: readonly HelpCommandEntry[];
}

export interface HelpCategorySummary {
  readonly key: string;
  readonly title: string;
  readonly emoji: string;
  readonly desc: string;
  readonly commandCount: number;
  readonly disabledCount?: number;
}

export interface HelpButton {
  readonly text: string;
  readonly callbackData: string;
}

export type HelpKeyboardRows = HelpButton[][];

export interface RenderHelpOptions {
  readonly commands: readonly HelpCommandEntry[];
  readonly plugins?: readonly PluginRuntimeInfo[];
  readonly isOwner: boolean;
  readonly displayPrefix: string;
  readonly config: Pick<NekoConfig, 'cmdPrefix' | 'delegatedPrefix'> &
    Partial<Pick<NekoConfig, 'accessSharingUnlocked'>>;
  readonly allConfiguredPrefixes?: readonly string[];
  /** When true, unknown actions fall back silently to root (used by callbacks). */
  readonly strictCallbackAction?: boolean;
}

export interface RenderHelpResult {
  readonly html: string;
  readonly action: string;
  readonly valid: boolean;
}

// ---------------------------------------------------------------------------
// 3. Access Control (Spec 2.3 Exact Algorithm)
// ---------------------------------------------------------------------------

export function resolveCommandPolicy(policy: CommandAccessPolicy): {
  sudo: boolean;
  share: boolean;
  grantable: boolean;
} {
  if (policy.ownerOnly) {
    return { sudo: false, share: false, grantable: false };
  }
  return {
    sudo: policy.sudo ?? true,
    share: policy.share ?? false,
    grantable: policy.grantable ?? true,
  };
}

function toPrefixChars(
  prefixes: readonly string[] | string | undefined,
  fallback: string,
): string[] {
  if (prefixes === undefined) return [...fallback];
  if (typeof prefixes === 'string') return [...prefixes];
  return [...prefixes];
}

/**
 * Exact implementation of Spec 2.3 (`core/access/policy.py:authorize_command`).
 * Fail closed on any AccessStore error.
 */
export async function authorizeCommand(params: AuthorizeCommandParams): Promise<AccessDecision> {
  const { userId, ownerId, prefix, command, chatId, store } = params;
  const ownerPrefixes = toPrefixChars(params.ownerPrefixes, DEFAULT_NEKO_CONFIG.cmdPrefix);
  const delegatedPrefixes = toPrefixChars(
    params.delegatedPrefixes,
    DEFAULT_NEKO_CONFIG.delegatedPrefix,
  );

  // 1. Null userId → deny
  if (userId == null) {
    return { allowed: false, route: '', isOwner: false };
  }

  // 2. Owner check → allow iff prefix ∈ ownerPrefixes (bypasses role & ignore checks)
  if (ownerId != null && userId === ownerId) {
    return {
      allowed: ownerPrefixes.includes(prefix),
      route: 'owner',
      isOwner: true,
    };
  }

  // 3. Delegated prefix & store check → deny silently
  const isDelegatedPrefix = delegatedPrefixes.includes(prefix);
  if (!isDelegatedPrefix || store == null) {
    return {
      allowed: false,
      route: isDelegatedPrefix ? 'delegated' : '',
      isOwner: false,
    };
  }

  const policy = resolveCommandPolicy({
    sudo: params.sudo,
    share: params.share,
    grantable: params.grantable,
    ownerOnly: params.ownerOnly,
  });

  // 4-8. Query AccessStore, enforce ignored-chat (sudoer exempt), evaluate precedence, fail closed
  try {
    const isSudoer = Boolean(await store.isSudoer(userId));
    if (chatId != null && (await store.isIgnoredChat(chatId)) && !isSudoer) {
      return { allowed: false, route: 'delegated', isOwner: false };
    }

    const canSudo = policy.sudo && isSudoer;
    const canShare = policy.share && Boolean(await store.isShareUser(userId));
    const canGrant =
      policy.grantable && Boolean(await store.hasGrant(userId, command.toLowerCase()));

    const allowed = canSudo || canShare || canGrant;
    const route: AccessRoute | 'delegated' = canSudo
      ? 'sudo'
      : canShare
        ? 'share'
        : canGrant
          ? 'grant'
          : 'delegated';

    return { allowed, route, isOwner: false };
  } catch {
    return { allowed: false, route: 'delegated', isOwner: false };
  }
}

/**
 * Memoizes per-actor AccessStore reads for a single help rendering pass so filtering
 * N commands executes at most one store lookup per check while preserving exact
 * `authorizeCommand` semantics (including fail-closed error behavior).
 */
function createCachedAccessStore(store: AccessStore): AccessStore {
  const sudoCache = new Map<number, Promise<boolean>>();
  const shareCache = new Map<number, Promise<boolean>>();
  const ignoredCache = new Map<number, Promise<boolean>>();
  const grantSetCache = new Map<number, Promise<Set<string> | null>>();

  const loadGrantSet = (userId: number): Promise<Set<string> | null> => {
    let pending = grantSetCache.get(userId);
    if (!pending) {
      pending = (async () => {
        if (typeof store.listGrantsForUser !== 'function') return null;
        const list = await store.listGrantsForUser(userId);
        if (!Array.isArray(list)) return null;
        return new Set(list.map((cmd) => cmd.toLowerCase()));
      })();
      grantSetCache.set(userId, pending);
    }
    return pending;
  };

  return {
    ...store,
    isSudoer(userId: number): Promise<boolean> {
      let pending = sudoCache.get(userId);
      if (!pending) {
        pending = Promise.resolve().then(() => store.isSudoer(userId));
        sudoCache.set(userId, pending);
      }
      return pending;
    },
    isShareUser(userId: number): Promise<boolean> {
      let pending = shareCache.get(userId);
      if (!pending) {
        pending = Promise.resolve().then(() => store.isShareUser(userId));
        shareCache.set(userId, pending);
      }
      return pending;
    },
    isIgnoredChat(chatId: number): Promise<boolean> {
      let pending = ignoredCache.get(chatId);
      if (!pending) {
        pending = Promise.resolve().then(() => store.isIgnoredChat(chatId));
        ignoredCache.set(chatId, pending);
      }
      return pending;
    },
    async hasGrant(userId: number, command: string): Promise<boolean> {
      const grants = await loadGrantSet(userId);
      if (grants !== null) {
        return grants.has(command.toLowerCase());
      }
      return store.hasGrant(userId, command);
    },
  };
}

export interface FilterVisibleCommandsParams {
  readonly commands: readonly HelpCommandEntry[];
  readonly actorId: number | null | undefined;
  readonly ownerId: number | null | undefined;
  readonly prefix: string;
  readonly chatId?: number | null;
  readonly store: AccessStore | null | undefined;
  readonly config: Pick<NekoConfig, 'cmdPrefix' | 'delegatedPrefix'>;
}

/**
 * Filter commands to only those authorized for the actor via `authorizeCommand`,
 * tagging each visible command with the actor's active prefix.
 */
export async function filterVisibleCommands(
  params: FilterVisibleCommandsParams,
): Promise<HelpCommandEntry[]> {
  const { commands, actorId, ownerId, prefix, chatId, store, config } = params;

  if (actorId != null && ownerId != null && actorId === ownerId) {
    return commands.map((cmd) => ({ ...cmd, prefix }));
  }

  if (actorId == null || store == null) {
    return [];
  }

  const cachedStore = createCachedAccessStore(store);
  const visible: HelpCommandEntry[] = [];

  for (const cmd of commands) {
    const decision = await authorizeCommand({
      store: cachedStore,
      userId: actorId,
      ownerId,
      prefix,
      command: cmd.trigger,
      chatId,
      sudo: cmd.sudo,
      share: cmd.share,
      grantable: cmd.grantable,
      ownerOnly: cmd.ownerOnly,
      ownerPrefixes: config.cmdPrefix,
      delegatedPrefixes: config.delegatedPrefix,
    });
    if (decision.allowed) {
      visible.push({ ...cmd, prefix });
    }
  }

  return visible;
}

// ---------------------------------------------------------------------------
// 4. String & Formatting Helpers (Pure)
// ---------------------------------------------------------------------------

export function categoryKey(category: string): string {
  return category
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function titleCasePluginId(pluginId: string): string {
  return pluginId
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function firstDelegatedPrefix(config: Pick<NekoConfig, 'delegatedPrefix'>): string {
  return [...(config.delegatedPrefix || ',')][0] ?? ',';
}

export function summarizeDescription(desc: string, limit = 90): string {
  const clean = desc.trim();
  if (!clean) return '';
  const firstSentence = clean.split('. ')[0].replace(/\.+$/, '');
  if (firstSentence.length > limit) {
    return `${firstSentence.slice(0, limit).trimEnd()}…`;
  }
  return firstSentence;
}

/**
 * Format a command's usage string with the active prefix.
 * Handles both argument-only usage (`[<category>]`) and full-command usage (`.help [<category>]`).
 */
export function formatCommandUsage(
  cmd: Pick<HelpCommandEntry, 'prefix' | 'trigger' | 'usage'>,
  allPrefixes?: readonly string[],
): string {
  const usage = cmd.usage?.trim();
  if (!usage) {
    return `${cmd.prefix}${cmd.trigger}`;
  }

  const prefixSet = new Set(allPrefixes ?? ['.', '$', ',', '#', '?', cmd.prefix]);
  const triggerLower = cmd.trigger.toLowerCase();

  // Check if usage already begins with `<prefix><trigger>`
  const firstChar = [...usage][0] ?? '';
  if (prefixSet.has(firstChar)) {
    const rest = usage.slice(firstChar.length);
    if (
      rest.toLowerCase() === triggerLower ||
      rest.toLowerCase().startsWith(`${triggerLower} `)
    ) {
      return `${cmd.prefix}${rest}`;
    }
  }

  // Check if usage begins directly with `<trigger>` (e.g. `help [category]`)
  if (
    usage.toLowerCase() === triggerLower ||
    usage.toLowerCase().startsWith(`${triggerLower} `)
  ) {
    return `${cmd.prefix}${usage}`;
  }

  return `${cmd.prefix}${cmd.trigger} ${usage}`;
}

/**
 * Format an OptionDef's flags label (short, long, aliases, optional metavar).
 */
export function formatOptionLabel(option: OptionDef): string {
  const labels: string[] = [];
  if (option.short) {
    labels.push(option.short.startsWith('-') ? option.short : `-${option.short}`);
  }
  if (option.long) {
    labels.push(option.long.startsWith('-') ? option.long : `--${option.long}`);
  } else if (!option.short && (!option.aliases || option.aliases.length === 0)) {
    labels.push(`--${option.name.replace(/_/g, '-')}`);
  }
  if (option.aliases) {
    for (const alias of option.aliases) {
      if (!alias) continue;
      labels.push(alias.startsWith('-') ? alias : `-${alias}`);
    }
  }

  const unique = Array.from(new Set(labels));
  const base = unique.join(', ');
  if (option.metavar && option.action !== 'store_true' && option.action !== 'store_false') {
    return `${base} ${option.metavar}`;
  }
  return base;
}

/**
 * Render an example command string with the active prefix.
 * Supports `{cmd}`, leading configured prefix chars, or bare `<trigger> ...`.
 */
export function formatCommandExample(
  cmd: Pick<HelpCommandEntry, 'prefix' | 'trigger' | 'aliases'>,
  example: CommandExample,
  allPrefixes?: readonly string[],
): string {
  const raw = example.command.trim();
  if (!raw) return `${cmd.prefix}${cmd.trigger}`;

  if (raw.includes('{cmd}')) {
    return raw.replace(/\{cmd\}/g, `${cmd.prefix}${cmd.trigger}`);
  }

  const prefixSet = new Set(allPrefixes ?? ['.', '$', ',', '#', '?', cmd.prefix]);
  const firstChar = [...raw][0] ?? '';
  if (prefixSet.has(firstChar)) {
    return `${cmd.prefix}${raw.slice(firstChar.length)}`;
  }

  const names = [cmd.trigger, ...cmd.aliases].map((n) => n.toLowerCase());
  const firstWord = raw.split(/\s+/, 1)[0]?.toLowerCase() ?? '';
  if (names.includes(firstWord)) {
    return `${cmd.prefix}${raw}`;
  }

  return raw;
}

// ---------------------------------------------------------------------------
// 5. Command & Category Collection (Pure)
// ---------------------------------------------------------------------------

/**
 * Build normalized HelpCommandEntry list from engine registry, excluding non-loaded plugins.
 */
export function collectHelpCommands(
  registered: ReadonlyArray<{ plugin: Plugin; command: CommandDef }>,
  plugins: readonly PluginRuntimeInfo[],
  defaultPrefix: string,
): HelpCommandEntry[] {
  const pluginById = new Map<string, PluginRuntimeInfo>();
  const unavailableIds = new Set<string>();

  for (const info of plugins) {
    pluginById.set(info.id, info);
    if (info.status !== 'loaded') {
      unavailableIds.add(info.id);
    }
  }

  const entries: HelpCommandEntry[] = [];
  for (const { plugin, command } of registered) {
    if (unavailableIds.has(plugin.id)) continue;
    const info = pluginById.get(plugin.id);
    const policy = resolveCommandPolicy(command);
    entries.push({
      pluginId: plugin.id,
      pluginDisplayName: plugin.displayName || info?.displayName || titleCasePluginId(plugin.id),
      pluginCategory: plugin.category || info?.category || 'Other',
      pluginDescription: plugin.description || info?.description || '',
      trigger: command.trigger,
      aliases: command.aliases ?? [],
      description: command.description,
      usage: command.usage,
      examples: command.examples ?? [],
      options: command.options ?? [],
      sudo: policy.sudo,
      share: policy.share,
      grantable: policy.grantable,
      ownerOnly: Boolean(command.ownerOnly),
      prefix: defaultPrefix,
    });
  }

  return entries;
}

export function getNotLoadedPlugins(plugins: readonly PluginRuntimeInfo[]): PluginRuntimeInfo[] {
  return plugins
    .filter((p) => p.status !== 'loaded' && !p.hidden)
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { sensitivity: 'base' }));
}

export function categoriesForCommands(
  commands: readonly HelpCommandEntry[],
  disabledPlugins: readonly PluginRuntimeInfo[] = [],
): HelpCategorySummary[] {
  const grouped = new Map<string, { key: string; title: string; emoji: string; desc: string; count: number; disabledCount?: number }>();

  for (const cmd of commands) {
    const title = cmd.pluginCategory || 'Other';
    const key = categoryKey(title);
    const meta = HELP_CATEGORIES[title];
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      grouped.set(key, {
        key,
        title: meta?.title ?? title,
        emoji: meta?.emoji ?? '🧩',
        desc: meta?.desc ?? '',
        count: 1,
      });
    }
  }

  if (disabledPlugins.length > 0) {
    const disabledMeta = HELP_CATEGORIES.Disabled;
    grouped.set('disabled', {
      key: 'disabled',
      title: disabledMeta.title,
      emoji: disabledMeta.emoji,
      desc: disabledMeta.desc,
      count: 0,
      disabledCount: disabledPlugins.length,
    });
  }

  return Array.from(grouped.values())
    .map((item) => ({
      key: item.key,
      title: item.title,
      emoji: item.emoji,
      desc: item.desc,
      commandCount: item.count,
      disabledCount: item.disabledCount,
    }))
    .sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()));
}

export function pluginsForCategory(
  catKey: string,
  commands: readonly HelpCommandEntry[],
): HelpPluginGroup[] {
  const normalized = categoryKey(catKey);
  const grouped = new Map<
    string,
    { id: string; name: string; description: string; commands: HelpCommandEntry[] }
  >();

  for (const cmd of commands) {
    if (categoryKey(cmd.pluginCategory || 'Other') !== normalized) continue;
    let group = grouped.get(cmd.pluginId);
    if (!group) {
      group = {
        id: cmd.pluginId,
        name: cmd.pluginDisplayName || titleCasePluginId(cmd.pluginId),
        description: cmd.pluginDescription,
        commands: [],
      };
      grouped.set(cmd.pluginId, group);
    }
    group.commands.push(cmd);
  }

  return Array.from(grouped.values()).sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  );
}

function categoryCommandsFlat(
  catKey: string,
  commands: readonly HelpCommandEntry[],
): HelpCommandEntry[] {
  const plugins = pluginsForCategory(catKey, commands);
  const flat: HelpCommandEntry[] = [];
  for (const plugin of plugins) {
    flat.push(...plugin.commands);
  }
  return flat;
}

// ---------------------------------------------------------------------------
// 6. Pure HTML Renderers
// ---------------------------------------------------------------------------

function withFooter(html: string, isOwner: boolean): string {
  return isOwner ? html : `${html}\n\n${NON_OWNER_FOOTER_HTML}`;
}

export function renderHelpRoot(opts: {
  commands: readonly HelpCommandEntry[];
  plugins?: readonly PluginRuntimeInfo[];
  isOwner: boolean;
  displayPrefix: string;
  config: Pick<NekoConfig, 'cmdPrefix' | 'delegatedPrefix'> &
    Partial<Pick<NekoConfig, 'accessSharingUnlocked'>>;
}): string {
  const disabledPlugins = opts.isOwner ? getNotLoadedPlugins(opts.plugins ?? []) : [];
  const categories = categoriesForCommands(opts.commands, disabledPlugins);

  const distinctCommandPlugins = new Set(opts.commands.map((c) => c.pluginId)).size;
  const loadedPluginsCount =
    opts.isOwner && opts.plugins && opts.plugins.length > 0
      ? opts.plugins.filter((p) => p.status === 'loaded').length
      : distinctCommandPlugins;

  const prefixLines: string[] = [];
  if (opts.isOwner) {
    prefixLines.push(`Prefixes: <code>${escapeHtml(opts.config.cmdPrefix || '.')}</code>`);
    if (opts.config.accessSharingUnlocked !== false) {
      prefixLines.push(
        `Sudo/Share/Grant Prefixes: <code>${escapeHtml(opts.config.delegatedPrefix || ',#?')}</code>`,
      );
    }
  } else {
    prefixLines.push(`Prefix: <code>${escapeHtml(opts.displayPrefix)}</code>`);
  }

  const header = [
    '<b>🐱 NekoUB — Help</b>',
    ...prefixLines,
    `Plugins: <code>${loadedPluginsCount}</code>  •  Commands: <code>${opts.commands.length}</code>`,
  ].join('\n');

  const lines: string[] = [header, '', '<b>Categories</b>', ''];

  categories.forEach((cat, idx) => {
    const num = idx + 1;
    if (cat.key === 'disabled') {
      const count = cat.disabledCount ?? disabledPlugins.length;
      const unit = count === 1 ? 'plugin' : 'plugins';
      lines.push(`${num}. ${cat.emoji} <b>${escapeHtml(cat.title)}</b> — ${count} disabled ${unit}`);
      return;
    }
    const catPlugins = pluginsForCategory(cat.key, opts.commands);
    const pCount = catPlugins.length;
    const cCount = catPlugins.reduce((acc, p) => acc + p.commands.length, 0);
    const pUnit = pCount === 1 ? 'plugin' : 'plugins';
    const cUnit = cCount === 1 ? 'command' : 'commands';
    lines.push(
      `${num}. ${cat.emoji} <b>${escapeHtml(cat.title)}</b> — ${pCount} ${pUnit} (${cCount} ${cUnit})`,
    );
  });

  const pfx = escapeHtml(opts.displayPrefix);
  lines.push('', `Everything: <code>${pfx}help all</code>`, `Managed commands: <code>${pfx}help managed</code>`);

  return lines.join('\n');
}

export function renderHelpPlugin(
  category: Pick<HelpCategorySummary, 'key' | 'emoji' | 'title'>,
  plugin: HelpPluginGroup,
  displayPrefix: string,
  allPrefixes?: readonly string[],
): string {
  const lines: string[] = [`${category.emoji} <b>${escapeHtml(plugin.name)}</b>`];
  if (plugin.description) {
    lines.push(escapeHtml(plugin.description));
  }
  lines.push('');

  plugin.commands.forEach((cmd, idx) => {
    const usage = formatCommandUsage(cmd, allPrefixes);
    const short = cmd.description || 'Help details are not available yet.';
    lines.push(`${idx + 1}. <code>${escapeHtml(usage)}</code> — ${escapeHtml(short)}`);
    lines.push('');
  });

  lines.push(
    `Select a command below for details. Or use <code>${escapeHtml(displayPrefix)}help &lt;command&gt;</code>.`,
  );
  return lines.join('\n');
}

export function renderHelpCommandDetail(
  catKey: string,
  command: HelpCommandEntry,
  allPrefixes?: readonly string[],
): string {
  const usage = formatCommandUsage(command, allPrefixes);
  const lines: string[] = [
    `<b><code>${escapeHtml(usage)}</code></b>`,
    '',
    escapeHtml(command.description || 'No detailed help available.'),
  ];

  if (command.aliases.length > 0) {
    const aliasChips = command.aliases
      .map((alias) => `<code>${escapeHtml(command.prefix)}${escapeHtml(alias)}</code>`)
      .join(', ');
    lines.push('', `<b>Aliases:</b> ${aliasChips}`);
  }

  if (command.options.length > 0) {
    lines.push('', '<b>Options:</b>');
    for (const opt of command.options) {
      const label = formatOptionLabel(opt);
      const desc = opt.description || 'No description provided.';
      lines.push(`• <code>${escapeHtml(label)}</code> — ${escapeHtml(desc)}`);
    }
  }

  if (command.examples.length > 0) {
    lines.push('', '<b>Examples:</b>');
    for (const example of command.examples) {
      const renderedExample = formatCommandExample(command, example, allPrefixes);
      const suffix = example.description ? ` — ${escapeHtml(example.description)}` : '';
      lines.push(`• <code>${escapeHtml(renderedExample)}</code>${suffix}`);
    }
  }

  lines.push(
    '',
    `Use <code>${escapeHtml(command.prefix)}help ${escapeHtml(catKey)}</code> to go back.`,
  );
  return lines.join('\n');
}

export function renderHelpCategory(
  catKey: string,
  opts: {
    commands: readonly HelpCommandEntry[];
    plugins?: readonly PluginRuntimeInfo[];
    isOwner: boolean;
    displayPrefix: string;
    config: Pick<NekoConfig, 'cmdPrefix' | 'delegatedPrefix'>;
    allConfiguredPrefixes?: readonly string[];
  },
): string {
  const normalized = categoryKey(catKey);
  const disabledPlugins = opts.isOwner ? getNotLoadedPlugins(opts.plugins ?? []) : [];

  if (normalized === 'disabled' && opts.isOwner && disabledPlugins.length > 0) {
    const lines: string[] = [
      '⏸️ <b>Disabled plugins</b>',
      'Plugins unavailable until configured:',
      '',
    ];
    for (const p of disabledPlugins) {
      const name = p.displayName || titleCasePluginId(p.id);
      const note = p.note || p.status;
      lines.push(`• <b>${escapeHtml(name)}</b> — Disabled: ${escapeHtml(note)}`);
    }
    return lines.join('\n');
  }

  const categories = categoriesForCommands(opts.commands, disabledPlugins);
  const category = categories.find((c) => c.key === normalized);
  if (!category) {
    return renderHelpRoot(opts);
  }

  const catPlugins = pluginsForCategory(normalized, opts.commands);
  if (catPlugins.length === 0) {
    return renderHelpRoot(opts);
  }

  if (catPlugins.length > 1) {
    const lines: string[] = [`${category.emoji} <b>${escapeHtml(category.title)}</b>`];
    if (category.desc) {
      lines.push(escapeHtml(category.desc));
    }
    lines.push('', 'Choose a plugin:');
    for (const plugin of catPlugins) {
      lines.push(`• <b>${escapeHtml(plugin.name)}</b> — ${escapeHtml(plugin.description)}`);
    }
    return lines.join('\n');
  }

  if (catPlugins[0].commands.length === 1) {
    return renderHelpCommandDetail(
      normalized,
      catPlugins[0].commands[0],
      opts.allConfiguredPrefixes,
    );
  }

  return renderHelpPlugin(category, catPlugins[0], opts.displayPrefix, opts.allConfiguredPrefixes);
}

/**
 * Render flat `.help all` list grouped by category, strictly capped at `maxChars` (3800)
 * on clean line boundaries so HTML tags are never broken mid-tag.
 */
export function renderHelpAll(
  commands: readonly HelpCommandEntry[],
  allPrefixes?: readonly string[],
  maxChars = MAX_HELP_TEXT,
): string {
  const suffix = '\n… (truncated)';
  const categories = categoriesForCommands(commands);
  const lines: string[] = ['<b>🐱 NekoUB — All commands</b>', ''];

  for (const cat of categories) {
    if (cat.key === 'disabled') continue;
    lines.push(`${cat.emoji} <b>${escapeHtml(cat.title)}</b>`);
    for (const plugin of pluginsForCategory(cat.key, commands)) {
      for (const cmd of plugin.commands) {
        const usage = formatCommandUsage(cmd, allPrefixes);
        const summary = summarizeDescription(cmd.description);
        lines.push(`• <code>${escapeHtml(usage)}</code> — ${escapeHtml(summary)}`);
      }
    }
    lines.push('');
  }

  const full = lines.join('\n').trimEnd();
  if (full.length <= maxChars) {
    return full;
  }

  const budget = Math.max(0, maxChars - suffix.length);
  const kept: string[] = [];
  let length = 0;

  for (const line of lines) {
    const addition = kept.length === 0 ? line.length : line.length + 1;
    if (length + addition > budget) {
      break;
    }
    kept.push(line);
    length += addition;
  }

  return `${kept.join('\n').trimEnd()}${suffix}`;
}

export function renderHelpManaged(
  commands: readonly HelpCommandEntry[],
  allPrefixes?: readonly string[],
): string {
  const lines: string[] = ['<b>Managed plugin commands</b>', ''];
  for (const cmd of commands) {
    const usage = formatCommandUsage(cmd, allPrefixes);
    lines.push(
      `• <code>${escapeHtml(usage)}</code> — ${escapeHtml(cmd.description || cmd.pluginId)}`,
    );
    for (const example of cmd.examples) {
      const renderedExample = formatCommandExample(cmd, example, allPrefixes);
      const suffix = example.description ? ` — ${escapeHtml(example.description)}` : '';
      lines.push(`  Example: <code>${escapeHtml(renderedExample)}</code>${suffix}`);
    }
  }
  return lines.join('\n').trimEnd();
}

export function renderPluginsStatus(
  plugins: readonly PluginRuntimeInfo[],
  commands?: readonly HelpCommandEntry[],
): string {
  const visible = plugins.filter((p) => !p.hidden);
  const loaded = visible.filter((p) => p.status === 'loaded').length;
  const total = visible.length;
  const notLoaded = total - loaded;
  const availableCommands =
    commands !== undefined
      ? commands.length
      : visible.filter((p) => p.status === 'loaded').reduce((acc, p) => acc + p.commandCount, 0);

  const lines: string[] = [
    '<b>Public plugins:</b>',
    `Loaded: ${loaded}`,
    `Not loaded: ${notLoaded}`,
    `Total: ${total}`,
    `Total commands available: ${availableCommands}`,
  ];

  const notLoadedList = getNotLoadedPlugins(visible);
  if (notLoadedList.length > 0) {
    const notes = notLoadedList.map((p, idx) => {
      const statusLabel = p.note && p.note !== p.status ? `[${p.status}] ${p.note}` : p.note || p.status;
      return `${idx + 1}. <b>${escapeHtml(p.id)}</b>: ${escapeHtml(statusLabel)}`;
    });
    lines.push(
      '',
      '<b>Public plugins notes, for not loaded plugins:</b>',
      `<blockquote>${notes.join('\n')}</blockquote>`,
    );
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 7. Unified View Resolver (Commands, Categories, Plugins, Callbacks)
// ---------------------------------------------------------------------------

function lookupPlugin(
  name: string,
  commands: readonly HelpCommandEntry[],
): { catKey: string; category: HelpCategorySummary; plugin: HelpPluginGroup } | null {
  const normalized = name.toLowerCase();
  const categories = categoriesForCommands(commands);
  for (const cat of categories) {
    if (cat.key === 'disabled') continue;
    for (const plugin of pluginsForCategory(cat.key, commands)) {
      const candidates = new Set([
        plugin.id.toLowerCase(),
        plugin.name.toLowerCase(),
        plugin.name.replace(/\s+/g, '_').toLowerCase(),
      ]);
      if (candidates.has(normalized)) {
        return { catKey: cat.key, category: cat, plugin };
      }
    }
  }
  return null;
}

function lookupCommandsByName(
  rawName: string,
  commands: readonly HelpCommandEntry[],
  allPrefixes?: readonly string[],
): Array<{ catKey: string; command: HelpCommandEntry }> {
  const prefixSet = new Set(allPrefixes ?? ['.', '$', ',', '#', '?']);
  const trimmed = rawName.trim();
  const candidates = new Set<string>([trimmed.toLowerCase()]);
  const firstChar = [...trimmed][0] ?? '';
  if (prefixSet.has(firstChar) && trimmed.length > firstChar.length) {
    candidates.add(trimmed.slice(firstChar.length).toLowerCase());
  }

  const matches: Array<{ catKey: string; command: HelpCommandEntry }> = [];
  for (const cat of categoriesForCommands(commands)) {
    if (cat.key === 'disabled') continue;
    for (const plugin of pluginsForCategory(cat.key, commands)) {
      for (const cmd of plugin.commands) {
        const names = [cmd.trigger.toLowerCase(), ...cmd.aliases.map((a) => a.toLowerCase())];
        if (names.some((n) => candidates.has(n))) {
          matches.push({ catKey: cat.key, command: cmd });
        }
      }
    }
  }
  return matches;
}

function splitUpTo(text: string, delimiter: string, maxParts: number): string[] {
  const parts: string[] = [];
  let rest = text;
  for (let i = 0; i < maxParts - 1; i += 1) {
    const idx = rest.indexOf(delimiter);
    if (idx === -1) break;
    parts.push(rest.slice(0, idx));
    rest = rest.slice(idx + delimiter.length);
  }
  parts.push(rest);
  return parts;
}

/**
 * Pure dispatcher turning any help argument or callback action into rendered Telegram HTML
 * plus its canonical navigation action string for keyboard rendering.
 */
export function renderHelpView(args: string, opts: RenderHelpOptions): RenderHelpResult {
  const allPrefixes = opts.allConfiguredPrefixes ?? allPrefixChars(opts.config);
  const disabledPlugins = opts.isOwner ? getNotLoadedPlugins(opts.plugins ?? []) : [];
  const categories = categoriesForCommands(opts.commands, disabledPlugins);
  const arg = args.trim();

  const finish = (html: string, action: string, valid = true): RenderHelpResult => ({
    html: withFooter(html, opts.isOwner),
    action,
    valid,
  });

  // 1. Root
  if (!arg || arg === 'root') {
    return finish(renderHelpRoot(opts), 'root');
  }

  // 2. Callback / structured page actions
  if (arg.startsWith('category:')) {
    const key = categoryKey(arg.slice('category:'.length));
    const exists =
      (key === 'disabled' && opts.isOwner && disabledPlugins.length > 0) ||
      categories.some((c) => c.key === key);
    if (!exists) {
      return finish(renderHelpRoot(opts), 'root', !opts.strictCallbackAction);
    }
    const catPlugins = key === 'disabled' ? [] : pluginsForCategory(key, opts.commands);
    const resolvedAction =
      catPlugins.length === 1 && catPlugins[0].commands.length === 1
        ? `command:${key}:${catPlugins[0].id}:${catPlugins[0].commands[0].trigger}`
        : `category:${key}`;
    return finish(renderHelpCategory(key, { ...opts, allConfiguredPrefixes: allPrefixes }), resolvedAction);
  }

  if (arg.startsWith('plugin:')) {
    const parts = splitUpTo(arg, ':', 3);
    if (parts.length < 3) {
      return finish(renderHelpRoot(opts), 'root', false);
    }
    const key = categoryKey(parts[1]);
    const pluginId = parts[2];
    const cat = categories.find((c) => c.key === key);
    const plugin = pluginsForCategory(key, opts.commands).find((p) => p.id === pluginId);
    if (!cat || !plugin) {
      return finish(renderHelpRoot(opts), 'root', !opts.strictCallbackAction);
    }
    if (plugin.commands.length === 1) {
      const html = `${cat.emoji} <b>${escapeHtml(plugin.name)}</b>\n\n${renderHelpCommandDetail(key, plugin.commands[0], allPrefixes)}`;
      return finish(html, `command:${key}:${plugin.id}:${plugin.commands[0].trigger}`);
    }
    return finish(renderHelpPlugin(cat, plugin, opts.displayPrefix, allPrefixes), `plugin:${key}:${plugin.id}`);
  }

  if (arg.startsWith('command:')) {
    const parts = splitUpTo(arg, ':', 4);
    if (parts.length < 4) {
      return finish(renderHelpRoot(opts), 'root', false);
    }
    const key = categoryKey(parts[1]);
    const pluginId = parts[2];
    const trigger = parts[3];
    const plugin = pluginsForCategory(key, opts.commands).find((p) => p.id === pluginId);
    const cmd = plugin?.commands.find((c) => c.trigger.toLowerCase() === trigger.toLowerCase());
    if (!plugin || !cmd) {
      return finish(renderHelpRoot(opts), 'root', !opts.strictCallbackAction);
    }
    return finish(
      renderHelpCommandDetail(key, cmd, allPrefixes),
      `command:${key}:${plugin.id}:${cmd.trigger}`,
    );
  }

  if (arg.startsWith('detail:')) {
    const parts = splitUpTo(arg, ':', 3);
    if (parts.length < 3 || !/^\d+$/.test(parts[2])) {
      return finish(renderHelpRoot(opts), 'root', false);
    }
    const key = categoryKey(parts[1]);
    const idx = Number(parts[2]);
    const flat = categoryCommandsFlat(key, opts.commands);
    if (idx < 0 || idx >= flat.length) {
      return finish(renderHelpRoot(opts), 'root', !opts.strictCallbackAction);
    }
    const cmd = flat[idx];
    return finish(
      renderHelpCommandDetail(key, cmd, allPrefixes),
      `command:${key}:${cmd.pluginId}:${cmd.trigger}`,
    );
  }

  // 3. Special keywords: all / managed / plugins
  const lower = arg.toLowerCase();
  if (lower === 'all') {
    return finish(renderHelpAll(opts.commands, allPrefixes), 'all');
  }
  if (lower === 'managed') {
    return finish(renderHelpManaged(opts.commands, allPrefixes), 'managed');
  }
  if (lower === 'plugins') {
    const canSeePlugins =
      opts.isOwner || opts.commands.some((c) => c.trigger.toLowerCase() === 'plugins');
    if (canSeePlugins) {
      return finish(renderPluginsStatus(opts.plugins ?? [], opts.commands), 'plugins');
    }
    if (opts.strictCallbackAction) {
      return finish(renderHelpRoot(opts), 'root', false);
    }
    const unknown = `❓ Unknown command <code>${escapeHtml(arg)}</code>.\n\n${renderHelpRoot(opts)}`;
    return finish(unknown, 'root');
  }

  if (opts.strictCallbackAction) {
    return finish(renderHelpRoot(opts), 'root', false);
  }

  // 4. Parse free-form arguments: `<n|category> [<n>]`, `<plugin> [<n>]`, `<command|alias>`
  const tokens = arg.split(/\s+/);
  const firstLower = tokens[0].toLowerCase();
  const lastToken = tokens[tokens.length - 1];
  const hasTrailingIndex = tokens.length >= 2 && /^\d+$/.test(lastToken);

  // 4a. Check `<category> <n>` (including multi-word category names like `AI & Tools 1` or numeric `1 2`)
  if (hasTrailingIndex) {
    const index1 = Number(lastToken);
    const catQuery = tokens.slice(0, -1).join(' ');
    const matchedCat = resolveCategoryFromQuery(catQuery, categories);
    if (matchedCat) {
      const flat = categoryCommandsFlat(matchedCat.key, opts.commands);
      if (index1 >= 1 && index1 <= flat.length) {
        const cmd = flat[index1 - 1];
        return finish(
          renderHelpCommandDetail(matchedCat.key, cmd, allPrefixes),
          `command:${matchedCat.key}:${cmd.pluginId}:${cmd.trigger}`,
        );
      }
      return finish(
        renderHelpCategory(matchedCat.key, { ...opts, allConfiguredPrefixes: allPrefixes }),
        `category:${matchedCat.key}`,
      );
    }

    // Also support `<plugin> <n>`
    const pluginMatch = lookupPlugin(catQuery, opts.commands);
    if (pluginMatch) {
      if (index1 >= 1 && index1 <= pluginMatch.plugin.commands.length) {
        const cmd = pluginMatch.plugin.commands[index1 - 1];
        return finish(
          renderHelpCommandDetail(pluginMatch.catKey, cmd, allPrefixes),
          `command:${pluginMatch.catKey}:${pluginMatch.plugin.id}:${cmd.trigger}`,
        );
      }
      return finish(
        renderHelpPlugin(pluginMatch.category, pluginMatch.plugin, opts.displayPrefix, allPrefixes),
        `plugin:${pluginMatch.catKey}:${pluginMatch.plugin.id}`,
      );
    }
  }

  // 4b. Exact full-string plugin lookup (single or multi-word displayName)
  const pluginMatch = lookupPlugin(arg, opts.commands) ?? (tokens.length === 1 ? lookupPlugin(firstLower, opts.commands) : null);
  if (pluginMatch) {
    const { catKey, category, plugin } = pluginMatch;
    if (plugin.commands.length === 1) {
      const cmd = plugin.commands[0];
      const detail = renderHelpCommandDetail(catKey, cmd, allPrefixes);
      return finish(
        `${category.emoji} <b>${escapeHtml(plugin.name)}</b>\n\n${detail}`,
        `command:${catKey}:${plugin.id}:${cmd.trigger}`,
      );
    }
    return finish(
      renderHelpPlugin(category, plugin, opts.displayPrefix, allPrefixes),
      `plugin:${catKey}:${plugin.id}`,
    );
  }

  // 4c. Category lookup by 1-based number, key, or title (single-word or multi-word)
  const matchedCat = resolveCategoryFromQuery(arg, categories);
  if (matchedCat) {
    const catPlugins =
      matchedCat.key === 'disabled' ? [] : pluginsForCategory(matchedCat.key, opts.commands);
    const resolvedAction =
      catPlugins.length === 1 && catPlugins[0].commands.length === 1
        ? `command:${matchedCat.key}:${catPlugins[0].id}:${catPlugins[0].commands[0].trigger}`
        : `category:${matchedCat.key}`;
    return finish(
      renderHelpCategory(matchedCat.key, { ...opts, allConfiguredPrefixes: allPrefixes }),
      resolvedAction,
    );
  }

  // 4d. Command or alias lookup (with disambiguation)
  const cmdMatches = lookupCommandsByName(tokens[0], opts.commands, allPrefixes);
  if (cmdMatches.length === 1) {
    const { catKey, command } = cmdMatches[0];
    return finish(
      renderHelpCommandDetail(catKey, command, allPrefixes),
      `command:${catKey}:${command.pluginId}:${command.trigger}`,
    );
  }
  if (cmdMatches.length > 1) {
    const lines: string[] = [
      `<b>Multiple commands named <code>${escapeHtml(tokens[0])}</code></b>`,
      '',
    ];
    for (const { command } of cmdMatches) {
      const usage = formatCommandUsage(command, allPrefixes);
      lines.push(
        `• <code>${escapeHtml(usage)}</code> — ${escapeHtml(command.description || command.pluginDisplayName)}`,
      );
    }
    return finish(lines.join('\n'), 'root');
  }

  // 4e. Unknown command fallback
  const unknownHtml = `❓ Unknown command <code>${escapeHtml(tokens[0])}</code>.\n\n${renderHelpRoot(opts)}`;
  return finish(unknownHtml, 'root');
}

function resolveCategoryFromQuery(
  query: string,
  categories: readonly HelpCategorySummary[],
): HelpCategorySummary | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (num >= 1 && num <= categories.length) {
      return categories[num - 1];
    }
    return null;
  }

  const lower = trimmed.toLowerCase();
  const key = categoryKey(trimmed);
  return (
    categories.find((c) => c.key === key || c.title.toLowerCase() === lower) ?? null
  );
}

// ---------------------------------------------------------------------------
// 8. Inline Callback Encoding, Ownership & Keyboard Builder (Pure)
// ---------------------------------------------------------------------------

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

/**
 * Encode a help callback bound to its initiating user: `help:<userId>:<action>`.
 * Strictly enforces Telegram's 64-byte UTF-8 callback_data limit.
 */
export function encodeCallbackData(namespace: string, userId: number, action: string): string {
  const payload = `${namespace}:${userId}:${action}`;
  const byteLen = utf8ByteLength(payload);
  if (byteLen > 64) {
    throw new RangeError(
      `Help callback data exceeds Telegram's 64-byte limit (${byteLen} bytes): ${payload}`,
    );
  }
  return payload;
}

/**
 * Verify that callback data is a well-formed `help:<userId>:<action>` bound to `userId`.
 */
export function callbackBelongsToUser(
  data: string | null | undefined,
  userId: number | null | undefined,
): boolean {
  if (typeof data !== 'string' || userId == null) return false;
  const firstColon = data.indexOf(':');
  if (firstColon === -1) return false;
  const secondColon = data.indexOf(':', firstColon + 1);
  if (secondColon === -1) return false;
  const namespace = data.slice(0, firstColon);
  const rawUid = data.slice(firstColon + 1, secondColon);
  const action = data.slice(secondColon + 1);
  return (
    namespace === 'help' &&
    /^\d+$/.test(rawUid) &&
    Number(rawUid) === userId &&
    action.length > 0
  );
}

export function parseCallbackAction(data: string): string | null {
  const firstColon = data.indexOf(':');
  if (firstColon === -1) return null;
  const secondColon = data.indexOf(':', firstColon + 1);
  if (secondColon === -1) return null;
  const action = data.slice(secondColon + 1);
  return action.length > 0 ? action : null;
}

/**
 * Parse inline query tail after `help`: extracts optional `actor:<id>` and remaining args.
 */
export function parseInlineHelpQuery(tail: string): { args: string; actorId: number | null } {
  const trimmed = tail.trim();
  const match = /^actor:(\d+)(?:\s+(.*))?$/.exec(trimmed);
  if (!match) {
    return { args: trimmed, actorId: null };
  }
  return {
    args: (match[2] ?? '').trim(),
    actorId: Number(match[1]),
  };
}

function chunkButtons2(buttons: readonly HelpButton[]): HelpKeyboardRows {
  const rows: HelpKeyboardRows = [];
  for (let i = 0; i < buttons.length; i += 2) {
    rows.push(buttons.slice(i, i + 2));
  }
  return rows;
}

function encodeCommandCallback(
  userId: number,
  catKey: string,
  pluginId: string,
  trigger: string,
  flatIndex: number,
): string {
  const preferred = `command:${catKey}:${pluginId}:${trigger}`;
  if (utf8ByteLength(`help:${userId}:${preferred}`) <= 64) {
    return encodeCallbackData('help', userId, preferred);
  }
  return encodeCallbackData('help', userId, `detail:${catKey}:${flatIndex}`);
}

/**
 * Build a 2-column inline keyboard grid + Back button bound to `userId`.
 */
export function buildHelpKeyboard(
  current: string,
  userId: number,
  commands: readonly HelpCommandEntry[],
  disabledPlugins: readonly PluginRuntimeInfo[] = [],
  allPrefixes?: readonly string[],
): HelpKeyboardRows {
  const cb = (action: string): string => encodeCallbackData('help', userId, action);
  const parts = current.split(':');
  const head = parts[0];

  if (head === 'detail' || head === 'command') {
    const catKey = parts[1] ?? '';
    const pluginId = head === 'command' && parts.length >= 4 ? parts[2] : undefined;
    const catPlugins = pluginsForCategory(catKey, commands);
    const plugin = pluginId ? catPlugins.find((p) => p.id === pluginId) : undefined;
    if (plugin && plugin.commands.length > 1) {
      return [[{ text: `⬅️ Back to ${plugin.name}`, callbackData: cb(`plugin:${catKey}:${plugin.id}`) }]];
    }
    if (catPlugins.length > 1) {
      return [[{ text: '⬅️ Back to plugins', callbackData: cb(`category:${catKey}`) }]];
    }
    return [[{ text: '⬅️ Back to categories', callbackData: cb('root') }]];
  }

  if (head === 'category' && parts.length >= 2) {
    const catKey = parts[1];
    if (catKey === 'disabled') {
      return [[{ text: '⬅️ Back to categories', callbackData: cb('root') }]];
    }
    const catPlugins = pluginsForCategory(catKey, commands);
    if (catPlugins.length === 1 && catPlugins[0].commands.length === 1) {
      return [[{ text: '⬅️ Back to categories', callbackData: cb('root') }]];
    }
    let buttons: HelpButton[] = [];
    if (catPlugins.length > 1) {
      buttons = catPlugins.map((plugin) => ({
        text: plugin.name,
        callbackData: cb(`plugin:${catKey}:${plugin.id}`),
      }));
    } else if (catPlugins.length === 1) {
      const plugin = catPlugins[0];
      buttons = plugin.commands.map((cmd, idx) => ({
        text: `${idx + 1}. ${formatCommandUsage(cmd, allPrefixes)}`,
        callbackData: encodeCommandCallback(userId, catKey, plugin.id, cmd.trigger, idx),
      }));
    }
    const rows = chunkButtons2(buttons);
    rows.push([{ text: '⬅️ Back to categories', callbackData: cb('root') }]);
    return rows;
  }

  if (head === 'plugin' && parts.length >= 3) {
    const [, catKey, pluginId] = splitUpTo(current, ':', 3);
    const catPlugins = pluginsForCategory(catKey, commands);
    const plugin = catPlugins.find((p) => p.id === pluginId);
    const flat = categoryCommandsFlat(catKey, commands);

    const buttons: HelpButton[] = plugin
      ? plugin.commands.map((cmd, idx) => {
          const flatIndex = flat.findIndex(
            (c) => c.pluginId === plugin.id && c.trigger === cmd.trigger,
          );
          return {
            text: `${idx + 1}. ${cmd.prefix}${cmd.trigger}`,
            callbackData: encodeCommandCallback(
              userId,
              catKey,
              plugin.id,
              cmd.trigger,
              flatIndex >= 0 ? flatIndex : idx,
            ),
          };
        })
      : [];

    const rows = chunkButtons2(buttons);
    const backLabel = catPlugins.length > 1 ? '⬅️ Back to plugins' : '⬅️ Back to categories';
    const backAction = catPlugins.length > 1 ? `category:${catKey}` : 'root';
    rows.push([{ text: backLabel, callbackData: cb(backAction) }]);
    return rows;
  }

  if (head === 'all' || head === 'managed' || head === 'plugins') {
    return [[{ text: '⬅️ Back to categories', callbackData: cb('root') }]];
  }

  // Root: 2-column category grid
  const categories = categoriesForCommands(commands, disabledPlugins);
  const buttons: HelpButton[] = categories.map((cat) => ({
    text: `${cat.emoji} ${cat.title}`,
    callbackData: cb(`category:${cat.key}`),
  }));
  return chunkButtons2(buttons);
}

/**
 * Convert pure HelpKeyboardRows into raw `@mtcute/core` TL `replyInlineMarkup`.
 */
export function toReplyInlineMarkup(
  rows: HelpKeyboardRows,
): tl.RawReplyInlineMarkup | undefined {
  if (rows.length === 0) return undefined;
  return {
    _: 'replyInlineMarkup',
    rows: rows.map((row) => ({
      _: 'keyboardInlineButtonRow',
      buttons: row.map((btn) => ({
        _: 'keyboardInlineButton',
        text: btn.text,
        type: {
          _: 'inlineButtonTypeCallback',
          data: utf8Encoder.encode(btn.callbackData),
        },
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// 9. Engine Integration Helpers
// ---------------------------------------------------------------------------

function safeGetPlugins(engine: INekoEngine): PluginRuntimeInfo[] {
  if (typeof engine.getPlugins === 'function') {
    return engine.getPlugins();
  }
  return [];
}

function safeGetConfig(engine: INekoEngine, fallback?: NekoConfig): NekoConfig {
  if (fallback) return fallback;
  try {
    const settings = engine.stores?.settings;
    if (settings && typeof settings.get === 'function') {
      return settings.get();
    }
  } catch {
    // fallback below
  }
  return DEFAULT_NEKO_CONFIG;
}

export async function renderHelpForActor(params: {
  engine: INekoEngine;
  args: string;
  actorId: number | null | undefined;
  ownerId: number | null | undefined;
  usedPrefix: string;
  chatId?: number | null;
  config: NekoConfig;
  strictCallbackAction?: boolean;
}): Promise<{
  result: RenderHelpResult;
  visible: HelpCommandEntry[];
  disabledPlugins: PluginRuntimeInfo[];
  isOwner: boolean;
}> {
  const { engine, args, actorId, ownerId, usedPrefix, chatId, config, strictCallbackAction } =
    params;
  const isOwner = actorId != null && ownerId != null && actorId === ownerId;
  const plugins = safeGetPlugins(engine);
  const registered = typeof engine.getAllCommands === 'function' ? [...engine.getAllCommands()] : [];
  const trimmedArgs = args.trim();
  if (
    trimmedArgs &&
    !/\s/.test(trimmedArgs) &&
    !trimmedArgs.includes(':') &&
    typeof engine.resolveCanonicalCommand === 'function'
  ) {
    const resolved = engine.resolveCanonicalCommand(trimmedArgs);
    if (
      resolved &&
      !registered.some(
        (item) =>
          item.plugin.id === resolved.plugin.id &&
          item.command.trigger === resolved.command.trigger,
      )
    ) {
      registered.push(resolved);
    }
  }
  const allCommands = collectHelpCommands(registered, plugins, usedPrefix);

  const accessStore = engine.stores?.access ?? null;
  const visible = await filterVisibleCommands({
    commands: allCommands,
    actorId,
    ownerId,
    prefix: usedPrefix,
    chatId,
    store: accessStore,
    config,
  });

  const disabledPlugins = isOwner ? getNotLoadedPlugins(plugins) : [];
  const result = renderHelpView(args, {
    commands: visible,
    plugins,
    isOwner,
    displayPrefix: usedPrefix,
    config,
    allConfiguredPrefixes: allPrefixChars(config),
    strictCallbackAction,
  });

  return { result, visible, disabledPlugins, isOwner };
}

async function resolveOwnerId(userClient: {
  readonly selfId: number | null;
  getMe(): Promise<{ id: number }>;
}): Promise<number | null> {
  if (userClient.selfId != null) return userClient.selfId;
  try {
    const me = await userClient.getMe();
    return me.id;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 10. Command, Inline Query & Callback Handlers
// ---------------------------------------------------------------------------

async function handleHelpCommand(ctx: PluginContext): Promise<void> {
  const helpArgs = ctx.argsText.trim();
  const actorId = ctx.actorIsOwner
    ? (ctx.client.selfId ?? ctx.senderId)
    : ctx.senderId;

  // 1. Optional Assistant Bot interactive inline menu path
  if (ctx.botClient !== null) {
    try {
      const botMe = await ctx.botClient.getMe();
      if (!botMe.username) {
        throw new Error('Assistant bot has no username');
      }
      const query =
        actorId != null
          ? `help actor:${actorId}${helpArgs ? ` ${helpArgs}` : ''}`
          : `help${helpArgs ? ` ${helpArgs}` : ''}`;

      const results = await ctx.client.getInlineBotResults({
        bot: botMe.username,
        peer: ctx.chatId,
        query,
      });

      if (!results.results || results.results.length === 0) {
        throw new Error('Assistant bot returned no help result');
      }

      await ctx.client.sendInlineBotResult({
        peer: ctx.chatId,
        queryId: results.queryId,
        resultId: results.results[0].id,
        replyTo: ctx.message.id,
      });
      return;
    } catch (err) {
      ctx.log('INFO', `[HELP] Inline delivery unavailable: ${errorMessage(err)}`);
    }
  }

  // 2. Direct HTML text fallback (default without botClient)
  const ownerId = ctx.actorIsOwner
    ? (actorId ?? (await resolveOwnerId(ctx.client)))
    : await resolveOwnerId(ctx.client);

  const usedPrefix = actorPrefix(ctx);
  const { result } = await renderHelpForActor({
    engine: ctx.engine,
    args: helpArgs,
    actorId,
    ownerId,
    usedPrefix,
    chatId: ctx.chatId,
    config: ctx.config,
  });

  await ctx.respond(result.html, { parseMode: 'html', disableWebPreview: true });
}

async function handlePluginsCommand(ctx: PluginContext): Promise<void> {
  const plugins = safeGetPlugins(ctx.engine);
  const registered =
    typeof ctx.engine.getAllCommands === 'function' ? ctx.engine.getAllCommands() : [];
  const usedPrefix = actorPrefix(ctx);
  const allCommands = collectHelpCommands(registered, plugins, usedPrefix);

  let html = renderPluginsStatus(plugins, allCommands);
  if (!ctx.actorIsOwner) {
    html = withFooter(html, false);
  }
  await ctx.respond(html, { parseMode: 'html', disableWebPreview: true });
}

async function handleHelpInlineQuery(ctx: {
  botClient: NonNullable<PluginContext['botClient']>;
  userClient: PluginContext['client'];
  engine: INekoEngine;
  queryId: Parameters<
    NonNullable<Plugin['botInlineQueries']>[number]['handler']
  >[0]['queryId'];
  userId: number;
  query: string;
  offset: string;
}): Promise<void> {
  const trimmed = ctx.query.trim();
  if (!/^help(?:\s|$|\.)/i.test(trimmed)) {
    return;
  }

  let tail = '';
  if (trimmed.toLowerCase().startsWith('help.')) {
    tail = trimmed.slice(5);
  } else {
    const spaceIdx = trimmed.search(/\s/);
    tail = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1);
  }

  const parsed = parseInlineHelpQuery(tail);
  const actorId = parsed.actorId ?? ctx.userId;
  const ownerId = await resolveOwnerId(ctx.userClient);
  const config = safeGetConfig(ctx.engine);
  const isOwner = actorId != null && ownerId != null && actorId === ownerId;
  const usedPrefix = isOwner ? ownerPrefix(config) : firstDelegatedPrefix(config);

  const { result, visible, disabledPlugins } = await renderHelpForActor({
    engine: ctx.engine,
    args: parsed.args,
    actorId,
    ownerId,
    usedPrefix,
    chatId: null,
    config,
  });

  const parsedText = thtml(result.html);
  const keyboardRows = buildHelpKeyboard(
    result.action,
    actorId,
    visible,
    disabledPlugins,
    allPrefixChars(config),
  );
  const replyMarkup = toReplyInlineMarkup(keyboardRows);

  await ctx.botClient.call({
    _: 'messages.setInlineBotResults',
    queryId: ctx.queryId,
    private: true,
    cacheTime: 0,
    results: [
      {
        _: 'inputBotInlineResult',
        id: 'help-0',
        type: 'article',
        title: 'NekoUB help',
        description: parsed.args ? `Help: ${parsed.args}` : 'Open help menu',
        sendMessage: {
          _: 'inputBotInlineMessageText',
          message: parsedText.text,
          entities: parsedText.entities,
          noWebpage: true,
          replyMarkup,
        },
      },
    ],
  });
}

async function handleHelpCallback(ctx: {
  botClient: NonNullable<PluginContext['botClient']>;
  userClient: PluginContext['client'];
  engine: INekoEngine;
  queryId: Parameters<
    NonNullable<Plugin['botCallbacks']>[number]['handler']
  >[0]['queryId'];
  userId: number;
  data: string;
  inlineMessageId?: tl.TypeInputBotInlineMessageID;
  chatId?: number;
  messageId?: number;
}): Promise<void> {
  // 1. Strict ownership enforcement before any rendering or message mutation
  if (!callbackBelongsToUser(ctx.data, ctx.userId)) {
    await ctx.botClient.call({
      _: 'messages.setBotCallbackAnswer',
      queryId: ctx.queryId,
      message: CALLBACK_OWNERSHIP_ALERT,
      alert: true,
      cacheTime: 0,
    });
    return;
  }

  const action = parseCallbackAction(ctx.data);
  if (!action) {
    await ctx.botClient.call({
      _: 'messages.setBotCallbackAnswer',
      queryId: ctx.queryId,
      message: CALLBACK_UNAVAILABLE_ALERT,
      alert: true,
      cacheTime: 0,
    });
    return;
  }

  const ownerId = await resolveOwnerId(ctx.userClient);
  const config = safeGetConfig(ctx.engine);
  const isOwner = ownerId != null && ctx.userId === ownerId;
  const usedPrefix = isOwner ? ownerPrefix(config) : firstDelegatedPrefix(config);

  const { result, visible, disabledPlugins } = await renderHelpForActor({
    engine: ctx.engine,
    args: action,
    actorId: ctx.userId,
    ownerId,
    usedPrefix,
    chatId: ctx.chatId ?? null,
    config,
    strictCallbackAction: true,
  });

  if (!result.valid) {
    await ctx.botClient.call({
      _: 'messages.setBotCallbackAnswer',
      queryId: ctx.queryId,
      message: CALLBACK_UNAVAILABLE_ALERT,
      alert: true,
      cacheTime: 0,
    });
    return;
  }

  if (!ctx.inlineMessageId && (ctx.chatId == null || ctx.messageId == null)) {
    await ctx.botClient.call({
      _: 'messages.setBotCallbackAnswer',
      queryId: ctx.queryId,
      message: CALLBACK_UNEDITABLE_ALERT,
      alert: true,
      cacheTime: 0,
    });
    return;
  }

  const parsedText = thtml(result.html);
  const keyboardRows = buildHelpKeyboard(
    result.action,
    ctx.userId,
    visible,
    disabledPlugins,
    allPrefixChars(config),
  );
  const replyMarkup = toReplyInlineMarkup(keyboardRows);

  await ctx.botClient.call({
    _: 'messages.setBotCallbackAnswer',
    queryId: ctx.queryId,
    cacheTime: 0,
  });

  try {
    if (ctx.inlineMessageId) {
      await ctx.botClient.call({
        _: 'messages.editInlineBotMessage',
        id: ctx.inlineMessageId,
        message: parsedText.text,
        entities: parsedText.entities,
        noWebpage: true,
        replyMarkup,
      });
    } else if (ctx.chatId != null && ctx.messageId != null) {
      const peer = await ctx.botClient.resolvePeer(ctx.chatId);
      await ctx.botClient.call({
        _: 'messages.editMessage',
        peer,
        id: ctx.messageId,
        message: parsedText.text,
        entities: parsedText.entities,
        noWebpage: true,
        replyMarkup,
      });
    }
  } catch (err) {
    if (!errorMessage(err).includes('MESSAGE_NOT_MODIFIED')) {
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// 11. Plugin Export
// ---------------------------------------------------------------------------

export const helpPlugin: Plugin = {
  id: 'help',
  displayName: 'Help',
  category: 'Core',
  description: 'Show help for public and managed commands.',
  commands: [
    {
      trigger: 'help',
      aliases: ['commands', 'cmds', 'menu'],
      description: 'Show help for public and managed commands.',
      usage: '[<category>|all|managed|plugins|<plugin>|<command>] [<n>]',
      sudo: true,
      share: true,
      grantable: true,
      examples: [
        { command: '{cmd}', description: 'Show categories menu' },
        { command: '{cmd} stickers', description: 'Show Stickers category help' },
        { command: '{cmd} managed', description: 'List managed commands with examples' },
        { command: '{cmd} all', description: 'List all accessible commands' },
      ],
      handler: handleHelpCommand,
    },
    {
      trigger: 'plugins',
      description: 'Show public plugin load status and available commands.',
      sudo: true,
      share: false,
      grantable: true,
      handler: handlePluginsCommand,
    },
  ],
  botInlineQueries: [
    {
      id: 'help_inline',
      prefix: 'help',
      public: true,
      handler: handleHelpInlineQuery,
    },
  ],
  botCallbacks: [
    {
      id: 'help_callback',
      prefix: 'help:',
      public: true,
      handler: handleHelpCallback,
    },
  ],
};
