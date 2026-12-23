import { isAndroidBackgroundTimersInstalled } from '../platform/rn/bg-timers';
import { getActiveTransportMode } from '../platform/rn/tcp-transport';
import type {
  BackgroundDiagnostics,
  ForegroundServiceAction,
  ForegroundServiceStartOptions,
  IForegroundServiceBridge,
} from './types';

declare const require: ((id: string) => unknown) | undefined;

const EVENT_SERVICE_ACTION = 'NekoForegroundAction';
const DEFAULT_COMMAND_WAKELOCK_MS = 120_000;

interface RawNekoForegroundModule {
  start(options: ForegroundServiceStartOptions): Promise<void>;
  stop(): Promise<void>;
  isRunning(): Promise<boolean>;
  updateNotification(title: string, text: string): Promise<void>;
  isBatteryOptimizationIgnored(): Promise<boolean>;
  requestBatteryOptimizationExemption(): Promise<void>;
  getBackgroundDiagnostics?(): Promise<{
    fgServiceRunning?: boolean;
    batteryOptimizationIgnored?: boolean;
    wakeLockHeld?: boolean;
    wifiLockHeld?: boolean;
    powerSaveMode?: boolean;
    restrictBackgroundStatus?: number;
    headlessTaskId?: number;
  }>;
  acquireCommandWakeLock(tag: string, timeoutMs: number): Promise<void>;
  releaseCommandWakeLock(tag: string): Promise<void>;
  setAutoStartOnBoot?(enabled: boolean): Promise<void>;
  requestNotificationPermission?(): Promise<boolean>;
  addListener?(eventName: string): void;
  removeListeners?(count: number): void;
}

interface EmitterSubscription {
  remove(): void;
}

interface MinimalEventEmitter {
  addListener(eventType: string, listener: (payload: unknown) => void): EmitterSubscription;
}

interface LoadedForegroundEnv {
  mod: RawNekoForegroundModule;
  emitter: MinimalEventEmitter | null;
}

function loadForegroundEnv(): LoadedForegroundEnv | null {
  try {
    if (typeof require !== 'function') return null;
    const rn = require('react-native') as {
      NativeModules?: Record<string, unknown>;
      NativeEventEmitter?: new (nativeModule?: unknown) => MinimalEventEmitter;
      Platform?: { OS?: string };
    };
    if (rn?.Platform?.OS !== 'android') return null;
    const mod = rn?.NativeModules?.NekoForegroundModule as RawNekoForegroundModule | undefined;
    if (!mod) return null;
    const emitter = typeof rn.NativeEventEmitter === 'function'
      ? new rn.NativeEventEmitter(mod)
      : null;
    return { mod, emitter };
  } catch {
    return null;
  }
}

const VALID_ACTIONS: ReadonlySet<string> = new Set<ForegroundServiceAction>([
  'started',
  'stopped',
  'reconnect',
  'stop_requested',
]);

export function createForegroundServiceBridge(): IForegroundServiceBridge {
  const env = loadForegroundEnv();

  return {
    get isAvailable(): boolean {
      return env !== null;
    },

    async start(options: ForegroundServiceStartOptions): Promise<void> {
      if (!env) return;
      await env.mod.start(options);
    },

    async stop(): Promise<void> {
      if (!env) return;
      await env.mod.stop();
    },

    async isRunning(): Promise<boolean> {
      if (!env) return false;
      return env.mod.isRunning();
    },

    async updateNotification(title: string, text: string): Promise<void> {
      if (!env) return;
      await env.mod.updateNotification(title, text);
    },

    async isBatteryOptimizationIgnored(): Promise<boolean> {
      if (!env) return true;
      return env.mod.isBatteryOptimizationIgnored();
    },

    async requestBatteryOptimizationExemption(): Promise<void> {
      if (!env) return;
      await env.mod.requestBatteryOptimizationExemption();
    },

    async getBackgroundDiagnostics(): Promise<BackgroundDiagnostics> {
      const bgTimersActive = isAndroidBackgroundTimersInstalled();
      const transportMode = getActiveTransportMode();
      if (!env) {
        return {
          fgServiceRunning: false,
          batteryOptimizationIgnored: true,
          wakeLockHeld: false,
          wifiLockHeld: false,
          powerSaveMode: false,
          restrictBackgroundStatus: 1,
          headlessTaskId: -1,
          bgTimersActive,
          transportMode,
        };
      }
      if (typeof env.mod.getBackgroundDiagnostics === 'function') {
        const raw = await env.mod.getBackgroundDiagnostics();
        return {
          fgServiceRunning: Boolean(raw?.fgServiceRunning),
          batteryOptimizationIgnored: raw?.batteryOptimizationIgnored ?? true,
          wakeLockHeld: Boolean(raw?.wakeLockHeld),
          wifiLockHeld: Boolean(raw?.wifiLockHeld),
          powerSaveMode: Boolean(raw?.powerSaveMode),
          restrictBackgroundStatus: raw?.restrictBackgroundStatus ?? 1,
          headlessTaskId: raw?.headlessTaskId ?? -1,
          bgTimersActive,
          transportMode,
        };
      }
      const [fgServiceRunning, batteryOptimizationIgnored] = await Promise.all([
        env.mod.isRunning().catch(() => false),
        env.mod.isBatteryOptimizationIgnored().catch(() => true),
      ]);
      return {
        fgServiceRunning,
        batteryOptimizationIgnored,
        wakeLockHeld: false,
        wifiLockHeld: false,
        powerSaveMode: false,
        restrictBackgroundStatus: 1,
        headlessTaskId: -1,
        bgTimersActive,
        transportMode,
      };
    },

    async acquireCommandWakeLock(
      tag: string,
      timeoutMs: number = DEFAULT_COMMAND_WAKELOCK_MS,
    ): Promise<void> {
      if (!env) return;
      await env.mod.acquireCommandWakeLock(tag, timeoutMs);
    },

    async releaseCommandWakeLock(tag: string): Promise<void> {
      if (!env) return;
      await env.mod.releaseCommandWakeLock(tag);
    },

    onServiceAction(listener: (action: ForegroundServiceAction) => void): () => void {
      if (!env?.emitter) {
        return () => {};
      }
      const sub = env.emitter.addListener(EVENT_SERVICE_ACTION, (payload: unknown) => {
        if (typeof payload === 'string' && VALID_ACTIONS.has(payload)) {
          listener(payload as ForegroundServiceAction);
        }
      });
      return () => {
        sub.remove();
      };
    },
  };
}

/** Optional Android-only helper to sync BootReceiver's SharedPreferences flag with UI settings. */
export async function syncAutoStartOnBootPreference(enabled: boolean): Promise<void> {
  const env = loadForegroundEnv();
  if (env?.mod.setAutoStartOnBoot) {
    await env.mod.setAutoStartOnBoot(enabled);
  }
}
