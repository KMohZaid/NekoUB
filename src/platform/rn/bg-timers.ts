/**
 * Android background-safe `setTimeout` / `setInterval` shim backed by
 * `NekoForegroundModule`'s native `ScheduledThreadPoolExecutor`.
 *
 * Why this is required on React Native Android:
 *  1. React Native's `JavaTimerManager` pauses all JS timers in `onHostPause()`
 *     the moment the user switches from NekoUB to Telegram.
 *  2. Even with a HeadlessJS task active, `JavaTimerManager` relies on
 *     `android.view.Choreographer` (display VSync), which stops firing when the
 *     screen turns off.
 *
 * Routing `setTimeout` / `setInterval` through `NekoForegroundModule.scheduleBgTimer`
 * uses Linux `CLOCK_MONOTONIC` directly — keeping `@mtcute/core`'s `EarlyTimer`,
 * 45s ping keepalive, `UpdatesManager`, and `.am` schedulers firing on time
 * whether foregrounded, backgrounded in Telegram, or screen-off.
 */

declare const require: ((id: string) => unknown) | undefined;

export interface NativeBgTimerModule {
  scheduleBgTimer(timerId: number, delayMs: number, repeat: boolean): void;
  cancelBgTimer(timerId: number): void;
}

export interface NativeEventSubscription {
  remove(): void;
}

export interface BgTimerRuntimeDeps {
  nativeMod: NativeBgTimerModule;
  subscribeTick(cb: (timerId: number) => void): NativeEventSubscription;
}

interface StoredTimer {
  callback: (...args: unknown[]) => void;
  args: unknown[];
  repeat: boolean;
}

let installed = false;

function resolveAndroidNativeDeps(): BgTimerRuntimeDeps | null {
  try {
    if (typeof require !== 'function') return null;
    const rn = require('react-native') as {
      DeviceEventEmitter?: {
        addListener(event: string, listener: (id: number) => void): NativeEventSubscription;
      };
      NativeModules?: Record<string, unknown>;
      Platform?: { OS?: string };
    };
    if (rn?.Platform?.OS !== 'android') return null;
    const mod = rn.NativeModules?.NekoForegroundModule as Partial<NativeBgTimerModule> | undefined;
    if (
      !mod ||
      typeof mod.scheduleBgTimer !== 'function' ||
      typeof mod.cancelBgTimer !== 'function' ||
      !rn.DeviceEventEmitter
    ) {
      return null;
    }
    const emitter = rn.DeviceEventEmitter;
    return {
      nativeMod: mod as NativeBgTimerModule,
      subscribeTick: (cb) => emitter.addListener('NekoBgTimerFire', cb),
    };
  } catch {
    return null;
  }
}

/**
 * Create a standalone pair of background-safe timer functions against any
 * `BgTimerRuntimeDeps` (exported for deterministic Vitest unit testing).
 */
export function createNativeBgTimers(deps: BgTimerRuntimeDeps): {
  setTimeout: (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => number;
  clearTimeout: (id?: number | null) => void;
  setInterval: (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => number;
  clearInterval: (id?: number | null) => void;
  dispose: () => void;
} {
  let nextId = 1;
  const active = new Map<number, StoredTimer>();

  const subscription = deps.subscribeTick((timerId) => {
    const entry = active.get(timerId);
    if (!entry) return;
    if (!entry.repeat) {
      active.delete(timerId);
    }
    try {
      entry.callback(...entry.args);
    } catch (err) {
      // Never let one timer callback break subsequent native ticks
      if (typeof queueMicrotask === 'function') {
        queueMicrotask(() => {
          throw err;
        });
      }
    }
  });

  const schedule = (
    fn: (...args: unknown[]) => void,
    delay: number | undefined,
    repeat: boolean,
    args: unknown[],
  ): number => {
    if (typeof fn !== 'function') {
      throw new TypeError('Timer callback must be a function');
    }
    const id = nextId++;
    if (nextId > 0x7fff_0000) nextId = 1;
    const numericDelay = Number(delay);
    const safeDelay = Number.isFinite(numericDelay) && numericDelay > 0 ? numericDelay : 0;

    active.set(id, { callback: fn, args, repeat });
    deps.nativeMod.scheduleBgTimer(id, safeDelay, repeat);
    return id;
  };

  const cancel = (id?: number | null): void => {
    if (typeof id !== 'number' || !Number.isFinite(id)) return;
    if (active.delete(id)) {
      deps.nativeMod.cancelBgTimer(id);
    }
  };

  return {
    setTimeout: (fn, delay, ...args) => schedule(fn, delay, false, args),
    clearTimeout: cancel,
    setInterval: (fn, delay, ...args) => schedule(fn, delay, true, args),
    clearInterval: cancel,
    dispose: () => {
      subscription.remove();
      for (const id of active.keys()) {
        deps.nativeMod.cancelBgTimer(id);
      }
      active.clear();
    },
  };
}

/** Check whether Android native background timers were successfully installed. */
export function isAndroidBackgroundTimersInstalled(): boolean {
  return installed;
}

/**
 * Install native background timers onto `globalThis` once on Android.
 * Safe no-op on non-Android hosts (Node, Vitest, Web, iOS).
 */
export function installAndroidBackgroundTimers(): boolean {
  if (installed) return true;
  const deps = resolveAndroidNativeDeps();
  if (!deps) return false;

  const timers = createNativeBgTimers(deps);
  const g = globalThis as unknown as Record<string, unknown>;
  g.setTimeout = timers.setTimeout;
  g.clearTimeout = timers.clearTimeout;
  g.setInterval = timers.setInterval;
  g.clearInterval = timers.clearInterval;

  installed = true;
  return true;
}
