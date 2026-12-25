import type { Message } from '@mtcute/core';
import { describe, expect, it, vi } from 'vitest';
import {
  hashPluginPassphrase,
  verifyAccessSharingPassphrase,
  verifyPluginPassphrase,
} from '../../src/engine/plugin-lock';
import { PluginManager } from '../../src/engine/plugin-manager';
import {
  DEFAULT_NEKO_CONFIG,
  type AccessStore,
  type INekoEngine,
  type NekoClient,
  type NekoConfig,
  type Plugin,
} from '../../src/engine/types';
import type { INekoNativeBridge } from '../../src/native/types';
import { sudoAndSharePlugin } from '../../src/plugins/core/sudo_and_share';
import { spamPlugin } from '../../src/plugins/utility/spam';
import { exportSettingsToJson, parseImportedSettingsJson } from '../../src/ui/constants/presets';

function makeStubNative(): INekoNativeBridge {
  return {
    media: { isAvailable: false } as INekoNativeBridge['media'],
    shell: { isAvailable: false } as INekoNativeBridge['shell'],
    foregroundService: {
      isAvailable: false,
      acquireCommandWakeLock: vi.fn().mockResolvedValue(undefined),
      releaseCommandWakeLock: vi.fn().mockResolvedValue(undefined),
    } as unknown as INekoNativeBridge['foregroundService'],
  };
}

describe('locked plugin passphrase protection', () => {
  it('hashes and verifies passphrases cleanly with SHA-256', () => {
    const hash = hashPluginPassphrase('my-secret-passphrase');
    expect(hash).toHaveLength(64);
    expect(verifyPluginPassphrase('my-secret-passphrase', hash)).toBe(true);
    expect(verifyPluginPassphrase('  my-secret-passphrase  ', hash)).toBe(true);
    expect(verifyPluginPassphrase('wrong-passphrase', hash)).toBe(false);
    expect(verifyPluginPassphrase('my-secret-passphrase', '')).toBe(false);
    expect(verifyPluginPassphrase('my-secret-passphrase', 'short')).toBe(false);
    expect(verifyAccessSharingPassphrase('my-secret-passphrase', hash)).toBe(true);
    expect(verifyAccessSharingPassphrase('wrong', hash)).toBe(false);
  });

  it('blocks spam plugin from enabling until unlocked in unlockedPlugins', () => {
    const pm = new PluginManager(
      { log: () => {} } as unknown as INekoEngine,
      makeStubNative(),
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

  it('hides and disables sudo_and_share plugin and blocks delegated commands until accessSharingUnlocked is true', async () => {
    const pingHandler = vi.fn();
    const pingPlugin: Plugin = {
      id: 'test_ping',
      category: 'Core',
      description: 'ping',
      commands: [{ trigger: 'ping', description: 'ping', share: true, sudo: true, handler: pingHandler }],
    };

    const accessStore = {
      isSudoer: vi.fn().mockResolvedValue(true),
      isShareUser: vi.fn().mockResolvedValue(true),
      hasGrant: vi.fn().mockResolvedValue(true),
      isIgnoredChat: vi.fn().mockResolvedValue(false),
    } as unknown as AccessStore;

    const client = {
      selfId: 1,
      isConnected: true,
      isBotClient: false,
    } as unknown as NekoClient;

    const pm = new PluginManager(
      { log: () => {}, stores: { access: accessStore } } as unknown as INekoEngine,
      makeStubNative(),
    );
    pm.registerAll([sudoAndSharePlugin, pingPlugin]);

    const lockedCfg: NekoConfig = {
      ...DEFAULT_NEKO_CONFIG,
      accessSharingUnlocked: false,
      enabledPlugins: {
        ...DEFAULT_NEKO_CONFIG.enabledPlugins,
        sudo_and_share: true,
        test_ping: true,
      },
    };
    await pm.activateAll(client, null, lockedCfg);

    // sudo_and_share must stay hidden, locked, and disabled while accessSharingUnlocked is false
    expect(pm.isPluginConfiguredEnabled(sudoAndSharePlugin, lockedCfg)).toBe(false);
    const sudoLockedInfo = pm.getRuntimeInfos(lockedCfg).find((p) => p.id === 'sudo_and_share')!;
    expect(sudoLockedInfo.hidden).toBe(true);
    expect(sudoLockedInfo.locked).toBe(true);
    expect(sudoLockedInfo.enabled).toBe(false);

    // Delegated user command `,ping` is silently blocked while Sharing Account Access is locked
    const delegatedMsg = {
      id: 42,
      text: ',ping',
      isOutgoing: false,
      isService: false,
      isScheduled: false,
      chat: { id: 999, type: 'chat', title: 'Group' },
      sender: { id: 2, type: 'user', isBot: false },
    } as unknown as Message;

    expect(await pm.handleMessage(delegatedMsg, false, client, null, lockedCfg)).toBe(false);
    expect(pingHandler).not.toHaveBeenCalled();

    // Once unlocked via passphrase, sudo_and_share becomes visible & delegated commands work
    const unlockedCfg: NekoConfig = { ...lockedCfg, accessSharingUnlocked: true };
    expect(pm.isPluginConfiguredEnabled(sudoAndSharePlugin, unlockedCfg)).toBe(true);
    const sudoUnlockedInfo = pm
      .getRuntimeInfos(unlockedCfg)
      .find((p) => p.id === 'sudo_and_share')!;
    expect(sudoUnlockedInfo.hidden).toBe(false);
    expect(sudoUnlockedInfo.locked).toBe(false);
    expect(sudoUnlockedInfo.enabled).toBe(true);

    expect(await pm.handleMessage(delegatedMsg, false, client, null, unlockedCfg)).toBe(true);
    expect(pingHandler).toHaveBeenCalledTimes(1);
  });

  it('never exports or imports accessSharingUnlocked or accessSharingEnabled in Settings JSON backups', () => {
    const unlockedCfg: NekoConfig = {
      ...DEFAULT_NEKO_CONFIG,
      accessSharingUnlocked: true,
      accessSharingEnabled: true,
    };
    const exported = exportSettingsToJson(unlockedCfg);
    expect(exported).not.toContain('accessSharingUnlocked');
    expect(exported).not.toContain('accessSharingEnabled');

    const tampered = JSON.stringify({
      format: 'nekoub-settings-v1',
      settings: {
        cmdPrefix: '.$',
        accessSharingUnlocked: true,
        accessSharingEnabled: true,
      },
    });
    const parsed = parseImportedSettingsJson(tampered);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.patch.accessSharingUnlocked).toBeUndefined();
      expect(parsed.patch.accessSharingEnabled).toBeUndefined();
    }
  });
});
