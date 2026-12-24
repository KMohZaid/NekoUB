import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import type {
  ApkDownloadProgress,
  ApkDownloadResult,
  ApkInstallResult,
  INekoUpdaterBridge,
  InstalledAppInfo,
} from './types';

interface RawNekoUpdaterModule {
  getInstalledInfo(): Promise<InstalledAppInfo>;
  downloadApk(url: string, fileName: string): Promise<ApkDownloadResult>;
  cancelDownload(): Promise<boolean>;
  installApk(apkPath: string): Promise<ApkInstallResult>;
  fileExists(filePath: string): Promise<boolean>;
  deleteFile(filePath: string): Promise<boolean>;
  cleanupUpdatesDir(keepFileName: string | null): Promise<number>;
  addListener?(eventName: string): void;
  removeListeners?(count: number): void;
}

const PROGRESS_EVENT = 'NekoUpdateDownloadProgress';

export function createUpdaterBridge(): INekoUpdaterBridge {
  const nativeModule: RawNekoUpdaterModule | undefined =
    Platform.OS === 'android'
      ? (NativeModules.NekoUpdaterModule as RawNekoUpdaterModule | undefined)
      : undefined;

  if (!nativeModule) {
    return {
      isAvailable: false,
      async getInstalledInfo(): Promise<InstalledAppInfo> {
        return {
          versionName: '0.0.0',
          versionCode: 0,
          supportedAbis: [],
          canInstallPackages: false,
        };
      },
      async downloadApk(): Promise<ApkDownloadResult> {
        throw new Error('In-app APK updater is only available on Android.');
      },
      async cancelDownload(): Promise<void> {},
      async installApk(): Promise<ApkInstallResult> {
        return { started: false, needsPermission: false };
      },
      async fileExists(): Promise<boolean> {
        return false;
      },
      async deleteFile(): Promise<boolean> {
        return false;
      },
      async cleanupUpdatesDir(): Promise<number> {
        return 0;
      },
    };
  }

  const emitter = new NativeEventEmitter(nativeModule as never);

  return {
    isAvailable: true,
    getInstalledInfo: () => nativeModule.getInstalledInfo(),
    async downloadApk(
      url: string,
      fileName: string,
      onProgress?: (progress: ApkDownloadProgress) => void,
    ): Promise<ApkDownloadResult> {
      const sub = onProgress
        ? emitter.addListener(PROGRESS_EVENT, (ev: ApkDownloadProgress) => {
            onProgress(ev);
          })
        : null;
      try {
        return await nativeModule.downloadApk(url, fileName);
      } finally {
        sub?.remove();
      }
    },
    async cancelDownload(): Promise<void> {
      await nativeModule.cancelDownload();
    },
    installApk: (apkPath: string) => nativeModule.installApk(apkPath),
    fileExists: (filePath: string) => nativeModule.fileExists(filePath),
    deleteFile: (filePath: string) => nativeModule.deleteFile(filePath),
    cleanupUpdatesDir: (keepFileName?: string | null) =>
      nativeModule.cleanupUpdatesDir(keepFileName ?? null),
  };
}
