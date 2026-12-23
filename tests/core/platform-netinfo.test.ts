import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@react-native-community/netinfo', () => ({
  default: { addEventListener: vi.fn(() => () => {}) },
}));
vi.mock('expo-file-system', () => ({
  File: class {},
}));
vi.mock('react-native', () => ({
  Platform: { Version: 35, OS: 'android' },
}));

import { RnPlatform, type NetInfoMinimalState } from '../../src/platform/rn/platform';

describe('RnPlatform.onNetworkChanged', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ignores initial online snapshot and redundant 5G/4G online updates without reconnecting', () => {
    let listener: ((state: NetInfoMinimalState) => void) | null = null;
    const platform = new RnPlatform({
      netInfoSubscribe(cb) {
        listener = cb;
        return () => {
          listener = null;
        };
      },
    });

    const events: boolean[] = [];
    const unsub = platform.onNetworkChanged((connected) => events.push(connected));

    // Initial unknown state and initial online state MUST NOT trigger reconnect
    listener!({ isConnected: null, isInternetReachable: null, type: 'unknown' as never });
    listener!({ isConnected: true, isInternetReachable: null, type: 'cellular' as never });
    // Subsequent cellular capability / 5G <-> 4G updates while still online MUST NOT trigger reconnect
    listener!({ isConnected: true, isInternetReachable: true, type: 'cellular' as never });
    listener!({ isConnected: true, isInternetReachable: true, type: 'cellular' as never });

    expect(events).toEqual([]);
    expect(platform.isOnline()).toBe(true);
    unsub();
  });

  it('emits offline -> online transitions and bounces only on actual interface switches', () => {
    vi.useFakeTimers();
    let listener: ((state: NetInfoMinimalState) => void) | null = null;
    const platform = new RnPlatform({
      netInfoSubscribe(cb) {
        listener = cb;
        return () => {
          listener = null;
        };
      },
    });

    const events: boolean[] = [];
    const unsub = platform.onNetworkChanged((connected) => events.push(connected));

    // Initial cellular online -> no-op
    listener!({ isConnected: true, isInternetReachable: true, type: 'cellular' as never });
    expect(events).toEqual([]);

    // Actual interface switch cellular -> wifi bounces offline then online after 250ms
    listener!({ isConnected: true, isInternetReachable: true, type: 'wifi' as never });
    expect(events).toEqual([false]);
    vi.advanceTimersByTime(250);
    expect(events).toEqual([false, true]);

    // Real disconnect -> offline
    listener!({ isConnected: false, isInternetReachable: false, type: 'none' as never });
    expect(events).toEqual([false, true, false]);
    expect(platform.isOnline()).toBe(false);

    // Real reconnect -> online
    listener!({ isConnected: true, isInternetReachable: true, type: 'cellular' as never });
    expect(events).toEqual([false, true, false, true]);
    expect(platform.isOnline()).toBe(true);

    unsub();
  });
});
