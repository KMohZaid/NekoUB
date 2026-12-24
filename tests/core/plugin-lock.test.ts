import { describe, expect, it } from 'vitest';
import { hashPluginPassphrase, verifyPluginPassphrase } from '../../src/engine/plugin-lock';
import { PluginManager } from '../../src/engine/plugin-manager';
import { DEFAULT_NEKO_CONFIG, type INekoEngine } from '../../src/engine/types';
import type { INekoNativeBridge } from '../../src/native/types';
import { spamPlugin } from '../../src/plugins/utility/spam';

describe('locked plugin passphrase protection', () => {
  it('hashes and verifies passphrases cleanly with SHA-256', () => {
    const hash = hashPluginPassphrase('my-secret-passphrase');
    expect(hash).toHaveLength(64);
    expect(verifyPluginPassphrase('my-secret-passphrase', hash)).toBe(true);
    expect(verifyPluginPassphrase('  my-secret-passphrase  ', hash)).toBe(true);
    expect(verifyPluginPassphrase('wrong-passphrase', hash)).toBe(false);
    expect(verifyPluginPassphrase('my-secret-passphrase', '')).toBe(false);
    expect(verifyPluginPassphrase('my-secret-passphrase', 'short')).toBe(false);
  });

  it('blocks spam plugin from enabling until unlocked in unlockedPlugins', () => {
    const pm = new PluginManager(
      { log: () => {} } as unknown as INekoEngine,
      {} as INekoNativeBridge,
    );
    pm.registerAll([spamPlugin]);

    // Even if enabledPlugins.spam is forced true, locked plugin stays disabled & locked
    const forcedCfg = {
      ...DEFAULT_NEKO_CONFIG,
      enabledPlugins: { ...DEFAULT_NEKO_CONFIG.enabledPlugins, spam: true },
      unlockedPlugins: {},
    };
    expect(pm.isPluginConfiguredEnabled(spamPlugin, forcedCfg)).toBe(false);
    const lockedInfo = pm.getRuntimeInfos(forcedCfg)[0];
    expect(lockedInfo.locked).toBe(true);
    expect(lockedInfo.enabled).toBe(false);

    // Once unlocked, it can be enabled normally
    const unlockedCfg = {
      ...forcedCfg,
      unlockedPlugins: { spam: true },
    };
    expect(pm.isPluginConfiguredEnabled(spamPlugin, unlockedCfg)).toBe(true);
    const unlockedInfo = pm.getRuntimeInfos(unlockedCfg)[0];
    expect(unlockedInfo.locked).toBe(false);
    expect(unlockedInfo.enabled).toBe(true);
  });
});
