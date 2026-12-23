import type { INekoShellBridge, ShellExecOptions, ShellExecResult } from './types';

declare const require: ((id: string) => unknown) | undefined;

interface RawNekoShellModule {
  exec(
    taskId: string,
    command: string,
    options: ShellExecOptions | null,
  ): Promise<ShellExecResult>;
  kill(taskId: string): Promise<boolean>;
  killAll(): Promise<number>;
}

function getNativeShellModule(): RawNekoShellModule | null {
  try {
    if (typeof require !== 'function') return null;
    const rn = require('react-native') as {
      NativeModules?: Record<string, unknown>;
      Platform?: { OS?: string };
    };
    if (rn?.Platform?.OS !== 'android') return null;
    const mod = rn?.NativeModules?.NekoShellModule as RawNekoShellModule | undefined;
    return mod ?? null;
  } catch {
    return null;
  }
}

function requireModule(mod: RawNekoShellModule | null): RawNekoShellModule {
  if (!mod) {
    throw new Error('NekoShellModule is only available on Android builds with native modules linked.');
  }
  return mod;
}

export function createShellBridge(): INekoShellBridge {
  const nativeMod = getNativeShellModule();

  return {
    get isAvailable(): boolean {
      return nativeMod !== null;
    },

    async exec(
      taskId: string,
      command: string,
      options?: ShellExecOptions,
    ): Promise<ShellExecResult> {
      return requireModule(nativeMod).exec(taskId, command, options ?? null);
    },

    async kill(taskId: string): Promise<boolean> {
      if (!nativeMod) return false;
      return nativeMod.kill(taskId);
    },

    async killAll(): Promise<number> {
      if (!nativeMod) return 0;
      return nativeMod.killAll();
    },
  };
}
