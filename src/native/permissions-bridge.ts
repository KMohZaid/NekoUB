import type {
  AndroidPermissionsStatus,
  INekoPermissionsBridge,
} from './types';

declare const require: ((id: string) => unknown) | undefined;

interface RawNekoPermissionsModule {
  getPermissionsStatus(): Promise<AndroidPermissionsStatus>;
  requestAllFilesAccess(): Promise<boolean>;
  requestMediaPermissions(): Promise<boolean>;
  requestNotifications(): Promise<boolean>;
  openAppSettings(): Promise<void>;
}

function loadNativePermissionsModule(): RawNekoPermissionsModule | null {
  try {
    if (typeof require !== 'function') return null;
    const rn = require('react-native') as {
      NativeModules?: Record<string, unknown>;
      Platform?: { OS?: string };
    };
    if (rn?.Platform?.OS !== 'android') return null;
    const mod = rn?.NativeModules?.NekoPermissionsModule as
      | Partial<RawNekoPermissionsModule>
      | undefined;
    if (!mod || typeof mod.getPermissionsStatus !== 'function') return null;
    return mod as RawNekoPermissionsModule;
  } catch {
    return null;
  }
}

const DEFAULT_STATUS: AndroidPermissionsStatus = {
  allFilesAccess: false,
  mediaAccess: false,
  notifications: true,
  batteryUnrestricted: true,
  sdkInt: 0,
};

export function createPermissionsBridge(): INekoPermissionsBridge {
  const nativeMod = loadNativePermissionsModule();

  return {
    get isAvailable(): boolean {
      return nativeMod !== null;
    },

    async getStatus(): Promise<AndroidPermissionsStatus> {
      if (!nativeMod) return { ...DEFAULT_STATUS };
      return nativeMod.getPermissionsStatus();
    },

    async requestAllFilesAccess(): Promise<boolean> {
      if (!nativeMod) return false;
      return nativeMod.requestAllFilesAccess();
    },

    async requestMediaPermissions(): Promise<boolean> {
      if (!nativeMod) return false;
      return nativeMod.requestMediaPermissions();
    },

    async requestNotifications(): Promise<boolean> {
      if (!nativeMod) return true;
      return nativeMod.requestNotifications();
    },

    async openAppSettings(): Promise<void> {
      if (!nativeMod) return;
      await nativeMod.openAppSettings();
    },
  };
}
