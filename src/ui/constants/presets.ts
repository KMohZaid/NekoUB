import type {
  CredentialPresetOption,
  NekoConfig,
  PluginCategory,
  TelegramUserProfile,
} from '../../engine/types';

// ---------------------------------------------------------------------------
// API Credential Presets (ChikaTG Pattern)
// ---------------------------------------------------------------------------

export const CREDENTIAL_PRESETS: readonly CredentialPresetOption[] = [
  {
    id: 'telegram-desktop',
    label: 'Telegram Desktop',
    description: 'Official open-source Desktop credentials (API ID 2040). Best reliability for userbots.',
    recommended: true,
    apiId: 2040,
    apiHash: 'b18441a1ff607e10a989891a5462e627',
    initConnectionOptions: {
      deviceModel: 'Desktop',
      systemVersion: 'Linux',
      appVersion: '5.10.0',
      langPack: 'tdesktop',
      langCode: 'en',
      systemLangCode: 'en',
    },
  },
  {
    id: 'telegram-web',
    label: 'Telegram Web',
    description: 'Official Telegram Web A credentials (API ID 2496). Lightweight web-socket profile.',
    apiId: 2496,
    apiHash: '8da85b0d5bfe62527e5b244c209159c3',
    initConnectionOptions: {
      deviceModel: 'Chrome',
      systemVersion: 'Web',
      appVersion: '10.9.0 A',
      langPack: 'weba',
      langCode: 'en',
      systemLangCode: 'en',
    },
  },
  {
    id: 'custom',
    label: 'Custom API ID & Hash',
    description: 'Bring your own API ID and API Hash from my.telegram.org.',
    note: 'Recommended if you prefer dedicated credentials for your personal account.',
  },
] as const;

export function getPresetOption(id: string): CredentialPresetOption {
  return CREDENTIAL_PRESETS.find((p) => p.id === id) ?? CREDENTIAL_PRESETS[0];
}

// ---------------------------------------------------------------------------
// Plugin UI Categories & Settings Deep-Links
// ---------------------------------------------------------------------------

export type PluginFilterTab =
  | 'All'
  | 'Core'
  | 'Utility'
  | 'Media'
  | 'AI & Web'
  | 'Productivity';

export const PLUGIN_FILTER_TABS: readonly PluginFilterTab[] = [
  'All',
  'Core',
  'Utility',
  'Media',
  'AI & Web',
  'Productivity',
] as const;

export function mapPluginCategoryToFilter(category: PluginCategory): PluginFilterTab {
  switch (category) {
    case 'Core':
      return 'Core';
    case 'Utility':
    case 'Fun / Spam':
    case 'Examples':
      return 'Utility';
    case 'Media':
    case 'Stickers':
      return 'Media';
    case 'AI & Tools':
      return 'AI & Web';
    case 'Productivity':
    case 'Automations':
      return 'Productivity';
    default:
      return 'Utility';
  }
}

export type SettingsSectionId =
  | 'core'
  | 'stickers'
  | 'ai'
  | 'tts'
  | 'translate'
  | 'integrations'
  | 'account';

export function getSettingsSectionForPlugin(pluginId: string): SettingsSectionId | null {
  switch (pluginId) {
    case 'ai':
      return 'ai';
    case 'sticker':
      return 'stickers';
    case 'tts':
    case 'voice_note':
      return 'tts';
    case 'translate':
      return 'translate';
    case 'web':
    case 'todoist':
    case 'sangmata':
    case 'spam':
      return 'integrations';
    case 'exec':
    case 'help':
    case 'reload':
    case 'alive':
    case 'ping':
    case 'sudo_and_share':
      return 'core';
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Kokoro 82M (28 Voices) + Edge TTS Voices
// ---------------------------------------------------------------------------

export interface TtsVoiceOption {
  id: string;
  label: string;
  group: 'US English' | 'UK English' | 'Edge TTS';
  gender?: 'F' | 'M';
}

export const TTS_VOICES: readonly TtsVoiceOption[] = [
  // 20 US English Kokoro voices
  { id: 'adam', label: 'Adam (Default)', group: 'US English', gender: 'M' },
  { id: 'heart', label: 'Heart', group: 'US English', gender: 'F' },
  { id: 'bella', label: 'Bella', group: 'US English', gender: 'F' },
  { id: 'nicole', label: 'Nicole', group: 'US English', gender: 'F' },
  { id: 'aoede', label: 'Aoede', group: 'US English', gender: 'F' },
  { id: 'kore', label: 'Kore', group: 'US English', gender: 'F' },
  { id: 'sarah', label: 'Sarah', group: 'US English', gender: 'F' },
  { id: 'nova', label: 'Nova', group: 'US English', gender: 'F' },
  { id: 'sky', label: 'Sky', group: 'US English', gender: 'F' },
  { id: 'alloy', label: 'Alloy', group: 'US English', gender: 'F' },
  { id: 'jessica', label: 'Jessica', group: 'US English', gender: 'F' },
  { id: 'river', label: 'River', group: 'US English', gender: 'F' },
  { id: 'michael', label: 'Michael', group: 'US English', gender: 'M' },
  { id: 'fenrir', label: 'Fenrir', group: 'US English', gender: 'M' },
  { id: 'puck', label: 'Puck', group: 'US English', gender: 'M' },
  { id: 'echo', label: 'Echo', group: 'US English', gender: 'M' },
  { id: 'eric', label: 'Eric', group: 'US English', gender: 'M' },
  { id: 'liam', label: 'Liam', group: 'US English', gender: 'M' },
  { id: 'onyx', label: 'Onyx', group: 'US English', gender: 'M' },
  { id: 'santa', label: 'Santa', group: 'US English', gender: 'M' },
  // 8 UK English Kokoro voices
  { id: 'emma', label: 'Emma', group: 'UK English', gender: 'F' },
  { id: 'isabella', label: 'Isabella', group: 'UK English', gender: 'F' },
  { id: 'alice', label: 'Alice', group: 'UK English', gender: 'F' },
  { id: 'lily', label: 'Lily', group: 'UK English', gender: 'F' },
  { id: 'george', label: 'George', group: 'UK English', gender: 'M' },
  { id: 'fable', label: 'Fable', group: 'UK English', gender: 'M' },
  { id: 'lewis', label: 'Lewis', group: 'UK English', gender: 'M' },
  { id: 'daniel', label: 'Daniel', group: 'UK English', gender: 'M' },
  // Edge TTS fallback
  { id: 'edge', label: 'Edge TTS', group: 'Edge TTS' },
] as const;

export const WHISPER_MODELS: readonly string[] = [
  'whisper-large-v3',
  'whisper-large-v3-turbo',
  'distil-whisper-large-v3-en',
] as const;

export const PARSE_MODES = ['markdown', 'html', 'default', 'disabled'] as const;
export const LOG_LEVELS = ['DEBUG', 'INFO', 'WARNING', 'ERROR'] as const;

// ---------------------------------------------------------------------------
// Sticker Pack Live Preview & Validation Helpers
// ---------------------------------------------------------------------------

export interface StickerPreviewResult {
  effectiveBase: string;
  regularTitle: string;
  regularShortName: string;
  regularUrl: string;
  themedTitle: string;
  themedShortName: string;
  themedUrl: string;
  warnings: string[];
}

export function deriveDefaultStickerBase(profile: TelegramUserProfile | null): string {
  if (!profile) return 'NekoUser';
  if (profile.username) return `@${profile.username}`;
  const full = [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim();
  return full || 'NekoUser';
}

function slugifyShortName(raw: string): string {
  let slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!slug) slug = 'neko_pack';
  if (!/^[a-z]/.test(slug)) slug = `s${slug}`;
  if (slug.length > 62) {
    slug = slug.slice(0, 62).replace(/_+$/g, '');
  }
  return slug;
}

function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(user_id|first_name|username|base|suffix|index)\}/g, (_, key) => {
    return vars[key] ?? '';
  });
}

export function computeStickerPreview(
  config: Pick<
    NekoConfig,
    | 'stickersetBase'
    | 'stickersetNameFormat'
    | 'stickersetTitleFormat'
    | 'themedStickersetShortname'
    | 'themedStickersetDisplayName'
  >,
  profile: TelegramUserProfile | null,
  sampleTheme = 'anime',
): StickerPreviewResult {
  const warnings: string[] = [];
  const userId = String(profile?.id ?? 123456789);
  const firstName = profile?.firstName || 'Neko';
  const username = profile?.username || 'nekouser';
  const effectiveBase = config.stickersetBase.trim() || deriveDefaultStickerBase(profile);
  const suffix = sampleTheme.trim() || 'anime';

  const vars: Record<string, string> = {
    user_id: userId,
    first_name: firstName,
    username,
    base: effectiveBase,
    suffix,
    index: '1',
  };

  let regNameFmt = config.stickersetNameFormat.trim();
  if (regNameFmt && !regNameFmt.includes('{index}')) {
    warnings.push('Regular short name template should include {index}; falling back to default.');
    regNameFmt = '';
  }

  let regTitleFmt = config.stickersetTitleFormat.trim();
  if (regTitleFmt && !regTitleFmt.includes('{index}')) {
    warnings.push('Regular title template should include {index}; falling back to default.');
    regTitleFmt = '';
  }

  let themedNameFmt = config.themedStickersetShortname.trim();
  if (themedNameFmt && (!themedNameFmt.includes('{suffix}') || !themedNameFmt.includes('{index}'))) {
    warnings.push('Themed short name template needs both {suffix} and {index}; falling back to default.');
    themedNameFmt = '';
  }

  let themedTitleFmt = config.themedStickersetDisplayName.trim();
  if (themedTitleFmt && (!themedTitleFmt.includes('{suffix}') || !themedTitleFmt.includes('{index}'))) {
    warnings.push('Themed title template needs both {suffix} and {index}; falling back to default.');
    themedTitleFmt = '';
  }

  const regularShortRaw = renderTemplate(regNameFmt || '{user_id}_vol{index}', vars);
  const regularShortName = slugifyShortName(regularShortRaw);
  const regularTitle = renderTemplate(regTitleFmt || "{base}'s Pack Vol. {index}", vars);

  const themedShortRaw = renderTemplate(themedNameFmt || '{user_id}_{suffix}_vol{index}', vars);
  const themedShortName = slugifyShortName(themedShortRaw);
  const themedTitle = renderTemplate(
    themedTitleFmt || "{base}'s {suffix} Pack Vol. {index}",
    vars,
  );

  return {
    effectiveBase,
    regularTitle,
    regularShortName,
    regularUrl: `t.me/addstickers/${regularShortName}`,
    themedTitle,
    themedShortName,
    themedUrl: `t.me/addstickers/${themedShortName}`,
    warnings,
  };
}
