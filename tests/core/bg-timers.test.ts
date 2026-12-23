import { describe, expect, it, vi } from 'vitest';
import { createNativeBgTimers } from '../../src/platform/rn/bg-timers';

describe('createNativeBgTimers', () => {
  it('fires one-shot setTimeout with arguments and clears after firing', () => {
    let tickListener: ((id: number) => void) | null = null;
    const scheduled: Array<{ id: number; delayMs: number; repeat: boolean }> = [];
    const cancelled: number[] = [];

    const timers = createNativeBgTimers({
      nativeMod: {
        scheduleBgTimer: (id, delayMs, repeat) => scheduled.push({ id, delayMs, repeat }),
        cancelBgTimer: (id) => cancelled.push(id),
      },
      subscribeTick: (cb) => {
        tickListener = cb;
        return { remove: vi.fn() };
      },
    });

    const spy = vi.fn();
    const id = timers.setTimeout(spy, 45_000, 'ping', 42);
    expect(scheduled).toEqual([{ id, delayMs: 45_000, repeat: false }]);

    tickListener!(id);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('ping', 42);

    // Subsequent duplicate tick is ignored because one-shot was removed
    tickListener!(id);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(cancelled).toEqual([]);
    timers.dispose();
  });

  it('cancels pending timers and ignores late native ticks', () => {
    let tickListener: ((id: number) => void) | null = null;
    const cancelled: number[] = [];

    const timers = createNativeBgTimers({
      nativeMod: {
        scheduleBgTimer: vi.fn(),
        cancelBgTimer: (id) => cancelled.push(id),
      },
      subscribeTick: (cb) => {
        tickListener = cb;
        return { remove: vi.fn() };
      },
    });

    const spy = vi.fn();
    const id = timers.setTimeout(spy, 1000);
    timers.clearTimeout(id);
    timers.clearTimeout(undefined);
    timers.clearTimeout(null);

    expect(cancelled).toEqual([id]);
    tickListener!(id);
    expect(spy).not.toHaveBeenCalled();
    timers.dispose();
  });

  it('fires setInterval repeatedly until clearInterval and clamps invalid delays to 0', () => {
    let tickListener: ((id: number) => void) | null = null;
    const scheduled: Array<{ id: number; delayMs: number; repeat: boolean }> = [];

    const timers = createNativeBgTimers({
      nativeMod: {
        scheduleBgTimer: (id, delayMs, repeat) => scheduled.push({ id, delayMs, repeat }),
        cancelBgTimer: vi.fn(),
      },
      subscribeTick: (cb) => {
        tickListener = cb;
        return { remove: vi.fn() };
      },
    });

    const spy = vi.fn();
    const id = timers.setInterval(spy, -50);
    expect(scheduled[0]).toEqual({ id, delayMs: 0, repeat: true });

    tickListener!(id);
    tickListener!(id);
    tickListener!(id);
    expect(spy).toHaveBeenCalledTimes(3);

    timers.clearInterval(id);
    tickListener!(id);
    expect(spy).toHaveBeenCalledTimes(3);
    timers.dispose();
  });
});
