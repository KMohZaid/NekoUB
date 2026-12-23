import type { ICorePlatform, UploadFileLike } from '@mtcute/core';
import NetInfo, { type NetInfoStateType } from '@react-native-community/netinfo';
import { File as ExpoFile } from 'expo-file-system';
import { Platform } from 'react-native';

export interface RnPlatformOptions {
  onLog?: (level: number, tag: string, message: string) => void;
  defaultLogLevel?: number;
}

/**
 * React Native Android implementation of @mtcute/core's `ICorePlatform`.
 *
 * - Wires `@react-native-community/netinfo` into `onNetworkChanged` with an
 *   offline -> online bounce whenever Android switches between WiFi and Cellular,
 *   ensuring dead NATted WebSockets reconnect immediately instead of hanging 135s.
 * - Normalizes `file://` URIs via `expo-file-system` so `uploadFile` / `sendMedia`
 *   accept local Android cache file paths directly.
 */
export class RnPlatform implements ICorePlatform {
  private online = true;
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

    const unsubscribe = NetInfo.addEventListener((state) => {
      const nextOnline = Boolean(state.isConnected && state.isInternetReachable !== false);
      const transportSwitched =
        nextOnline &&
        this.online &&
        this.lastType !== null &&
        this.lastType !== state.type;

      this.online = nextOnline;
      this.lastType = state.type;

      if (bounceTimer) {
        clearTimeout(bounceTimer);
        bounceTimer = null;
      }

      if (transportSwitched) {
        // Bounce offline -> online so mtcute immediately drops stale NAT sockets
        fn(false);
        bounceTimer = setTimeout(() => {
          bounceTimer = null;
          if (this.online) fn(true);
        }, 250);
      } else {
        fn(nextOnline);
      }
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
