import type { Message } from '@mtcute/core';
import type { INekoNativeBridge } from '../native/types';
import { authorizeCommand, normalizeCommandName } from './access-policy';
import { isChatRestricted, isCommandAllowedInRestrictedChat } from './chat-restrictions';
import { OptionParseError, parseOptions } from './option-parser';
import { createPluginContext } from './plugin-context';
import type {
  AccessRoute,
  BotCallbackHandlerDef,
  BotCallbackQueryEvent,
  BotInlineHandlerDef,
  BotInlineQueryEvent,
  CommandDef,
  INekoEngine,
  MessageEventContext,
  MessageListenerDef,
  NekoClient,
  NekoConfig,
  Plugin,
  PluginHostContext,
  PluginRuntimeInfo,
  PluginStatus,
  SendOptions,
} from './types';

interface ManagedPluginEntry {
  plugin: Plugin;
  status: PluginStatus;
  note: string | null;
  enabled: boolean;
}

interface IndexedCommand {
  plugin: Plugin;
  command: CommandDef;
}

interface IndexedListener {
  plugin: Plugin;
  listener: MessageListenerDef;
}

interface IndexedBotInline {
  plugin: Plugin;
  def: BotInlineHandlerDef;
}

interface IndexedBotCallback {
  plugin: Plugin;
  def: BotCallbackHandlerDef;
}

/**
 * Manages plugin lifecycle (`onEnable`/`onDisable`), hot reload, per-plugin
 * UI toggles, command indexing, access-controlled dispatch, and message listeners.
 */
export class PluginManager {
  private readonly entries = new Map<string, ManagedPluginEntry>();
  private readonly commandIndex = new Map<string, IndexedCommand>();
  private readonly canonicalCommands: IndexedCommand[] = [];
  private readonly activeListeners: IndexedListener[] = [];
  private readonly activeBotInlines: IndexedBotInline[] = [];
  private readonly activeBotCallbacks: IndexedBotCallback[] = [];

  constructor(
    private readonly engine: INekoEngine,
    private readonly native: INekoNativeBridge,
  ) {}

  registerAll(plugins: readonly Plugin[]): void {
    for (const plugin of plugins) {
      if (!/^[a-zA-Z0-9_]+$/.test(plugin.id)) {
        throw new Error(`Invalid plugin id "${plugin.id}": must be alphanumeric + underscore`);
      }
      if (this.entries.has(plugin.id)) {
        throw new Error(`Duplicate plugin id "${plugin.id}"`);
      }
      this.entries.set(plugin.id, {
        plugin,
        status: 'disabled',
        note: null,
        enabled: false,
      });
    }
  }

  isPluginConfiguredEnabled(plugin: Plugin, config: NekoConfig): boolean {
    if (plugin.requiresAccessSharing && !config.accessSharingUnlocked) {
      return false;
    }
    if (plugin.locked && !config.unlockedPlugins?.[plugin.id]) {
      return false;
    }
    const explicit = config.enabledPlugins[plugin.id];
    if (typeof explicit === 'boolean') return explicit;
    return plugin.defaultEnabled ?? true;
  }

  async activateAll(
    client: NekoClient,
    botClient: NekoClient | null,
    config: NekoConfig,
  ): Promise<{ loaded: number; total: number }> {
    let loaded = 0;
    for (const entry of this.entries.values()) {
      const ok = await this.activateEntry(entry, client, botClient, config);
      if (ok) loaded += 1;
    }
    this.rebuildIndexes();
    return { loaded, total: this.entries.size };
  }

  async deactivateAll(): Promise<void> {
    for (const entry of this.entries.values()) {
      await this.deactivateEntry(entry);
    }
    this.rebuildIndexes();
  }

  async reloadAll(
    client: NekoClient,
    botClient: NekoClient | null,
    config: NekoConfig,
  ): Promise<{ previous: number; current: number }> {
    const previous = this.getLoadedCount();
    await this.deactivateAll();
    const { loaded } = await this.activateAll(client, botClient, config);
    return { previous, current: loaded };
  }

  async setPluginEnabled(
    pluginId: string,
    enabled: boolean,
    client: NekoClient | null,
    botClient: NekoClient | null,
    config: NekoConfig,
  ): Promise<void> {
    const entry = this.entries.get(pluginId);
    if (!entry) return;

    if (!enabled) {
      await this.deactivateEntry(entry);
      entry.enabled = false;
      entry.status = 'disabled';
      entry.note = 'Disabled in Settings';
    } else if (client) {
      await this.activateEntry(entry, client, botClient, config);
    } else {
      entry.enabled = true;
      entry.status = 'disabled';
      entry.note = null;
    }
    this.rebuildIndexes();
  }

  getLoadedCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.status === 'loaded') count += 1;
    }
    return count;
  }

  getTotalCount(): number {
    return this.entries.size;
  }

  getCommandCount(): number {
    return this.canonicalCommands.length;
  }

  getRuntimeInfos(config: NekoConfig): PluginRuntimeInfo[] {
    return Array.from(this.entries.values()).map((entry) => {
      const hidden = Boolean(entry.plugin.requiresAccessSharing && !config.accessSharingUnlocked);
      const locked =
        hidden || Boolean(entry.plugin.locked && !config.unlockedPlugins?.[entry.plugin.id]);
      return {
        id: entry.plugin.id,
        displayName: entry.plugin.displayName ?? entry.plugin.id,
        category: entry.plugin.category,
        description: entry.plugin.description,
        enabled: locked ? false : this.isPluginConfiguredEnabled(entry.plugin, config),
        locked,
        hidden,
        status: locked ? 'disabled' : entry.status,
        note: hidden
          ? 'Hidden — unlock Sharing Account Access in Settings'
          : locked
            ? 'Locked — passphrase required to unlock'
            : entry.note,
        commandCount: entry.plugin.commands.length,
        triggers: entry.plugin.commands.map((c) => c.trigger),
      };
    });
  }

  getAllCommands(): ReadonlyArray<IndexedCommand> {
    return this.canonicalCommands;
  }

  resolveCanonicalCommand(
    rawName: string,
    config: NekoConfig,
  ): IndexedCommand | null {
    const normalized = normalizeCommandName(
      rawName,
      config.cmdPrefix,
      config.delegatedPrefix,
    );
    if (!normalized) return null;
    return this.commandIndex.get(normalized) ?? null;
  }

  /**
   * Dispatch an incoming or edited Telegram message to matching command & listeners.
   * Returns `true` if a command was dispatched.
   */
  async handleMessage(
    message: Message,
    edited: boolean,
    client: NekoClient,
    botClient: NekoClient | null,
    config: NekoConfig,
  ): Promise<boolean> {
    const selfId = client.selfId;
    let senderId: number | null = null;
    let senderType: string | null = null;
    try {
      const sender = message.sender;
      senderId = sender?.id ?? null;
      senderType = sender?.type ?? null;
    } catch {
      senderId = null;
      senderType = null;
    }

    // CRITICAL: In Telegram MTProto, messages sent by the owner in Saved Messages
    // have `message.isOutgoing === false`! Always check senderId === selfId too.
    const isOwnerMsg =
      Boolean(message.isOutgoing) ||
      (selfId !== null && senderType === 'user' && senderId === selfId);

    // 1. Command dispatch (new messages only)
    let dispatchedCommand = false;
    if (!edited && !message.isService) {
      dispatchedCommand = await this.tryDispatchCommand(
        message,
        isOwnerMsg,
        senderId,
        selfId,
        client,
        botClient,
        config,
      );
    }

    // 2. Non-command message listeners (always continue propagation)
    await this.dispatchListeners(message, edited, isOwnerMsg, senderId, client, botClient, config);

    return dispatchedCommand;
  }

  /**
   * Dispatch an incoming inline query received by the optional Assistant Bot.
   */
  async handleBotInlineQuery(
    botClient: NekoClient,
    userClient: NekoClient,
    event: BotInlineQueryEvent,
  ): Promise<void> {
    const trimmed = event.query.trim();
    const ownerId = userClient.selfId;

    for (const { plugin, def } of this.activeBotInlines) {
      if (def.prefix && !trimmed.toLowerCase().startsWith(def.prefix.toLowerCase())) {
        continue;
      }
      if (!def.public && ownerId !== null && event.userId !== ownerId) {
        continue;
      }
      try {
        await def.handler({
          botClient,
          userClient,
          engine: this.engine,
          queryId: event.queryId,
          userId: event.userId,
          query: event.query,
          offset: event.offset,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.engine.log(
          'ERROR',
          `plugins.${plugin.id}`,
          `Bot inline handler "${def.id}" failed: ${msg}`,
        );
      }
    }
  }

  /**
   * Dispatch an incoming chat or inline callback query received by the optional Assistant Bot.
   */
  async handleBotCallbackQuery(
    botClient: NekoClient,
    userClient: NekoClient,
    event: BotCallbackQueryEvent,
  ): Promise<void> {
    const ownerId = userClient.selfId;

    for (const { plugin, def } of this.activeBotCallbacks) {
      if (def.prefix && !event.data.startsWith(def.prefix)) {
        continue;
      }
      if (!def.public && ownerId !== null && event.userId !== ownerId) {
        continue;
      }
      try {
        await def.handler({
          botClient,
          userClient,
          engine: this.engine,
          queryId: event.queryId,
          userId: event.userId,
          data: event.data,
          inlineMessageId: event.inlineMessageId,
          chatId: event.chatId,
          messageId: event.messageId,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.engine.log(
          'ERROR',
          `plugins.${plugin.id}`,
          `Bot callback handler "${def.id}" failed: ${msg}`,
        );
      }
    }
  }

  private async tryDispatchCommand(
    message: Message,
    isOwnerMsg: boolean,
    senderId: number | null,
    ownerId: number | null,
    client: NekoClient,
    botClient: NekoClient | null,
    config: NekoConfig,
  ): Promise<boolean> {
    const rawText = message.text ?? '';
    const trimmed = rawText.trimStart();
    if (!trimmed) return false;

    const allPrefixes = [...new Set([...config.cmdPrefix, ...config.delegatedPrefix])];
    const matchedPrefix = allPrefixes.find((p) => p.length > 0 && trimmed.startsWith(p));
    if (!matchedPrefix) return false;

    const afterPrefix = trimmed.slice(matchedPrefix.length);
    const firstWordMatch = afterPrefix.match(/^([^\s]+)/);
    if (!firstWordMatch) return false;

    const cmdToken = firstWordMatch[1];
    const bareTrigger = cmdToken.split('@', 1)[0].toLowerCase();
    const indexed = this.commandIndex.get(bareTrigger);
    if (!indexed) return false;

    const { plugin, command } = indexed;
    if (command.ignoreScheduled && message.isScheduled) return false;

    // Hardcoded restricted chats only allow `.todo`, `.kang`, and `.sticker`
    // unless unlocked via passphrase in Settings.
    const restrictedChat = isChatRestricted(message.chat.id, config);
    if (restrictedChat && !isCommandAllowedInRestrictedChat(command.trigger)) {
      return false;
    }

    const effectiveUserId = isOwnerMsg && ownerId !== null ? ownerId : senderId;

    // When Sharing Account Access is locked, block all delegated (non-owner) commands silently.
    if (!config.accessSharingUnlocked && !isOwnerMsg) {
      return false;
    }

    const decision = await authorizeCommand({
      store: this.engine.stores.access,
      userId: effectiveUserId,
      ownerId,
      prefix: matchedPrefix,
      command: command.trigger,
      chatId: message.chat.id,
      policy: {
        sudo: command.sudo,
        share: command.share,
        grantable: command.grantable,
        ownerOnly: command.ownerOnly,
      },
      ownerPrefixes: config.cmdPrefix,
      delegatedPrefixes: config.delegatedPrefix,
    });

    if (!decision.allowed) return false;

    const triggers = [command.trigger, ...(command.aliases ?? [])];
    let parsed;
    try {
      parsed = parseOptions(rawText, command.options, triggers, [matchedPrefix]);
    } catch (err) {
      if (err instanceof OptionParseError) {
        try {
          if (restrictedChat) {
            // Keep restricted chats stealthy: react only, or brief "Fail" reply if reactions are disabled.
            try {
              await client.sendReaction(message.chat.id, message.id, '👎');
            } catch {
              await client.sendText(message.chat.id, 'Fail', {
                replyTo: message,
                parseMode: 'disabled',
              });
            }
          } else if (decision.isOwner) {
            await client.editMessage({
              chatId: message.chat.id,
              message,
              text: err.asHtml(),
              parseMode: 'html',
            });
          } else {
            await client.sendText(message.chat.id, err.asHtml(), {
              replyTo: message,
              parseMode: 'html',
            });
          }
        } catch {
          // Ignore error reply failure
        }
        return true;
      }
      throw err;
    }

    const ctx = createPluginContext({
      client,
      botClient,
      engine: this.engine,
      message,
      trigger: command.trigger,
      matchedPrefix,
      rawText,
      argsText: parsed.rawTail,
      options: parsed,
      actorIsOwner: decision.isOwner,
      accessRoute: decision.route as AccessRoute,
      config,
      native: this.native,
      loggerName: `plugins.${plugin.id}`,
    });

    const wakeTag = `cmd:${plugin.id}:${command.trigger}:${message.id}`;
    this.engine.log(
      'INFO',
      'dispatcher',
      `Running ${matchedPrefix}${command.trigger} (${decision.route}) in chat ${message.chat.id}`,
    );
    try {
      await this.native.foregroundService.acquireCommandWakeLock(wakeTag, 120_000).catch(() => {});
      await command.handler(ctx);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.engine.log('ERROR', `plugins.${plugin.id}`, `Command .${command.trigger} failed: ${errMsg}`);
    } finally {
      await this.native.foregroundService.releaseCommandWakeLock(wakeTag).catch(() => {});
    }

    return true;
  }

  private async dispatchListeners(
    message: Message,
    edited: boolean,
    isOwner: boolean,
    senderId: number | null,
    client: NekoClient,
    botClient: NekoClient | null,
    config: NekoConfig,
  ): Promise<void> {
    if (isChatRestricted(message.chat.id, config)) {
      return;
    }

    let isBotSender = false;
    try {
      isBotSender = message.sender.type === 'user' && Boolean(message.sender.isBot);
    } catch {
      isBotSender = false;
    }

    for (const { plugin, listener } of this.activeListeners) {
      if (Boolean(listener.edited) !== edited) continue;
      if ((listener.ignoreService ?? true) && message.isService) continue;
      if (listener.ignoreBots && isBotSender) continue;
      if (listener.outgoing === true && !isOwner) continue;
      if (listener.incoming === true && isOwner) continue;
      if (listener.filter && !listener.filter(message, this.engine)) continue;

      const eventCtx: MessageEventContext = {
        client,
        botClient,
        engine: this.engine,
        message,
        chatId: message.chat.id,
        senderId,
        isOwner,
        config,
        native: this.native,
        send: async (text: string, opts: SendOptions = {}) => {
          const msg = await client.sendText(message.chat.id, text, opts);
          return [msg];
        },
        getReply: () => client.getReplyTo(message),
        log: (level, msg, meta) => this.engine.log(level, `plugins.${plugin.id}`, msg, meta),
      };

      try {
        await listener.handler(eventCtx);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.engine.log(
          'ERROR',
          `plugins.${plugin.id}`,
          `Listener "${listener.id}" failed: ${errMsg}`,
        );
      }
    }
  }

  private async activateEntry(
    entry: ManagedPluginEntry,
    client: NekoClient,
    botClient: NekoClient | null,
    config: NekoConfig,
  ): Promise<boolean> {
    const { plugin } = entry;
    const enabled = this.isPluginConfiguredEnabled(plugin, config);
    entry.enabled = enabled;

    if (!enabled) {
      entry.status = 'disabled';
      entry.note = 'Disabled in Settings';
      return false;
    }

    try {
      const reason = plugin.disabledReason?.(config) ?? null;
      if (reason) {
        entry.status = 'skipped';
        entry.note = reason;
        return false;
      }
    } catch (err) {
      entry.status = 'failed';
      entry.note = err instanceof Error ? err.message : String(err);
      return false;
    }

    const host: PluginHostContext = {
      engine: this.engine,
      client,
      botClient,
      config,
      native: this.native,
      log: (level, msg, meta) => this.engine.log(level, `plugins.${plugin.id}`, msg, meta),
    };

    try {
      await plugin.onEnable?.(host);
      entry.status = 'loaded';
      entry.note = null;
      return true;
    } catch (err) {
      entry.status = 'failed';
      entry.note = err instanceof Error ? err.message : String(err);
      this.engine.log('ERROR', `plugins.${plugin.id}`, `Failed to enable plugin: ${entry.note}`);
      return false;
    }
  }

  private async deactivateEntry(entry: ManagedPluginEntry): Promise<void> {
    if (entry.status === 'loaded') {
      try {
        await entry.plugin.onDisable?.();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.engine.log('WARNING', `plugins.${entry.plugin.id}`, `onDisable error: ${msg}`);
      }
    }
    entry.status = 'disabled';
    entry.note = null;
  }

  private rebuildIndexes(): void {
    this.commandIndex.clear();
    this.canonicalCommands.length = 0;
    this.activeListeners.length = 0;
    this.activeBotInlines.length = 0;
    this.activeBotCallbacks.length = 0;

    for (const entry of this.entries.values()) {
      if (entry.status !== 'loaded') continue;
      const { plugin } = entry;

      for (const command of plugin.commands) {
        const indexed: IndexedCommand = { plugin, command };
        this.canonicalCommands.push(indexed);
        this.commandIndex.set(command.trigger.toLowerCase(), indexed);
        for (const alias of command.aliases ?? []) {
          const lower = alias.toLowerCase();
          if (!this.commandIndex.has(lower)) {
            this.commandIndex.set(lower, indexed);
          }
        }
      }

      for (const listener of plugin.messageListeners ?? []) {
        this.activeListeners.push({ plugin, listener });
      }

      for (const def of plugin.botInlineQueries ?? []) {
        this.activeBotInlines.push({ plugin, def });
      }

      for (const def of plugin.botCallbacks ?? []) {
        this.activeBotCallbacks.push({ plugin, def });
      }
    }
  }
}
