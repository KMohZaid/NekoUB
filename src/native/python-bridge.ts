import type {
  INekoPythonBridge,
  PythonEvalContext,
  PythonEvalResult,
} from './types';

declare const require: ((id: string) => unknown) | undefined;

interface RawNekoPythonModule {
  getVersion(): Promise<string>;
  evalCode(taskId: string, code: string, contextJson: string): Promise<PythonEvalResult>;
  kill(taskId: string): Promise<boolean>;
  killAll(): Promise<number>;
}

function loadNativePythonModule(): RawNekoPythonModule | null {
  try {
    if (typeof require !== 'function') return null;
    const rn = require('react-native') as {
      NativeModules?: Record<string, unknown>;
      Platform?: { OS?: string };
    };
    if (rn?.Platform?.OS !== 'android') return null;
    const mod = rn?.NativeModules?.NekoPythonModule as Partial<RawNekoPythonModule> | undefined;
    if (!mod || typeof mod.evalCode !== 'function') return null;
    return mod as RawNekoPythonModule;
  } catch {
    return null;
  }
}

export function createPythonBridge(): INekoPythonBridge {
  const nativeMod = loadNativePythonModule();

  return {
    get isAvailable(): boolean {
      return nativeMod !== null;
    },

    async getVersion(): Promise<string | null> {
      if (!nativeMod || typeof nativeMod.getVersion !== 'function') return null;
      try {
        return await nativeMod.getVersion();
      } catch {
        return null;
      }
    },

    async eval(
      taskId: string,
      code: string,
      context: PythonEvalContext,
    ): Promise<PythonEvalResult> {
      if (!nativeMod) {
        throw new Error('Embedded Python (Chaquopy) is unavailable on this platform.');
      }
      return nativeMod.evalCode(taskId, code, JSON.stringify(context));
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
