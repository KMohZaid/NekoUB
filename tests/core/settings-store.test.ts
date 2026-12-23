import { describe, expect, it } from 'vitest';
import { DEFAULT_NEKO_CONFIG, type TelegramUserProfile } from '../../src/engine/types';
import {
  InMemoryKvBackend,
  NekoSettingsStore,
  deriveStickersetBase,
} from '../../src/storage/settings-store';

describe('NekoSettingsStore', () => {
  it('loads defaults cleanly and isolates secrets into secretKv only', async () => {
    const plain = new InMemoryKvBackend();
    const secret = new InMemoryKvBackend();
    const store = new NekoSettingsStore(plain, secret);

    const initial = await store.load();
    expect(initial.presetId).toBe('telegram-desktop');
    expect(initial.apiId).toBe(DEFAULT_NEKO_CONFIG.apiId);
    expect(initial.cmdPrefix).toBe('.$');
    expect(initial.delegatedPrefix).toBe(',#?');
    expect(initial.enabledPlugins.demo).toBe(false);

    await store.update({
      cmdPrefix: '.!',
      sessionString: 'SUPER_SECRET_SESSION',
      todoistApiToken: 'TODOIST_SECRET_123',
      groqApiKeys: ['gsk_secret_1'],
    });

    // Verify secrets are NOT persisted in plainKv
    const rawPlain = await plain.getItem('nekoub:config:v1');
    expect(rawPlain).not.toBeNull();
    expect(rawPlain).not.toContain('SUPER_SECRET_SESSION');
    expect(rawPlain).not.toContain('TODOIST_SECRET_123');
    expect(rawPlain).not.toContain('gsk_secret_1');

    // Re-loading from a fresh store instance restores both plain and secret values
    const reloaded = new NekoSettingsStore(plain, secret);
    const loaded = await reloaded.load();
    expect(loaded.cmdPrefix).toBe('.!');
    expect(loaded.sessionString).toBe('SUPER_SECRET_SESSION');
    expect(loaded.todoistApiToken).toBe('TODOIST_SECRET_123');
    expect(loaded.groqApiKeys).toEqual(['gsk_secret_1']);
  });

  it('auto-fills stickersetBase from Telegram profile on login without overwriting custom values', async () => {
    const plain = new InMemoryKvBackend();
    const secret = new InMemoryKvBackend();
    const store = new NekoSettingsStore(plain, secret);
    await store.load();

    const withUsername: TelegramUserProfile = {
      id: 42,
      firstName: 'Neko',
      lastName: 'Chan',
      displayName: 'Neko Chan',
      username: 'neko_user',
      phoneNumber: null,
      isBot: false,
      isPremium: true,
      isVerified: false,
      dcId: 5,
      hasPhoto: true,
    };

    const afterLogin = await store.applyAccountDefaults(withUsername);
    expect(afterLogin.stickersetBase).toBe('@neko_user');
    expect(afterLogin.accountProfile?.id).toBe(42);

    // User customizes stickersetBase -> subsequent logins must NOT overwrite it
    await store.update({ stickersetBase: 'MyCustomPack' });
    const afterRelogin = await store.applyAccountDefaults(withUsername);
    expect(afterRelogin.stickersetBase).toBe('MyCustomPack');

    // Profile without username falls back to full name
    expect(
      deriveStickersetBase({ ...withUsername, username: null }),
    ).toBe('Neko Chan');
  });

  it('notifies subscribers on updates and clears secrets on reset', async () => {
    const plain = new InMemoryKvBackend();
    const secret = new InMemoryKvBackend();
    const store = new NekoSettingsStore(plain, secret);
    await store.load();

    const seen: boolean[] = [];
    const unsub = store.subscribe((cfg) => {
      seen.push(Boolean(cfg.enabledPlugins.demo));
    });

    await store.setPluginEnabled('demo', true);
    expect(seen).toEqual([true]);
    unsub();

    await store.update({ sessionString: 'TO_BE_WIPED' });
    const resetCfg = await store.reset();
    expect(resetCfg.sessionString).toBe('');
    expect(resetCfg.enabledPlugins.demo).toBe(false);
  });

  it('migrates legacy v2.0.2 aggressiveKeepAlive=false once while honoring subsequent user opt-out', async () => {
    const plain = new InMemoryKvBackend();
    const secret = new InMemoryKvBackend();
    // Simulate persisted v2.0.2 config where aggressiveKeepAlive defaulted to false
    await plain.setItem(
      'nekoub:config:v1',
      JSON.stringify({ ...DEFAULT_NEKO_CONFIG, aggressiveKeepAlive: false, cmdPrefix: '.!' }),
    );

    const store1 = new NekoSettingsStore(plain, secret);
    const migrated = await store1.load();
    expect(migrated.aggressiveKeepAlive).toBe(true);
    expect(migrated.cmdPrefix).toBe('.!');

    // User explicitly opts out -> subsequent loads must keep it false
    await store1.update({ aggressiveKeepAlive: false });
    const store2 = new NekoSettingsStore(plain, secret);
    const reloaded = await store2.load();
    expect(reloaded.aggressiveKeepAlive).toBe(false);
  });
});
