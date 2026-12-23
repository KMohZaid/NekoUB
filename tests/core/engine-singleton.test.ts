import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getExistingSingletonEngine,
  getOrCreateSingletonEngine,
  resetSingletonEngine,
} from '../../src/engine/singleton';
import type { INekoEngine } from '../../src/engine/types';

describe('engine singleton (Recents swipe survival)', () => {
  afterEach(() => {
    resetSingletonEngine();
  });

  it('returns the exact same engine instance across Activity remounts', () => {
    expect(getExistingSingletonEngine()).toBeNull();

    const fakeEngine = { state: 'running' } as unknown as INekoEngine;
    const factory = vi.fn(() => fakeEngine);

    const first = getOrCreateSingletonEngine(factory);
    const second = getOrCreateSingletonEngine(factory);

    expect(first).toBe(fakeEngine);
    expect(second).toBe(fakeEngine);
    expect(getExistingSingletonEngine()).toBe(fakeEngine);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('resets cleanly when requested', () => {
    const firstEngine = { state: 'running' } as unknown as INekoEngine;
    const secondEngine = { state: 'stopped' } as unknown as INekoEngine;

    expect(getOrCreateSingletonEngine(() => firstEngine)).toBe(firstEngine);
    resetSingletonEngine();
    expect(getExistingSingletonEngine()).toBeNull();
    expect(getOrCreateSingletonEngine(() => secondEngine)).toBe(secondEngine);
  });
});
