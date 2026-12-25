import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import {
  DEFAULT_NEKO_CONFIG,
  type CredentialPresetId,
  type CustomApiConfig,
  type EngineSnapshot,
  type EngineState,
  type INekoAuthClient,
  type INekoEngine,
  type LogEntry,
  type NekoConfig,
  type ResolvedCredentials,
  type TelegramUserProfile,
} from '../../engine/types';
import {
  UPDATE_MANIFEST_URL,
  fetchUpdateManifest,
  isUpdateAvailable,
  parseUpdateManifest,
  selectApkForAbis,
  shouldCheckForUpdate,
  shouldCleanupDownloadedApk,
  type SelectedUpdateApk,
  type UpdateManifest,
} from '../../engine/updater';
import {
  syncAutoStartOnBootPreference,
  type AndroidPermissionsStatus,
  type ApkDownloadProgress,
} from '../../native';
import { deleteRnSessionDatabase } from '../../platform/rn/sqlite-storage';
import type { SettingsSectionId } from '../constants/presets';

const SNAPSHOT_THROTTLE_MS = 120;
const LOGS_THROTTLE_MS = 150;
const MAX_UI_LOGS = 1000;

export interface DashboardStats {
  indexedStickers: number;
  indexedPacks: number;
  activeAutomations: number;
  fgServiceRunning: boolean;
  batteryOptimizationIgnored: boolean;
  fgServiceAvailable: boolean;
  wakeLockHeld: boolean;
  wifiLockHeld: boolean;
  powerSaveMode: boolean;
  restrictBackgroundStatus: number;
  headlessTaskId: number;
  bgTimersActive: boolean;
  transportMode: 'tcp' | 'websocket';
}

const INITIAL_STATS: DashboardStats = {
  indexedStickers: 0,
  indexedPacks: 0,
  activeAutomations: 0,
  fgServiceRunning: false,
  batteryOptimizationIgnored: true,
  fgServiceAvailable: false,
  wakeLockHeld: false,
  wifiLockHeld: false,
  powerSaveMode: false,
  restrictBackgroundStatus: 1,
  headlessTaskId: -1,
  bgTimersActive: false,
  transportMode: 'websocket',
};

const INITIAL_PERMISSIONS: AndroidPermissionsStatus = {
  allFilesAccess: false,
  mediaAccess: false,
  notifications: true,
  batteryUnrestricted: true,
  sdkInt: 0,
};

export interface AppUpdateState {
  installedVersionName: string;
  installedVersionCode: number;
  supportedAbis: string[];
  checking: boolean;
  availableManifest: UpdateManifest | null;
  selectedApk: SelectedUpdateApk | null;
  downloadedPath: string | null;
  downloadedVersionCode: number;
  downloading: boolean;
  downloadProgress: ApkDownloadProgress | null;
  installing: boolean;
  needsInstallPermission: boolean;
  error: string | null;
}

const INITIAL_UPDATE_STATE: AppUpdateState = {
  installedVersionName: '',
  installedVersionCode: 0,
  supportedAbis: [],
  checking: false,
  availableManifest: null,
  selectedApk: null,
  downloadedPath: null,
  downloadedVersionCode: 0,
  downloading: false,
  downloadProgress: null,
  installing: false,
  needsInstallPermission: false,
  error: null,
};

export interface AuthCompletionParams {
  presetId: CredentialPresetId;
  apiId: number;
  apiHash: string;
  customApi?: CustomApiConfig;
  sessionString: string;
  profile: TelegramUserProfile;
}

export interface SessionImportParams {
  presetId: CredentialPresetId;
  resolved: ResolvedCredentials;
  customApi?: CustomApiConfig;
  sessionString: string;
}

export interface EngineContextValue {
  engine: INekoEngine;
  ready: boolean;
  bootError: string | null;
  snapshot: EngineSnapshot;
  config: NekoConfig;
  isAuthorized: boolean;
  logs: LogEntry[];
  stats: DashboardStats;
  permissions: AndroidPermissionsStatus;
  appUpdate: AppUpdateState;

  startEngine: () => Promise<void>;
  stopEngine: () => Promise<void>;
  reconnectEngine: () => Promise<void>;
  reloadPlugins: () => Promise<{ previous: number; current: number }>;
  setPluginEnabled: (pluginId: string, enabled: boolean) => Promise<void>;

  updateConfig: (patch: Partial<NekoConfig>) => Promise<NekoConfig>;
  resetStickerDefaults: () => Promise<NekoConfig>;
  signOut: () => Promise<void>;

  createAuthClient: (creds: ResolvedCredentials) => INekoAuthClient;
  completeAuthLogin: (params: AuthCompletionParams) => Promise<void>;
  loginWithSessionString: (params: SessionImportParams) => Promise<void>;

  refreshStats: () => Promise<void>;
  refreshPermissions: () => Promise<void>;
  refreshRestrictedChats: () => Promise<void>;
  requestBatteryExemption: () => Promise<void>;
  requestAllFilesAccess: () => Promise<void>;
  requestMediaPermissions: () => Promise<void>;
  requestNotificationsPermission: () => Promise<void>;
  openAppSettings: () => Promise<void>;
  clearLogs: () => void;

  usageNoticeVisible: boolean;
  acceptUsageNotice: () => Promise<void>;
  remindUsageNoticeLater: () => void;
  resetUsageNotice: () => Promise<void>;

  checkForUpdatesNow: () => Promise<void>;
  downloadAndInstallUpdate: () => Promise<void>;
  cancelUpdateDownload: () => Promise<void>;
  installDownloadedUpdate: () => Promise<void>;

  settingsTargetSection: SettingsSectionId | null;
  jumpToSettingsSection: (section: SettingsSectionId | null) => void;
}

const EngineContext = createContext<EngineContextValue | null>(null);

interface EngineProviderProps {
  engine: INekoEngine;
  createAuthClient: (creds: ResolvedCredentials) => INekoAuthClient;
  importSessionString?: (
    creds: ResolvedCredentials,
    sessionString: string,
  ) => Promise<TelegramUserProfile>;
  children: React.ReactNode;
}

async function ensureAndroidNotificationPermission(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);
  if (!Number.isFinite(apiLevel) || apiLevel < 33) return;
  try {
    const perm = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!perm) return;
    const granted = await PermissionsAndroid.check(perm);
    if (!granted) {
      await PermissionsAndroid.request(perm, {
        title: 'Persistent Userbot Notification',
        message:
          'NekoUB uses a persistent low-priority notification so Android keeps your Telegram userbot alive in the background.',
        buttonPositive: 'Allow',
        buttonNegative: 'Not Now',
      });
    }
  } catch {
    // Non-fatal: Android service still starts on devices without runtime prompt
  }
}

export function EngineProvider({
  engine,
  createAuthClient,
  importSessionString,
  children,
}: EngineProviderProps): React.JSX.Element {
  // If the singleton engine is already running/starting (e.g. reopened after swiping
  // from Recents), render immediately without flashing a loading/connecting screen!
  const [ready, setReady] = useState(() => engine.state !== 'stopped');
  const [bootError, setBootError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<EngineSnapshot>(() => engine.getSnapshot());
  const [config, setConfig] = useState<NekoConfig>(() => {
    try {
      return engine.stores.settings.get();
    } catch {
      return DEFAULT_NEKO_CONFIG;
    }
  });
  const [logs, setLogs] = useState<LogEntry[]>(() =>
    engine.getRecentLogs(MAX_UI_LOGS),
  );
  const [stats, setStats] = useState<DashboardStats>(INITIAL_STATS);
  const [permissions, setPermissions] = useState<AndroidPermissionsStatus>(INITIAL_PERMISSIONS);
  const [appUpdate, setAppUpdate] = useState<AppUpdateState>(INITIAL_UPDATE_STATE);
  const [settingsTargetSection, setSettingsTargetSection] =
    useState<SettingsSectionId | null>(null);
  const [usageNoticeSnoozed, setUsageNoticeSnoozed] = useState(false);
  const updateStateRef = useRef<AppUpdateState>(INITIAL_UPDATE_STATE);
  updateStateRef.current = appUpdate;

  const snapshotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSnapshotRef = useRef<EngineSnapshot | null>(null);
  const lastSnapshotCommitRef = useRef(0);
  const lastStateRef = useRef<EngineState>(snapshot.state);

  const logsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLogsRef = useRef<LogEntry[] | null>(null);
  const lastLogsCommitRef = useRef(0);

  const refreshStats = useCallback(async () => {
    try {
      const fgs = engine.native.foregroundService;
      const [diag, packs, scheduled] = await Promise.all([
        typeof fgs.getBackgroundDiagnostics === 'function'
          ? fgs.getBackgroundDiagnostics().catch(() => null)
          : Promise.resolve(null),
        engine.stores.stickerIndex.listPacks().catch(() => []),
        engine.stores.automations
          .listDueScheduled(Number.MAX_SAFE_INTEGER)
          .catch(() => []),
      ]);

      const fgRunning =
        diag !== null
          ? diag.fgServiceRunning
          : await fgs.isRunning().catch(() => false);
      const batteryIgnored =
        diag !== null
          ? diag.batteryOptimizationIgnored
          : await fgs.isBatteryOptimizationIgnored().catch(() => true);

      // Sum indexed sticker items across packs safely
      let totalStickers = 0;
      if (packs.length > 0) {
        const counts = await Promise.all(
          packs.map((p) =>
            engine.stores.stickerIndex
              .getPackItems(p.packId)
              .then((items) => items.length)
              .catch(() => 0),
          ),
        );
        for (const c of counts) totalStickers += c;
      }

      setStats({
        indexedStickers: totalStickers,
        indexedPacks: packs.length,
        activeAutomations: scheduled.length,
        fgServiceRunning: fgRunning,
        batteryOptimizationIgnored: batteryIgnored,
        fgServiceAvailable: fgs.isAvailable,
        wakeLockHeld: diag?.wakeLockHeld ?? false,
        wifiLockHeld: diag?.wifiLockHeld ?? false,
        powerSaveMode: diag?.powerSaveMode ?? false,
        restrictBackgroundStatus: diag?.restrictBackgroundStatus ?? 1,
        headlessTaskId: diag?.headlessTaskId ?? -1,
        bgTimersActive: diag?.bgTimersActive ?? false,
        transportMode: diag?.transportMode ?? 'websocket',
      });
    } catch {
      // Keep previous stats on transient storage error
    }
  }, [engine]);

  const refreshPermissions = useCallback(async () => {
    try {
      const perms = engine.native.permissions;
      if (perms?.isAvailable) {
        const next = await perms.getStatus();
        setPermissions(next);
      } else {
        const battery = await engine.native.foregroundService
          .isBatteryOptimizationIgnored()
          .catch(() => true);
        setPermissions((prev) => ({ ...prev, batteryUnrestricted: battery }));
      }
    } catch {
      // Keep previous permissions state
    }
  }, [engine]);

  // Hydrate settings & wire subscriptions
  useEffect(() => {
    let mounted = true;

    const init = async () => {
      try {
        // If singleton engine is already live (re-attached after Recents swipe),
        // read cached config & refresh live stats without touching MTProto state.
        const loaded =
          engine.state !== 'stopped' && engine.stores.settings.get().sessionString.trim()
            ? engine.stores.settings.get()
            : await engine.stores.settings.load();
        await engine.hydrateTelemetry?.().catch(() => {});
        if (!mounted) return;
        setConfig(loaded);
        setSnapshot(engine.getSnapshot());
        setLogs(engine.getRecentLogs(MAX_UI_LOGS));
        void syncAutoStartOnBootPreference(loaded.autoStartOnBoot).catch(() => {});
        const fgRunning = await engine.native.foregroundService.isRunning().catch(() => false);
        await Promise.all([refreshStats(), refreshPermissions()]);
        // Startup-only update check & auto-cleanup of already-installed APK
        void (async () => {
          const updater = engine.native.updater;
          if (!updater?.isAvailable) return;
          try {
            const info = await updater.getInstalledInfo();
            if (!mounted) return;

            let downloadedPath = loaded.downloadedUpdatePath || '';
            let downloadedVersionCode = loaded.downloadedUpdateVersionCode || 0;

            if (shouldCleanupDownloadedApk(info.versionCode, downloadedVersionCode, downloadedPath)) {
              await updater.deleteFile(downloadedPath).catch(() => {});
              await updater.cleanupUpdatesDir(null).catch(() => {});
              downloadedPath = '';
              downloadedVersionCode = 0;
              await engine.stores.settings
                .update({ downloadedUpdatePath: '', downloadedUpdateVersionCode: 0 })
                .catch(() => {});
            } else if (downloadedPath) {
              const exists = await updater.fileExists(downloadedPath).catch(() => false);
              if (!exists) {
                downloadedPath = '';
                downloadedVersionCode = 0;
                await engine.stores.settings
                  .update({ downloadedUpdatePath: '', downloadedUpdateVersionCode: 0 })
                  .catch(() => {});
              }
            }

            const applyManifest = (manifest: UpdateManifest | null) => {
              const available = isUpdateAvailable(manifest, info.versionCode) ? manifest : null;
              const selectedApk = available
                ? selectApkForAbis(available, info.supportedAbis)
                : null;
              if (!mounted) return;
              setAppUpdate((prev) => ({
                ...prev,
                installedVersionName: info.versionName,
                installedVersionCode: info.versionCode,
                supportedAbis: info.supportedAbis,
                availableManifest: available && selectedApk ? available : null,
                selectedApk,
                downloadedPath:
                  available && downloadedPath && downloadedVersionCode === available.versionCode
                    ? downloadedPath
                    : null,
                downloadedVersionCode:
                  available && downloadedPath && downloadedVersionCode === available.versionCode
                    ? downloadedVersionCode
                    : 0,
              }));
            };

            const cached = parseUpdateManifest(loaded.cachedUpdateManifestJson);
            applyManifest(cached);

            if (shouldCheckForUpdate(loaded.lastUpdateCheckAt, loaded.updateCheckIntervalHours)) {
              setAppUpdate((prev) => ({ ...prev, checking: true, error: null }));
              try {
                const fresh = await fetchUpdateManifest(UPDATE_MANIFEST_URL);
                if (!mounted) return;
                if (
                  downloadedPath &&
                  downloadedVersionCode > 0 &&
                  fresh.versionCode > downloadedVersionCode
                ) {
                  await updater.deleteFile(downloadedPath).catch(() => {});
                  downloadedPath = '';
                  downloadedVersionCode = 0;
                }
                await engine.stores.settings
                  .update({
                    lastUpdateCheckAt: Date.now(),
                    cachedUpdateManifestJson: JSON.stringify(fresh),
                    downloadedUpdatePath: downloadedPath,
                    downloadedUpdateVersionCode: downloadedVersionCode,
                  })
                  .catch(() => {});
                applyManifest(fresh);
              } catch {
                // Keep cached state quietly on startup network failure
              } finally {
                if (mounted) {
                  setAppUpdate((prev) => ({ ...prev, checking: false }));
                }
              }
            }
          } catch {
            // Non-fatal updater init failure
          }
        })();
        if (mounted) {
          setReady(true);
          if (
            loaded.sessionString.trim() &&
            engine.state === 'stopped' &&
            (fgRunning || loaded.autoStartOnBoot)
          ) {
            void engine.start(fgRunning ? 'device rebooted' : 'started').catch(() => {});
          }
        }
      } catch (err) {
        if (mounted) {
          setBootError(err instanceof Error ? err.message : String(err));
          setReady(true);
        }
      }
    };

    void init();

    // Throttled EngineSnapshot subscription (immediate on state transitions, 120ms coalesced otherwise)
    const unsubSnap = engine.subscribe((nextSnap) => {
      pendingSnapshotRef.current = nextSnap;
      const elapsed = Date.now() - lastSnapshotCommitRef.current;
      const immediateStateChange = nextSnap.state !== lastStateRef.current;

      if (elapsed >= SNAPSHOT_THROTTLE_MS || immediateStateChange) {
        if (snapshotTimerRef.current) {
          clearTimeout(snapshotTimerRef.current);
          snapshotTimerRef.current = null;
        }
        lastSnapshotCommitRef.current = Date.now();
        const toCommit = pendingSnapshotRef.current;
        pendingSnapshotRef.current = null;
        if (mounted && toCommit) {
          lastStateRef.current = toCommit.state;
          setSnapshot(toCommit);
        }
      } else if (!snapshotTimerRef.current) {
        snapshotTimerRef.current = setTimeout(() => {
          snapshotTimerRef.current = null;
          lastSnapshotCommitRef.current = Date.now();
          const toCommit = pendingSnapshotRef.current;
          pendingSnapshotRef.current = null;
          if (mounted && toCommit) {
            lastStateRef.current = toCommit.state;
            setSnapshot(toCommit);
          }
        }, SNAPSHOT_THROTTLE_MS - elapsed);
      }
    });

    // Throttled Logs subscription
    const unsubLogs = engine.subscribeLogs((entries) => {
      pendingLogsRef.current =
        entries.length > MAX_UI_LOGS ? entries.slice(-MAX_UI_LOGS) : entries;
      const elapsed = Date.now() - lastLogsCommitRef.current;
      if (elapsed >= LOGS_THROTTLE_MS) {
        if (logsTimerRef.current) {
          clearTimeout(logsTimerRef.current);
          logsTimerRef.current = null;
        }
        lastLogsCommitRef.current = Date.now();
        const toCommit = pendingLogsRef.current;
        pendingLogsRef.current = null;
        if (mounted && toCommit) setLogs(toCommit);
      } else if (!logsTimerRef.current) {
        logsTimerRef.current = setTimeout(() => {
          logsTimerRef.current = null;
          lastLogsCommitRef.current = Date.now();
          const toCommit = pendingLogsRef.current;
          pendingLogsRef.current = null;
          if (mounted && toCommit) setLogs(toCommit);
        }, LOGS_THROTTLE_MS - elapsed);
      }
    });

    // Settings subscription
    const unsubConfig = engine.stores.settings.subscribe((nextConfig) => {
      if (mounted) {
        setConfig(nextConfig);
      }
    });

    // Foreground service status events
    const unsubFgs = engine.native.foregroundService.onServiceAction(() => {
      void refreshStats();
    });

    // Re-check battery exemption, optional permissions & stats whenever app returns to foreground
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void refreshStats();
        void refreshPermissions();
      }
    });

    return () => {
      mounted = false;
      unsubSnap();
      unsubLogs();
      unsubConfig();
      unsubFgs();
      appStateSub.remove();
      if (snapshotTimerRef.current) clearTimeout(snapshotTimerRef.current);
      if (logsTimerRef.current) clearTimeout(logsTimerRef.current);
    };
  }, [engine, refreshStats, refreshPermissions]);

  // Refresh foreground service status whenever engine state changes
  useEffect(() => {
    if (ready) {
      void refreshStats();
    }
  }, [ready, snapshot.state, refreshStats]);

  const startEngine = useCallback(async () => {
    await ensureAndroidNotificationPermission();
    await engine.start('started');
    await refreshStats();
  }, [engine, refreshStats]);

  const stopEngine = useCallback(async () => {
    await engine.stop();
    await refreshStats();
  }, [engine, refreshStats]);

  const reconnectEngine = useCallback(async () => {
    await engine.reconnect();
  }, [engine]);

  const reloadPlugins = useCallback(async () => {
    const res = await engine.reloadPlugins();
    await refreshStats();
    return res;
  }, [engine, refreshStats]);

  const setPluginEnabled = useCallback(
    async (pluginId: string, enabled: boolean) => {
      await engine.setPluginEnabled(pluginId, enabled);
    },
    [engine],
  );

  const updateConfig = useCallback(
    async (patch: Partial<NekoConfig>) => {
      const updated = await engine.stores.settings.update(patch);
      if (typeof patch.autoStartOnBoot === 'boolean') {
        void syncAutoStartOnBootPreference(patch.autoStartOnBoot).catch(() => {});
      }
      if (typeof patch.aggressiveKeepAlive === 'boolean' && engine.state === 'running') {
        const who = engine.getSnapshot().account?.username
          ? `@${engine.getSnapshot().account?.username}`
          : engine.getSnapshot().account?.displayName ?? 'Telegram';
        void engine.native.foregroundService
          .start({
            title: 'NekoUB',
            text: `Connected as ${who} • ${engine.getSnapshot().loadedPluginCount} plugins`,
            keepWakeLock: patch.aggressiveKeepAlive,
          })
          .then(() => {
            setTimeout(() => {
              void refreshStats();
            }, 250);
          })
          .catch(() => {});
      }
      setConfig(updated);
      return updated;
    },
    [engine, refreshStats],
  );

  const resetStickerDefaults = useCallback(async () => {
    const cleared = await engine.stores.settings.update({
      stickersetBase: '',
      stickersetNameFormat: '',
      stickersetTitleFormat: '',
      themedStickersetShortname: '',
      themedStickersetDisplayName: '',
    });
    const activeProfile = engine.getSnapshot().account ?? cleared.accountProfile;
    if (activeProfile) {
      const applied = await engine.stores.settings.applyAccountDefaults(activeProfile);
      setConfig(applied);
      return applied;
    }
    setConfig(cleared);
    return cleared;
  }, [engine]);

  const completeAuthLogin = useCallback(
    async (params: AuthCompletionParams) => {
      // Clear any previous session SQLite DB so the freshly authorized session is always imported cleanly
      await engine.stop().catch(() => {});
      await deleteRnSessionDatabase('nekoub_user_session.db');
      await engine.stores.settings.update({
        presetId: params.presetId,
        apiId: params.apiId,
        apiHash: params.apiHash,
        customApi: params.customApi,
        sessionString: params.sessionString,
        accountProfile: params.profile,
        cachedRestrictedChats: [],
      });
      await engine.stores.settings.applyAccountDefaults(params.profile);
      await ensureAndroidNotificationPermission();
      await engine.start('started');
      await refreshStats();
    },
    [engine, refreshStats],
  );

  const loginWithSessionString = useCallback(
    async (params: SessionImportParams) => {
      // Validate session string directly first when importSessionString helper is provided
      if (importSessionString) {
        const profile = await importSessionString(params.resolved, params.sessionString);
        await engine.stop().catch(() => {});
        await deleteRnSessionDatabase('nekoub_user_session.db');
        await engine.stores.settings.update({
          presetId: params.presetId,
          apiId: params.resolved.apiId,
          apiHash: params.resolved.apiHash,
          customApi: params.customApi,
          sessionString: params.sessionString,
          accountProfile: profile,
          cachedRestrictedChats: [],
        });
        await engine.stores.settings.applyAccountDefaults(profile);
        await ensureAndroidNotificationPermission();
        await engine.start('started');
        await refreshStats();
        return;
      }

      const prev = engine.stores.settings.get();
      await engine.stores.settings.update({
        presetId: params.presetId,
        apiId: params.resolved.apiId,
        apiHash: params.resolved.apiHash,
        customApi: params.customApi,
        sessionString: params.sessionString,
      });

      try {
        await ensureAndroidNotificationPermission();
        await engine.start('started');
        const me = engine.client ? await engine.client.getMe(true) : engine.getSnapshot().account;
        if (me) {
          await engine.stores.settings.update({ accountProfile: me });
          await engine.stores.settings.applyAccountDefaults(me);
        }
        await refreshStats();
      } catch (err) {
        // Roll back invalid session string so user stays cleanly in AuthWizard
        await engine.stop().catch(() => {});
        await engine.stores.settings.update({
          presetId: prev.presetId,
          apiId: prev.apiId,
          apiHash: prev.apiHash,
          customApi: prev.customApi,
          sessionString: '',
          accountProfile: null,
        });
        throw err;
      }
    },
    [engine, importSessionString, refreshStats],
  );

  const signOut = useCallback(async () => {
    try {
      await engine.client?.logOut().catch(() => {});
    } finally {
      await engine.stop().catch(() => {});
      await Promise.all([
        deleteRnSessionDatabase('nekoub_user_session.db'),
        deleteRnSessionDatabase('nekoub_bot_session.db'),
      ]);
      await engine.stores.settings.update({
        sessionString: '',
        accountProfile: null,
        cachedRestrictedChats: [],
      });
      await refreshStats();
    }
  }, [engine, refreshStats]);

  const refreshRestrictedChats = useCallback(async () => {
    await engine.refreshRestrictedChats?.().catch(() => {});
  }, [engine]);

  const requestBatteryExemption = useCallback(async () => {
    await engine.native.foregroundService.requestBatteryOptimizationExemption();
    setTimeout(() => {
      void refreshStats();
      void refreshPermissions();
    }, 600);
  }, [engine, refreshStats, refreshPermissions]);

  const requestAllFilesAccess = useCallback(async () => {
    await engine.native.permissions?.requestAllFilesAccess();
    setTimeout(() => {
      void refreshPermissions();
    }, 600);
  }, [engine, refreshPermissions]);

  const requestMediaPermissions = useCallback(async () => {
    await engine.native.permissions?.requestMediaPermissions();
    setTimeout(() => {
      void refreshPermissions();
    }, 600);
  }, [engine, refreshPermissions]);

  const requestNotificationsPermission = useCallback(async () => {
    if (engine.native.permissions?.isAvailable) {
      await engine.native.permissions.requestNotifications();
    } else {
      await ensureAndroidNotificationPermission();
    }
    setTimeout(() => {
      void refreshPermissions();
    }, 600);
  }, [engine, refreshPermissions]);

  const openAppSettings = useCallback(async () => {
    await engine.native.permissions?.openAppSettings();
  }, [engine]);

  const clearLogs = useCallback(() => {
    engine.clearLogs();
    setLogs([]);
  }, [engine]);

  const acceptUsageNotice = useCallback(async () => {
    await engine.stores.settings.update({ usageNoticeAccepted: true });
    setUsageNoticeSnoozed(false);
  }, [engine]);

  const remindUsageNoticeLater = useCallback(() => {
    setUsageNoticeSnoozed(true);
  }, []);

  const resetUsageNotice = useCallback(async () => {
    await engine.stores.settings.update({ usageNoticeAccepted: false });
    setUsageNoticeSnoozed(false);
  }, [engine]);

  const checkForUpdatesNow = useCallback(async () => {
    const updater = engine.native.updater;
    if (!updater?.isAvailable) return;
    setAppUpdate((prev) => ({ ...prev, checking: true, error: null }));
    try {
      const info = await updater.getInstalledInfo();
      const fresh = await fetchUpdateManifest(`${UPDATE_MANIFEST_URL}?t=${Date.now()}`);
      const currentCfg = engine.stores.settings.get();
      let downloadedPath = currentCfg.downloadedUpdatePath || '';
      let downloadedVersionCode = currentCfg.downloadedUpdateVersionCode || 0;

      if (shouldCleanupDownloadedApk(info.versionCode, downloadedVersionCode, downloadedPath)) {
        await updater.deleteFile(downloadedPath).catch(() => {});
        await updater.cleanupUpdatesDir(null).catch(() => {});
        downloadedPath = '';
        downloadedVersionCode = 0;
      } else if (downloadedPath && downloadedVersionCode !== fresh.versionCode) {
        await updater.deleteFile(downloadedPath).catch(() => {});
        downloadedPath = '';
        downloadedVersionCode = 0;
      } else if (downloadedPath) {
        const exists = await updater.fileExists(downloadedPath).catch(() => false);
        if (!exists) {
          downloadedPath = '';
          downloadedVersionCode = 0;
        }
      }

      await engine.stores.settings.update({
        lastUpdateCheckAt: Date.now(),
        cachedUpdateManifestJson: JSON.stringify(fresh),
        downloadedUpdatePath: downloadedPath,
        downloadedUpdateVersionCode: downloadedVersionCode,
      });

      const available = isUpdateAvailable(fresh, info.versionCode) ? fresh : null;
      const selectedApk = available ? selectApkForAbis(available, info.supportedAbis) : null;
      setAppUpdate((prev) => ({
        ...prev,
        installedVersionName: info.versionName,
        installedVersionCode: info.versionCode,
        supportedAbis: info.supportedAbis,
        checking: false,
        availableManifest: available && selectedApk ? available : null,
        selectedApk,
        downloadedPath:
          available && downloadedPath && downloadedVersionCode === available.versionCode
            ? downloadedPath
            : null,
        downloadedVersionCode:
          available && downloadedPath && downloadedVersionCode === available.versionCode
            ? downloadedVersionCode
            : 0,
        error: null,
      }));
    } catch (err) {
      setAppUpdate((prev) => ({
        ...prev,
        checking: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }, [engine]);

  const installDownloadedUpdate = useCallback(async () => {
    const updater = engine.native.updater;
    const state = updateStateRef.current;
    if (!updater?.isAvailable || !state.downloadedPath) return;
    setAppUpdate((prev) => ({
      ...prev,
      installing: true,
      needsInstallPermission: false,
      error: null,
    }));
    try {
      const exists = await updater.fileExists(state.downloadedPath);
      if (!exists) {
        await engine.stores.settings.update({
          downloadedUpdatePath: '',
          downloadedUpdateVersionCode: 0,
        });
        setAppUpdate((prev) => ({
          ...prev,
          installing: false,
          downloadedPath: null,
          downloadedVersionCode: 0,
          error: 'Downloaded APK was cleared by Android. Tap Download & Update again.',
        }));
        return;
      }
      const res = await updater.installApk(state.downloadedPath);
      setAppUpdate((prev) => ({
        ...prev,
        installing: false,
        needsInstallPermission: res.needsPermission,
      }));
    } catch (err) {
      setAppUpdate((prev) => ({
        ...prev,
        installing: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }, [engine]);

  const downloadAndInstallUpdate = useCallback(async () => {
    const updater = engine.native.updater;
    const state = updateStateRef.current;
    if (!updater?.isAvailable || !state.availableManifest || !state.selectedApk) return;
    if (state.downloading) return;

    const manifest = state.availableManifest;
    const asset = state.selectedApk.asset;

    if (
      state.downloadedPath &&
      state.downloadedVersionCode === manifest.versionCode &&
      (await updater.fileExists(state.downloadedPath).catch(() => false))
    ) {
      await installDownloadedUpdate();
      return;
    }

    setAppUpdate((prev) => ({
      ...prev,
      downloading: true,
      downloadProgress: { bytesWritten: 0, totalBytes: asset.sizeBytes ?? -1, progress: 0 },
      needsInstallPermission: false,
      error: null,
    }));

    try {
      const result = await updater.downloadApk(asset.url, asset.fileName, (progress) => {
        setAppUpdate((prev) => ({ ...prev, downloadProgress: progress }));
      });

      if (asset.sha256 && result.sha256.toLowerCase() !== asset.sha256.toLowerCase()) {
        await updater.deleteFile(result.path).catch(() => {});
        throw new Error('Downloaded APK checksum mismatch. Please retry.');
      }

      await updater.cleanupUpdatesDir(asset.fileName).catch(() => {});
      await engine.stores.settings.update({
        downloadedUpdatePath: result.path,
        downloadedUpdateVersionCode: manifest.versionCode,
      });

      setAppUpdate((prev) => ({
        ...prev,
        downloading: false,
        downloadProgress: {
          bytesWritten: result.bytes,
          totalBytes: result.bytes,
          progress: 1,
        },
        downloadedPath: result.path,
        downloadedVersionCode: manifest.versionCode,
      }));

      const installRes = await updater.installApk(result.path);
      setAppUpdate((prev) => ({
        ...prev,
        needsInstallPermission: installRes.needsPermission,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAppUpdate((prev) => ({
        ...prev,
        downloading: false,
        downloadProgress: null,
        error: msg.toLowerCase().includes('cancel') ? null : msg,
      }));
    }
  }, [engine, installDownloadedUpdate]);

  const cancelUpdateDownload = useCallback(async () => {
    await engine.native.updater?.cancelDownload().catch(() => {});
    setAppUpdate((prev) => ({
      ...prev,
      downloading: false,
      downloadProgress: null,
    }));
  }, [engine]);

  const isAuthorized = Boolean(config.sessionString && config.sessionString.trim().length > 0);
  const usageNoticeVisible =
    ready && isAuthorized && !config.usageNoticeAccepted && !usageNoticeSnoozed;

  const value = useMemo<EngineContextValue>(
    () => ({
      engine,
      ready,
      bootError,
      snapshot,
      config,
      isAuthorized,
      logs,
      stats,
      permissions,
      appUpdate,
      startEngine,
      stopEngine,
      reconnectEngine,
      reloadPlugins,
      setPluginEnabled,
      updateConfig,
      resetStickerDefaults,
      signOut,
      createAuthClient,
      completeAuthLogin,
      loginWithSessionString,
      refreshStats,
      refreshPermissions,
      refreshRestrictedChats,
      requestBatteryExemption,
      requestAllFilesAccess,
      requestMediaPermissions,
      requestNotificationsPermission,
      openAppSettings,
      clearLogs,
      usageNoticeVisible,
      acceptUsageNotice,
      remindUsageNoticeLater,
      resetUsageNotice,
      checkForUpdatesNow,
      downloadAndInstallUpdate,
      cancelUpdateDownload,
      installDownloadedUpdate,
      settingsTargetSection,
      jumpToSettingsSection: setSettingsTargetSection,
    }),
    [
      engine,
      ready,
      bootError,
      snapshot,
      config,
      isAuthorized,
      logs,
      stats,
      permissions,
      appUpdate,
      startEngine,
      stopEngine,
      reconnectEngine,
      reloadPlugins,
      setPluginEnabled,
      updateConfig,
      resetStickerDefaults,
      signOut,
      createAuthClient,
      completeAuthLogin,
      loginWithSessionString,
      refreshStats,
      refreshPermissions,
      refreshRestrictedChats,
      requestBatteryExemption,
      requestAllFilesAccess,
      requestMediaPermissions,
      requestNotificationsPermission,
      openAppSettings,
      clearLogs,
      usageNoticeVisible,
      acceptUsageNotice,
      remindUsageNoticeLater,
      resetUsageNotice,
      checkForUpdatesNow,
      downloadAndInstallUpdate,
      cancelUpdateDownload,
      installDownloadedUpdate,
      settingsTargetSection,
    ],
  );

  return <EngineContext.Provider value={value}>{children}</EngineContext.Provider>;
}

export function useEngine(): EngineContextValue {
  const ctx = useContext(EngineContext);
  if (!ctx) {
    throw new Error('useEngine() must be used inside <EngineProvider>.');
  }
  return ctx;
}
