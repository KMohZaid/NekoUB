import { describe, expect, it } from 'vitest';
import { DEFAULT_NEKO_CONFIG, type NekoConfig } from '../../src/engine/types';
import {
  computeDirtySettingsKeys,
  exportSettingsToJson,
  parseImportedSettingsJson,
  SETTINGS_BACKUP_FORMAT,
  validateSettingsDraft,
} from '../../src/ui/constants/presets';

function makeConfig(overrides: Partial<NekoConfig> = {}): NekoConfig {
  return {
    ...DEFAULT_NEKO_CONFIG,
    enabledPlugins: { ...DEFAULT_NEKO_CONFIG.enabledPlugins },
    aiProviders: [],
    groqApiKeys: [],
    ...overrides,
  };
}

describe('Settings validation & dirty tracking', () => {
  it('accepts default config without errors', () => {
    const cfg = makeConfig();
    const res = validateSettingsDraft(cfg, {
      maxSpamText: String(cfg.maxSpamCount),
      spamDelayText: String(cfg.spamDelay),
      debugChatText: '',
    });
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it('rejects sticker templates missing required placeholders or containing invalid chars', () => {
    const cfg = makeConfig({
      stickersetNameFormat: 'my_pack_no_index',
      stickersetTitleFormat: 'My Pack',
      themedStickersetShortname: '{user_id}_only_vol{index}',
      themedStickersetDisplayName: '{base} {suffix} Pack',
    });

    const res = validateSettingsDraft(cfg, {
      maxSpamText: '100',
      spamDelayText: '0.5',
      debugChatText: '',
    });

    expect(res.valid).toBe(false);
    expect(res.fieldErrors.stickersetNameFormat).toContain('{index}');
    expect(res.fieldErrors.stickersetTitleFormat).toContain('{index}');
    expect(res.fieldErrors.themedStickersetShortname).toContain('{suffix}');
    expect(res.fieldErrors.themedStickersetDisplayName).toContain('{index}');
  });

  it('rejects unknown placeholders, invalid characters, overlapping prefixes, and bad URLs/numbers', () => {
    const cfg = makeConfig({
      cmdPrefix: '.$',
      delegatedPrefix: '.,?',
      stickersetNameFormat: '{user_id}/{unknown}_{index}',
      kokoroBaseUrl: 'ftp://invalid.host',
      botToken: 'not-a-token',
    });

    const res = validateSettingsDraft(cfg, {
      maxSpamText: '0',
      spamDelayText: '99',
      debugChatText: 'abc',
    });

    expect(res.valid).toBe(false);
    expect(res.fieldErrors.delegatedPrefix).toContain('overlap');
    expect(res.fieldErrors.stickersetNameFormat).toContain('{unknown}');
    expect(res.fieldErrors.kokoroBaseUrl).toContain('http://');
    expect(res.fieldErrors.botToken).toBeTruthy();
    expect(res.fieldErrors.maxSpamCount).toBeTruthy();
    expect(res.fieldErrors.spamDelay).toBeTruthy();
    expect(res.fieldErrors.debugChatId).toBeTruthy();
  });

  it('accepts valid custom sticker templates with all required placeholders', () => {
    const cfg = makeConfig({
      stickersetNameFormat: '{username}_pack_{index}',
      stickersetTitleFormat: "{base}'s Stickers #{index}",
      themedStickersetShortname: '{user_id}_{suffix}_v{index}',
      themedStickersetDisplayName: '{base} [{suffix}] Vol {index}',
    });

    const res = validateSettingsDraft(cfg, {
      maxSpamText: '50',
      spamDelayText: '1.2',
      debugChatText: '-1001234567890',
    });

    expect(res.valid).toBe(true);
    expect(res.parsed).toEqual({
      maxSpamCount: 50,
      spamDelay: 1.2,
      debugChatId: -1001234567890,
    });
  });

  it('tracks modified fields accurately and clears when reverted', () => {
    const saved = makeConfig();
    const draft = makeConfig({
      cmdPrefix: '.!',
      stickersetNameFormat: '{user_id}_v{index}',
      aggressiveKeepAlive: !saved.aggressiveKeepAlive,
    });

    const dirty = computeDirtySettingsKeys(draft, saved, {
      maxSpamText: '200',
      spamDelayText: String(saved.spamDelay),
      debugChatText: '',
    });

    expect([...dirty].sort()).toEqual([
      'aggressiveKeepAlive',
      'cmdPrefix',
      'maxSpamCount',
      'stickersetNameFormat',
    ]);

    const clean = computeDirtySettingsKeys(saved, saved, {
      maxSpamText: String(saved.maxSpamCount),
      spamDelayText: String(saved.spamDelay),
      debugChatText: '',
    });
    expect(clean.size).toBe(0);
  });

  it('exports settings JSON without sessionString/auth fields and re-imports cleanly', () => {
    const cfg = makeConfig({
      sessionString: 'SUPER_SECRET_SESSION_STRING',
      apiId: 99999,
      apiHash: 'SUPER_SECRET_API_HASH',
      cmdPrefix: '.!',
      stickersetBase: '@zaidu',
      botToken: '123456:BOT_TOKEN',
      enabledPlugins: { demo: false, spam: false },
      groqApiKeys: ['gsk_1', 'gsk_2'],
      aiProviders: [
        {
          id: 'p1',
          name: 'OpenRouter',
          url: 'https://openrouter.ai/api/v1',
          apiKey: 'sk-test',
          model: 'google/gemini-2.5-flash',
        },
      ],
    });

    const json = exportSettingsToJson(cfg);
    expect(json).not.toContain('SUPER_SECRET_SESSION_STRING');
    expect(json).not.toContain('SUPER_SECRET_API_HASH');
    expect(json).not.toContain('"sessionString"');
    expect(json).not.toContain('"accountProfile"');
    expect(json).not.toContain('"apiHash"');

    const raw = JSON.parse(json);
    expect(raw.format).toBe(SETTINGS_BACKUP_FORMAT);
    expect(raw.settings.cmdPrefix).toBe('.!');
    expect(raw.settings.stickersetBase).toBe('@zaidu');

    // Even if someone injects sessionString into the JSON, import must ignore it
    raw.settings.sessionString = 'INJECTED_SESSION';
    raw.settings.apiHash = 'INJECTED_HASH';
    const imported = parseImportedSettingsJson(JSON.stringify(raw));
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.patch.cmdPrefix).toBe('.!');
      expect(imported.patch.stickersetBase).toBe('@zaidu');
      expect(imported.patch.botToken).toBe('123456:BOT_TOKEN');
      expect(imported.patch.enabledPlugins).toEqual({ demo: false, spam: false });
      expect(imported.patch.groqApiKeys).toEqual(['gsk_1', 'gsk_2']);
      expect(imported.patch.aiProviders).toHaveLength(1);
      expect('sessionString' in imported.patch).toBe(false);
      expect('apiHash' in imported.patch).toBe(false);
      expect('accountProfile' in imported.patch).toBe(false);
    }

    expect(parseImportedSettingsJson('{bad json').ok).toBe(false);
    expect(parseImportedSettingsJson('{}').ok).toBe(false);
  });
});
