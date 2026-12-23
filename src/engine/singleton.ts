import type { INekoEngine } from './types';

const GLOBAL_ENGINE_KEY = '__NEKOUB_SINGLETON_ENGINE__';

/**
 * Process-scoped engine singleton holder.
 *
 * Why this is essential on Android:
 * When the user swipes NekoUB off the Recents screen while NekoForegroundService
 * is active (`stopWithTask="false"`), Android destroys `MainActivity` (unmounting
 * `<App />`) while keeping the process, Hermes runtime, MTProto TCP socket, and
 * `NekoEngine` alive. Storing the engine in a process-level singleton ensures
 * reopening the app re-attaches instantly to the live running engine with zero
 * disconnect, zero duplicate session, and intact uptime/logs (like Termux).
 */
export function getOrCreateSingletonEngine<T extends INekoEngine = INekoEngine>(
  factory: () => T,
): T {
  const g = globalThis as unknown as Record<string, unknown>;
  const existing = g[GLOBAL_ENGINE_KEY] as T | undefined;
  if (existing) {
    return existing;
  }
  const created = factory();
  g[GLOBAL_ENGINE_KEY] = created;
  return created;
}

export function getExistingSingletonEngine(): INekoEngine | null {
  const g = globalThis as unknown as Record<string, unknown>;
  return (g[GLOBAL_ENGINE_KEY] as INekoEngine | undefined) ?? null;
}

export function resetSingletonEngine(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  delete g[GLOBAL_ENGINE_KEY];
}
