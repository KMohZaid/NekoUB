import type { INekoNativeBridge } from '../native/types';
import { formatUptime } from '../utils/text';
import { RESTRICTED_CHAT_IDS, isChatRestricted } from './chat-restrictions';
import { isUnauthorizedSessionError } from './error-utils';
import { LogBus } from './log-bus';
import { PluginManager } from './plugin-manager';
import { TaskRegistry } from './task-registry';
import type {
  CommandDef,
  ConnectionState,
  EngineSnapshot,
  EngineState,
  INekoEngine,
  INekoStores,
  LogEntry,
  LogLevel,
  NekoClient,
  NekoConfig,
  Plugin,
  PluginRuntimeInfo,
  RestrictedChatInfo,
  RunningTaskEntry,
  TelegramUserProfile,
} from './types';

export interface ClientFactoryResult {
  client: NekoClient;
  triggerExit?: () => void;
}

export interface NekoEngineOptions {
  stores: INekoStores;
  native: INekoNativeBridge;
  plugins: readonly Plugin[];
  createUserClient: (config: NekoConfig) => Promise<ClientFactoryResult>;
  createBotClient?: (config: NekoConfig) => Promise<ClientFactoryResult | null>;
}

/**
 * Platform-agnostic NekoUB runtime orchestrator.
 *
 * Manages:
 *  - Idempotent MTProto userbot + optional assistant bot lifecycle
 *  - Android Foreground Service notification sync & notification action handlers
 *  - PluginManager activation, hot reload, and per-plugin UI toggles
 *  - Message update subscriptions (`onNewMessage`, `onEditMessage`)
 *  - RunningTask registry (`.eval`, `.exec`, `.kill`) & structured LogBus
 */
export class NekoEngine implements INekoEngine {
  private currentState: EngineState = 'stopped';
  private currentConnectionState: ConnectionState = 'offline';
  private startedAt: number | null = null;
  private account: TelegramUserProfile | null = null;
  private commandsExecuted = 0;
  private lastError: string | null = null;

  private userClient: NekoClient | null = null;
  private userTriggerExit: (() => void) | null = null;
  private assistantBotClient: NekoClient | null = null;
  private botTriggerExit: (() => void) | null = null;

  private readonly pluginManager: PluginManager;
  private readonly taskRegistry = new TaskRegistry();
  private readonly logBus = new LogBus();
  private readonly snapshotListeners = new Set<(snapshot: EngineSnapshot) => void>();
  private readonly clientUnsubscribers: Array<() => void> = [];
  private serviceActionUnsub: (() => void) | null = null;
  private dialogsWarmupTimer: ReturnType<typeof setTimeout> | null = null;
  private startPromise: Promise<void> | null = null;
  private telemetryHydrated = false;
  private telemetryHydratePromise: Promise<void> | null = null;

  readonly stores: INekoStores;
  readonly native: INekoNativeBridge;

  constructor(private readonly options: NekoEngineOptions) {
    this.stores = options.stores;
    this.native = options.native;
    this.pluginManager = new PluginManager(this, options.native);
    this.pluginManager.registerAll(options.plugins);

    this.taskRegistry.subscribe(() => this.emitSnapshot());
    this.stores.settings.subscribe((cfg) => {
      if (cfg.accountProfile && !this.account) {
        this.account = cfg.accountProfile;
      }
      this.emitSnapshot();
    });

    if (this.stores.telemetry) {
      const telemetry = this.stores.telemetry;
      this.logBus.setPersistence({
        onEmit: (entry) => {
          void telemetry
            .appendLog({
              timestamp: entry.timestamp,
              level: entry.level,
              logger: entry.logger,
              message: entry.message,
              meta: entry.meta,
            })
            .catch(() => {});
        },
        onClear: () => {
          void telemetry.clearLogs().catch(() => {});
        },
      });
      void this.hydrateTelemetry();
    }
  }

  async hydrateTelemetry(): Promise<void> {
    if (this.telemetryHydrated || !this.stores.telemetry) return;
    if (this.telemetryHydratePromise) return this.telemetryHydratePromise;

    const telemetry = this.stores.telemetry;
    this.telemetryHydratePromise = (async () => {
      try {
        const [savedLogs, savedCommands] = await Promise.all([
          telemetry.loadRecentLogs(1000).catch(() => []),
          telemetry.getCommandsExecuted().catch(() => 0),
        ]);
        if (savedLogs.length > 0) {
          this.logBus.hydrate(savedLogs);
        }
        if (savedCommands > 0) {
          this.commandsExecuted += savedCommands;
          void telemetry.setCommandsExecuted(this.commandsExecuted).catch(() => {});
          this.emitSnapshot();
        }
      } finally {
        this.telemetryHydrated = true;
        this.telemetryHydratePromise = null;
      }
    })();

    return this.telemetryHydratePromise;
  }

  get state(): EngineState {
    return this.currentState;
  }

  get client(): NekoClient | null {
    return this.userClient;
  }

  get botClient(): NekoClient | null {
    return this.assistantBotClient;
  }

  getSnapshot(): EngineSnapshot {
    const config = this.stores.settings.get();
    return {
      state: this.currentState,
      connectionState: this.currentConnectionState,
      startedAt: this.startedAt,
      uptimeMs: this.startedAt !== null ? Math.max(0, Date.now() - this.startedAt) : 0,
      account: this.account ?? config.accountProfile,
      loadedPluginCount: this.pluginManager.getLoadedCount(),
      totalPluginCount: this.pluginManager.getTotalCount(),
      commandCount: this.pluginManager.getCommandCount(),
      commandsExecuted: this.commandsExecuted,
      runningTaskCount: this.taskRegistry.size,
      lastError: this.lastError,
      plugins: this.pluginManager.getRuntimeInfos(config),
      restrictedChats: config.cachedRestrictedChats ?? [],
    };
  }

  async refreshRestrictedChats(): Promise<RestrictedChatInfo[]> {
    const client = this.userClient;
    const fetchJoined = client?.getJoinedRestrictedChats?.bind(client);
    if (!client?.isConnected || !fetchJoined) {
      return this.stores.settings.get().cachedRestrictedChats ?? [];
    }
    try {
      const chats = await fetchJoined(RESTRICTED_CHAT_IDS);
      await this.stores.settings.update({ cachedRestrictedChats: chats });
      return chats;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log('WARNING', 'engine', `Could not refresh restricted chats: ${msg}`);
      return this.stores.settings.get().cachedRestrictedChats ?? [];
    }
  }

  subscribe(listener: (snapshot: EngineSnapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  async start(reason: 'started' | 'restarted' | 'device rebooted' = 'started'): Promise<void> {
    if (this.currentState === 'running') return;
    if (this.startPromise) return this.startPromise;

    this.startPromise = this.doStart(reason).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async doStart(reason: 'started' | 'restarted' | 'device rebooted'): Promise<void> {
    this.lastError = null;
    this.currentState = 'starting';
    this.currentConnectionState = 'connecting';
    this.emitSnapshot();

    try {
      await this.hydrateTelemetry();
      const config = await this.stores.settings.load();
      if (!config.sessionString.trim()) {
        throw new Error('No Telegram session configured. Please sign in first.');
      }

      this.log('INFO', 'engine', '🐱 NekoUB — Nya~ Starting up...');

      // Start Android Foreground Service first so OS preserves process priority
      await this.native.foregroundService
        .start({
          title: 'NekoUB',
          text: 'Connecting to Telegram...',
          keepWakeLock: config.aggressiveKeepAlive,
        })
        .catch(() => {});

      this.bindForegroundServiceActions();

      // Connect primary MTProto userbot client
      const created = await this.options.createUserClient(config);
      this.userClient = created.client;
      this.userTriggerExit = created.triggerExit ?? null;

      // Wire MTProto event listeners BEFORE connecting so early connection/update events are never missed
      this.bindClientListeners(this.userClient);

      await this.userClient.connect();
      const me = await this.userClient.getMe(true);
      const prevPhoto =
        me.hasPhoto && config.accountProfile?.id === me.id
          ? (config.accountProfile.photoDataUri ?? null)
          : null;
      this.account = { ...me, photoDataUri: prevPhoto };
      this.log('INFO', 'engine', `MTProto updates loop active (DC ${me.dcId}, ID ${me.id})`);

      // Refresh user's Telegram profile photo in background so Home displays it without delaying boot
      const fetchPhoto = this.userClient.getMyProfilePhotoDataUri?.bind(this.userClient);
      if (me.hasPhoto && fetchPhoto) {
        void fetchPhoto()
          .then((photoDataUri) => {
            if (!photoDataUri || !this.account || this.account.id !== me.id) return;
            this.account = { ...this.account, photoDataUri };
            void this.stores.settings.update({ accountProfile: this.account }).catch(() => {});
            this.emitSnapshot();
          })
          .catch(() => {});
      } else if (!me.hasPhoto && config.accountProfile?.photoDataUri) {
        this.account = { ...me, photoDataUri: null };
        void this.stores.settings.update({ accountProfile: this.account }).catch(() => {});
      }

      // Deferred warm-up of recent dialogs (5s after boot) so supergroup/channel
      // access hashes are cached without contending with initial updates startup.
      if (this.dialogsWarmupTimer) {
        clearTimeout(this.dialogsWarmupTimer);
      }
      this.dialogsWarmupTimer = setTimeout(() => {
        this.dialogsWarmupTimer = null;
        if (this.currentState === 'running' && this.userClient?.isConnected) {
          void this.userClient.getDialogs({ limit: 30 }).catch(() => {});
          void this.refreshRestrictedChats().catch(() => {});
        }
      }, 5_000);

      // Auto-fill Sticker default `stickersetBase` from Telegram profile when unset
      const updatedConfig = await this.stores.settings.applyAccountDefaults(me);

      // Export refreshed session string if needed
      try {
        const latestSession = await this.userClient.exportSession();
        if (latestSession && latestSession !== updatedConfig.sessionString) {
          await this.stores.settings.update({ sessionString: latestSession });
        }
      } catch {
        // Non-fatal
      }

      // Connect optional Assistant Bot when botToken is provided in Settings
      if (updatedConfig.botToken.trim() && this.options.createBotClient) {
        try {
          const botRes = await this.options.createBotClient(updatedConfig);
          if (botRes) {
            await botRes.client.connect();
            this.assistantBotClient = botRes.client;
            this.botTriggerExit = botRes.triggerExit ?? null;

            const userClientRef = this.userClient;
            if (typeof botRes.client.onInlineQuery === 'function') {
              this.clientUnsubscribers.push(
                botRes.client.onInlineQuery((event) => {
                  if (!this.assistantBotClient || !userClientRef) return;
                  void this.pluginManager.handleBotInlineQuery(
                    this.assistantBotClient,
                    userClientRef,
                    event,
                  );
                }),
              );
            }
            if (typeof botRes.client.onCallbackQuery === 'function') {
              this.clientUnsubscribers.push(
                botRes.client.onCallbackQuery((event) => {
                  if (!this.assistantBotClient || !userClientRef) return;
                  void this.pluginManager.handleBotCallbackQuery(
                    this.assistantBotClient,
                    userClientRef,
                    event,
                  );
                }),
              );
            }

            const botMe = await botRes.client.getMe().catch(() => null);
            this.log(
              'INFO',
              'engine',
              botMe?.username
                ? `Assistant bot @${botMe.username} connected (inline & callback listeners active)`
                : 'Assistant bot client connected (inline & callback listeners active)',
            );
          }
        } catch (botErr) {
          const msg = botErr instanceof Error ? botErr.message : String(botErr);
          this.log('WARNING', 'engine', `Assistant bot failed to start (continuing userbot-only): ${msg}`);
        }
      }

      // Activate all enabled public plugins
      const latestConfig = this.stores.settings.get();
      const { loaded, total } = await this.pluginManager.activateAll(
        this.userClient,
        this.assistantBotClient,
        latestConfig,
      );

      this.startedAt = Date.now();
      this.currentState = 'running';
      this.currentConnectionState = 'connected';

      // Configure Telegram log forwarding if debugChatId is set (never forward into restricted chats)
      this.logBus.configureTelegramForwarding({
        chatId: isChatRestricted(latestConfig.debugChatId, latestConfig)
          ? 0
          : latestConfig.debugChatId,
        level: latestConfig.debugLogLevel,
        getClient: () => this.userClient,
        reason,
      });

      this.log(
        'INFO',
        'engine',
        `✨ NekoUB is now online as ${me.displayName} (${loaded}/${total} plugins loaded)`,
      );

      // Log live Android background keep-alive diagnostics once started
      if (typeof this.native.foregroundService.getBackgroundDiagnostics === 'function') {
        void this.native.foregroundService
          .getBackgroundDiagnostics()
          .then((diag) => {
            const parts = [
              `transport=${diag.transportMode.toUpperCase()}`,
              `bgTimers=${diag.bgTimersActive ? 'native' : 'js'}`,
              `headless=${diag.headlessTaskId > 0 ? `#${diag.headlessTaskId}` : 'off'}`,
              `wakeLock=${diag.wakeLockHeld ? 'held' : 'off'}`,
              `battery=${diag.batteryOptimizationIgnored ? 'exempt' : 'restricted'}`,
              `powerSaver=${diag.powerSaveMode ? 'ON' : 'off'}`,
            ];
            this.log('INFO', 'bg-health', parts.join(' • '));
          })
          .catch(() => {});
      }

      await this.updateServiceNotification();
      this.emitSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.currentState = 'error';
      this.currentConnectionState = 'offline';
      this.log('ERROR', 'engine', `Startup failed: ${msg}`);
      await this.cleanupClients();
      await this.native.foregroundService.stop().catch(() => {});
      this.emitSnapshot();
      throw err;
    }
  }

  async stop(): Promise<void> {
    if (this.currentState === 'stopped' || this.currentState === 'stopping') return;
    this.currentState = 'stopping';
    this.emitSnapshot();

    this.log('INFO', 'engine', 'Stopping NekoUB...');
    this.logBus.stopTelegramForwarding();
    if (this.dialogsWarmupTimer) {
      clearTimeout(this.dialogsWarmupTimer);
      this.dialogsWarmupTimer = null;
    }

    await this.taskRegistry.killAll();
    await this.pluginManager.deactivateAll();
    await this.cleanupClients();

    if (this.serviceActionUnsub) {
      this.serviceActionUnsub();
      this.serviceActionUnsub = null;
    }

    await this.native.foregroundService.stop().catch(() => {});

    this.startedAt = null;
    this.currentState = 'stopped';
    this.currentConnectionState = 'offline';
    this.emitSnapshot();
  }

  async reconnect(): Promise<void> {
    if (!this.userClient) {
      await this.start('restarted');
      return;
    }
    this.currentState = 'reconnecting';
    this.currentConnectionState = 'connecting';
    this.emitSnapshot();
    this.log('INFO', 'engine', 'Reconnecting MTProto transport...');

    try {
      const network = (
        this.userClient.raw as unknown as {
          mt?: { network?: { notifyNetworkChanged?: (online: boolean) => void } };
          updates?: { catchUp?: () => void };
        }
      );
      network.mt?.network?.notifyNetworkChanged?.(false);
      await new Promise((r) => setTimeout(r, 300));
      network.mt?.network?.notifyNetworkChanged?.(true);
      network.updates?.catchUp?.();
      this.currentState = 'running';
      this.currentConnectionState = 'connected';
      await this.updateServiceNotification();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.log('ERROR', 'engine', `Reconnect failed: ${msg}`);
    }
    this.emitSnapshot();
  }

  async reloadPlugins(): Promise<{ previous: number; current: number }> {
    const config = await this.stores.settings.load();
    if (!this.userClient) {
      this.emitSnapshot();
      return { previous: 0, current: 0 };
    }

    const res = await this.pluginManager.reloadAll(
      this.userClient,
      this.assistantBotClient,
      config,
    );

    this.logBus.configureTelegramForwarding({
      chatId: isChatRestricted(config.debugChatId, config) ? 0 : config.debugChatId,
      level: config.debugLogLevel,
      getClient: () => this.userClient,
      reason: 'restarted',
    });

    await this.updateServiceNotification();
    this.emitSnapshot();
    return res;
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<void> {
    const config = await this.stores.settings.setPluginEnabled(pluginId, enabled);
    await this.pluginManager.setPluginEnabled(
      pluginId,
      enabled,
      this.userClient,
      this.assistantBotClient,
      config,
    );
    await this.updateServiceNotification();
    this.emitSnapshot();
  }

  getPlugins(): PluginRuntimeInfo[] {
    return this.pluginManager.getRuntimeInfos(this.stores.settings.get());
  }

  getAllCommands(): ReadonlyArray<{ plugin: Plugin; command: CommandDef }> {
    return this.pluginManager.getAllCommands();
  }

  resolveCanonicalCommand(rawName: string): { plugin: Plugin; command: CommandDef } | null {
    return this.pluginManager.resolveCanonicalCommand(rawName, this.stores.settings.get());
  }

  registerTask(entry: RunningTaskEntry): void {
    this.taskRegistry.register(entry);
  }

  unregisterTask(key: string): void {
    this.taskRegistry.unregister(key);
  }

  listRunningTasks(): RunningTaskEntry[] {
    return this.taskRegistry.list();
  }

  async killAllTasks(): Promise<RunningTaskEntry[]> {
    return this.taskRegistry.killAll();
  }

  log(level: LogLevel, logger: string, message: string, meta?: Record<string, unknown>): void {
    this.logBus.emit(level, logger, message, meta);
  }

  getRecentLogs(limit?: number): LogEntry[] {
    return this.logBus.getRecent(limit);
  }

  clearLogs(): void {
    this.logBus.clear();
  }

  subscribeLogs(listener: (entries: LogEntry[]) => void): () => void {
    return this.logBus.subscribe(listener);
  }

  private bindForegroundServiceActions(): void {
    if (this.serviceActionUnsub) return;
    this.serviceActionUnsub = this.native.foregroundService.onServiceAction((action) => {
      if (action === 'reconnect') {
        void this.reconnect();
      } else if (action === 'stop_requested') {
        void this.stop();
      }
    });
  }

  private bindClientListeners(client: NekoClient): void {
    this.clearClientListeners();

    this.clientUnsubscribers.push(
      client.onNewMessage((msg) => {
        void this.handleIncomingMessage(msg, false, client);
      }),
      client.onEditMessage((msg) => {
        void this.handleIncomingMessage(msg, true, client);
      }),
      client.onConnectionState((connState) => {
        this.currentConnectionState = connState;
        if (this.currentState === 'running' && connState === 'connecting') {
          this.currentState = 'reconnecting';
        } else if (this.currentState === 'reconnecting' && connState === 'connected') {
          this.currentState = 'running';
        }
        void this.updateServiceNotification();
        this.emitSnapshot();
      }),
      client.onError((err) => {
        this.log('ERROR', 'mtproto', err.message || String(err));
        if (isUnauthorizedSessionError(err)) {
          this.lastError = 'Telegram session expired or revoked. Please sign in again.';
          void this.stop();
        }
      }),
    );
  }

  private async handleIncomingMessage(
    msg: Parameters<PluginManager['handleMessage']>[0],
    edited: boolean,
    client: NekoClient,
  ): Promise<void> {
    try {
      const config = this.stores.settings.get();
      const dispatched = await this.pluginManager.handleMessage(
        msg,
        edited,
        client,
        this.assistantBotClient,
        config,
      );
      if (dispatched) {
        this.commandsExecuted += 1;
        void this.stores.telemetry?.setCommandsExecuted(this.commandsExecuted).catch(() => {});
        this.emitSnapshot();
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.log('ERROR', 'dispatcher', `Unhandled dispatch error: ${errMsg}`);
    }
  }

  private clearClientListeners(): void {
    for (const unsub of this.clientUnsubscribers) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    this.clientUnsubscribers.length = 0;
  }

  private async cleanupClients(): Promise<void> {
    this.clearClientListeners();

    const user = this.userClient;
    const userExit = this.userTriggerExit;
    this.userClient = null;
    this.userTriggerExit = null;

    if (userExit) {
      try {
        userExit();
      } catch {
        // ignore
      }
    }
    if (user) {
      await user.destroy().catch(() => {});
    }

    const bot = this.assistantBotClient;
    const botExit = this.botTriggerExit;
    this.assistantBotClient = null;
    this.botTriggerExit = null;

    if (botExit) {
      try {
        botExit();
      } catch {
        // ignore
      }
    }
    if (bot) {
      await bot.destroy().catch(() => {});
    }
  }

  private async updateServiceNotification(): Promise<void> {
    if (this.currentState === 'stopped' || this.currentState === 'stopping') return;
    const who = this.account?.username
      ? `@${this.account.username}`
      : this.account?.displayName ?? 'Telegram';
    const loaded = this.pluginManager.getLoadedCount();
    const statusText =
      this.currentConnectionState === 'connected'
        ? `Connected as ${who} • ${loaded} plugins`
        : this.currentConnectionState === 'updating'
          ? `Syncing updates (${who})…`
          : this.currentConnectionState === 'offline'
            ? 'Waiting for network…'
            : `Reconnecting (${who})…`;
    const uptimeSuffix = this.startedAt ? ` • Up ${formatUptime(Date.now() - this.startedAt)}` : '';
    await this.native.foregroundService
      .updateNotification('NekoUB', `${statusText}${uptimeSuffix}`)
      .catch(() => {});
  }

  private emitSnapshot(): void {
    const snap = this.getSnapshot();
    for (const listener of this.snapshotListeners) {
      try {
        listener(snap);
      } catch {
        // ignore UI subscriber error
      }
    }
  }
}
