import { describe, expect, it } from 'vitest';
import { PluginManager } from '../../src/engine/plugin-manager';
import {
  DEFAULT_NEKO_CONFIG,
  type INekoEngine,
  type Plugin,
} from '../../src/engine/types';
import type { INekoNativeBridge } from '../../src/native/types';
import { ALL_PUBLIC_PLUGINS, getAllPublicPlugins } from '../../src/plugins';

const noopNativeBridge = {
  media: { isAvailable: false },
  shell: { isAvailable: false },
  foregroundService: {
    isAvailable: false,
    start: async () => {},
    stop: async () => {},
    isRunning: async () => false,
    updateNotification: async () => {},
    isBatteryOptimizationIgnored: async () => true,
    requestBatteryOptimizationExemption: async () => {},
    acquireCommandWakeLock: async () => {},
    releaseCommandWakeLock: async () => {},
    onServiceAction: () => () => {},
  },
} as unknown as INekoNativeBridge;

const stubEngine = {
  log: () => {},
} as unknown as INekoEngine;

describe('Public plugin registry integration', () => {
  it('exports exactly 24 public plugins with unique IDs and unique triggers/aliases', () => {
    const plugins: Plugin[] = getAllPublicPlugins();
    expect(plugins.length).toBe(24);
    expect(ALL_PUBLIC_PLUGINS.length).toBe(24);

    const seenIds = new Set<string>();
    const seenTriggers = new Map<string, string>();

    for (const plugin of plugins) {
      expect(seenIds.has(plugin.id), `Duplicate plugin id: ${plugin.id}`).toBe(false);
      seenIds.add(plugin.id);

      for (const cmd of plugin.commands) {
        const names = [cmd.trigger, ...(cmd.aliases ?? [])];
        for (const name of names) {
          const key = name.toLowerCase();
          expect(
            seenTriggers.has(key),
            `Duplicate trigger/alias "${key}" between ${seenTriggers.get(key)} and ${plugin.id}`,
          ).toBe(false);
          seenTriggers.set(key, plugin.id);
        }
      }
    }
  });

  it('registers all 24 plugins into PluginManager and keeps opt-in plugins disabled by default', () => {
    const manager = new PluginManager(stubEngine, noopNativeBridge);
    const plugins = getAllPublicPlugins();
    manager.registerAll(plugins);

    expect(manager.getTotalCount()).toBe(24);

    const expectedDisabled = new Set([
      'demo',
      'automessages',
      'sangmata',
      'sudo_and_share',
      'spam',
      'todoist',
      'web',
    ]);

    const infos = manager.getRuntimeInfos(DEFAULT_NEKO_CONFIG);
    for (const info of infos) {
      expect(info.enabled, `Unexpected default enabled state for ${info.id}`).toBe(
        !expectedDisabled.has(info.id),
      );
    }
  });
});
