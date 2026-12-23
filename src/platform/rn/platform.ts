import type { ICorePlatform, UploadFileLike } from '@mtcute/core';
import NetInfo, { type NetInfoStateType } from '@react-native-community/netinfo';
import { File as ExpoFile } from 'expo-file-system';
import { Platform } from 'react-native';

export interface RnPlatformOptions {
  onLog?: (level: number, tag: string, message: string) => void;
  defaultLogLevel?: number;
  /** Optional NetInfo override for deterministic Vitest unit tests. */
  netInfoSubscribe?: (listener: (state: NetInfoMinimalState) => void) => () => void;
}

export interface NetInfoMinimalState {
  isConnected: boolean | null;
  isInternetReachable: boolean | null;
  type: NetInfoStateType;
}

/**
 * React Native Android implementation of @mtcute/core's `ICorePlatform`.
 *
 * - Wires `@react-native-community/netinfo` into `onNetworkChanged` with strict
 *   state-transition filtering:
 *     * NEVER calls `fn(true)` on the initial subscription callback or on redundant
 *       online -> online updates (e.g. 5G <-> 4G cellular generation changes), which
 *       would otherwise force `SessionConnection.notifyNetworkChanged(true)` to tear
 *       down a healthy live MTProto socket mid-RPC.
 *     * Only bounces `offline -> online` on genuine interface changes (e.g. WiFi <-> Cellular)
 *       so stale NAT mappings recover immediately.
 * - Normalizes `file://` URIs via `expo-file-system` so `uploadFile` / `sendMedia`
 *   accept local Android cache file paths directly.
 */
export class RnPlatform implements ICorePlatform {
  private online = true;
  private initialized = false;
  private lastType: NetInfoStateType | null = null;
  private readonly exitListeners = new Set<() => void>();

  constructor(private readonly options: RnPlatformOptions = {}) {}

  getDeviceModel(): string {
    return `Android ${String(Platform.Version)}`;
  }

  getDefaultLogLevel(): number | null {
    if (typeof this.options.defaultLogLevel === 'number') {
      return this.options.defaultLogLevel;
    }
    return typeof __DEV__ !== 'undefined' && __DEV__ ? 3 : 2;
  }

  log(_color: number, level: number, tag: string, fmt: string, args: unknown[]): void {
    if (this.options.onLog) {
      let argIdx = 0;
      const formatted = fmt.replace(/%[sdjbehl%]/g, (token) => {
        if (token === '%%') return '%';
        const val = args[argIdx++];
        if (val instanceof Error) return val.message;
        if (typeof val === 'object' && val !== null) {
          try {
            return JSON.stringify(val);
          } catch {
            return String(val);
          }
        }
        return String(val ?? '');
      });
      this.options.onLog(level, tag, formatted);
      return;
    }

    if (typeof __DEV__ !== 'undefined' && __DEV__ && level <= 2) {
      console.warn(`[mtcute:${tag}]`, fmt, ...args);
    }
  }

  beforeExit(fn: () => void): () => void {
    this.exitListeners.add(fn);
    return () => {
      this.exitListeners.delete(fn);
    };
  }

  /** Flush pending SQLite storage transactions when the userbot service stops. */
  triggerExit(): void {
    for (const fn of this.exitListeners) {
      try {
        fn();
      } catch {
        // Ignore cleanup callback errors
      }
    }
  }

  isOnline(): boolean {
    return this.online;
  }

  onNetworkChanged(fn: (connected: boolean) => void): () => void {
    let bounceTimer: ReturnType<typeof setTimeout> | null = null;
    const subscribe =
      this.options.netInfoSubscribe ??
      ((cb: (state: NetInfoMinimalState) => void) =>
        NetInfo.addEventListener((state) => {
          cb({
            isConnected: state.isConnected,
            isInternetReachable: state.isInternetReachable,
            type: state.type,
          });
        }));

    const unsubscribe = subscribe((state) => {
      // Treat `isConnected === true` as online unless explicitly marked unreachable (`false`),
      // ignoring transient `unknown` startup states before Android resolves the active network.
      if (state.type === 'unknown' && state.isConnected === null) {
        return;
      }
      const nextOnline = Boolean(state.isConnected && state.isInternetReachable !== false);

      if (!this.initialized) {
        this.initialized = true;
        const prevOnline = this.online;
        this.online = nextOnline;
        this.lastType = state.type;
        // Only notify mtcute on initial snapshot if actually offline; never tear down
        // a freshly established socket with a spurious `fn(true)`.
        if (prevOnline !== nextOnline) {
          fn(nextOnline);
        }
        return;
      }

      const prevOnline = this.online;
      const prevType = this.lastType;
      const transportSwitched =
        nextOnline &&
        prevOnline &&
        prevType !== null &&
        prevType !== 'unknown' &&
        prevType !== 'none' &&
        state.type !== 'unknown' &&
        state.type !== 'none' &&
        prevType !== state.type;

      this.online = nextOnline;
      this.lastType = state.type;

      if (transportSwitched) {
        if (bounceTimer) {
          clearTimeout(bounceTimer);
          bounceTimer = null;
        }
        // Bounce offline -> online so mtcute drops stale NAT sockets across WiFi <-> Cellular
        fn(false);
        bounceTimer = setTimeout(() => {
          bounceTimer = null;
          if (this.online) fn(true);
        }, 250);
      } else if (prevOnline !== nextOnline) {
        if (bounceTimer) {
          clearTimeout(bounceTimer);
          bounceTimer = null;
        }
        fn(nextOnline);
      }
      // Otherwise: redundant online -> online (e.g. 5G <-> 4G or capabilities update) -> NO-OP!
    });

    return () => {
      if (bounceTimer) clearTimeout(bounceTimer);
      unsubscribe();
    };
  }

  async normalizeFile(
    file: UploadFileLike,
  ): Promise<{ file?: UploadFileLike; fileSize?: number; fileName?: string } | null> {
    if (typeof file === 'string' && (file.startsWith('file://') || file.startsWith('/'))) {
      const uri = file.startsWith('file://') ? file : `file://${file}`;
      const expoFile = new ExpoFile(uri);
      const bytes = await expoFile.bytes();
      const fileName = uri.split('/').pop()?.split('?')[0] || 'file';
      return {
        file: bytes,
        fileSize: bytes.byteLength,
        fileName,
      };
    }
    return null;
  }
}
