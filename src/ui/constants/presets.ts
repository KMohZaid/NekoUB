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
  | 'permissions'
  | 'restrictions'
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
    case 'eval':
      return 'permissions';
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

// ---------------------------------------------------------------------------
// Settings Draft Validation & Dirty-Field Tracking
// ---------------------------------------------------------------------------

export type SettingsFieldKey =
  | 'cmdPrefix'
  | 'delegatedPrefix'
  | 'parseMode'
  | 'clientName'
  | 'autoStartOnBoot'
  | 'aggressiveKeepAlive'
  | 'allowShellExec'
  | 'botToken'
  | 'stickersetBase'
  | 'stickersetNameFormat'
  | 'stickersetTitleFormat'
  | 'themedStickersetShortname'
  | 'themedStickersetDisplayName'
  | 'kangAlwaysShow'
  | 'kangIgnoreDuplicates'
  | 'aiSystemPrompt'
  | 'ttsDefaultVoice'
  | 'ttsEdgeVoice'
  | 'kokoroBaseUrl'
  | 'translateTarget'
  | 'translateApiUrl'
  | 'groqApiUrl'
  | 'transcribeModel'
  | 'browserApiUrl'
  | 'browserApiKeyHeader'
  | 'browserApiKey'
  | 'todoistApiToken'
  | 'sangmataBot'
  | 'maxSpamCount'
  | 'spamDelay'
  | 'debugChatId'
  | 'debugLogLevel'
  | 'updateCheckIntervalHours';

export interface NumericSettingsDraft {
  maxSpamText: string;
  spamDelayText: string;
  debugChatText: string;
}

export interface SettingsValidationError {
  field: SettingsFieldKey;
  section: SettingsSectionId;
  message: string;
}

export interface SettingsValidationResult {
  valid: boolean;
  errors: SettingsValidationError[];
  fieldErrors: Partial<Record<SettingsFieldKey, string>>;
  parsed: {
    maxSpamCount: number;
    spamDelay: number;
    debugChatId: number;
  };
}

const REGULAR_PLACEHOLDERS = new Set(['user_id', 'first_name', 'username', 'base', 'index']);
const THEMED_PLACEHOLDERS = new Set(['user_id', 'first_name', 'username', 'base', 'suffix', 'index']);

function findUnknownPlaceholders(template: string, allowed: Set<string>): string[] {
  const unknown: string[] = [];
  const regex = /\{([^{}]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(template)) !== null) {
    if (!allowed.has(match[1])) {
      unknown.push(`{${match[1]}}`);
    }
  }
  return unknown;
}

function hasUnbalancedBraces(template: string): boolean {
  const stripped = template.replace(/\{[a-z_]+\}/g, '');
  return stripped.includes('{') || stripped.includes('}');
}

function validateShortNameTemplate(
  template: string,
  requiredPlaceholders: readonly string[],
  allowedPlaceholders: Set<string>,
  label: string,
): string | null {
  const trimmed = template.trim();
  if (!trimmed) return null; // Blank uses the safe built-in default

  if (hasUnbalancedBraces(trimmed)) {
    return `${label} has unclosed or malformed { } braces.`;
  }

  const missing = requiredPlaceholders.filter((ph) => !trimmed.includes(ph));
  if (missing.length > 0) {
    const joined = missing.join(' and ');
    return `${label} is missing required placeholder${missing.length > 1 ? 's' : ''}: ${joined}.`;
  }

  const unknown = findUnknownPlaceholders(trimmed, allowedPlaceholders);
  if (unknown.length > 0) {
    return `${label} contains unknown placeholder(s): ${unknown.join(', ')}.`;
  }

  const withoutPlaceholders = trimmed.replace(/\{[a-z_]+\}/g, 'x');
  if (!/^[A-Za-z0-9_]+$/.test(withoutPlaceholders)) {
    return `${label} may only contain letters, digits, underscores, and valid {placeholders}.`;
  }

  return null;
}

function validateTitleTemplate(
  template: string,
  requiredPlaceholders: readonly string[],
  allowedPlaceholders: Set<string>,
  label: string,
): string | null {
  const trimmed = template.trim();
  if (!trimmed) return null; // Blank uses the safe built-in default

  if (hasUnbalancedBraces(trimmed)) {
    return `${label} has unclosed or malformed { } braces.`;
  }

  const missing = requiredPlaceholders.filter((ph) => !trimmed.includes(ph));
  if (missing.length > 0) {
    const joined = missing.join(' and ');
    return `${label} is missing required placeholder${missing.length > 1 ? 's' : ''}: ${joined}.`;
  }

  const unknown = findUnknownPlaceholders(trimmed, allowedPlaceholders);
  if (unknown.length > 0) {
    return `${label} contains unknown placeholder(s): ${unknown.join(', ')}.`;
  }

  return null;
}

function validateHttpUrl(value: string, label: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null; // Blank falls back to default
  if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) {
    return `${label} must be a valid http:// or https:// URL.`;
  }
  return null;
}

/**
 * Strictly validates all editable settings BEFORE saving.
 * Blocks persistence whenever any field has a validation error.
 */
export function validateSettingsDraft(
  draft: NekoConfig,
  numeric: NumericSettingsDraft,
): SettingsValidationResult {
  const errors: SettingsValidationError[] = [];
  const fieldErrors: Partial<Record<SettingsFieldKey, string>> = {};

  const addError = (field: SettingsFieldKey, section: SettingsSectionId, message: string) => {
    if (!fieldErrors[field]) {
      fieldErrors[field] = message;
    }
    errors.push({ field, section, message });
  };

  // 1. Bot Core
  const ownerPrefix = draft.cmdPrefix.trim();
  const delegatedPrefix = draft.delegatedPrefix.trim();
  if (!ownerPrefix) {
    addError('cmdPrefix', 'core', 'Owner Prefixes cannot be empty (e.g. .$ ).');
  } else if (/\s/.test(ownerPrefix)) {
    addError('cmdPrefix', 'core', 'Owner Prefixes cannot contain spaces.');
  }

  if (!delegatedPrefix) {
    addError('delegatedPrefix', 'core', 'Delegated Prefixes cannot be empty (e.g. ,#? ).');
  } else if (/\s/.test(delegatedPrefix)) {
    addError('delegatedPrefix', 'core', 'Delegated Prefixes cannot contain spaces.');
  }

  if (ownerPrefix && delegatedPrefix) {
    const ownerChars = new Set([...ownerPrefix]);
    const overlap = [...delegatedPrefix].filter((ch) => ownerChars.has(ch));
    if (overlap.length > 0) {
      addError(
        'delegatedPrefix',
        'core',
        `Delegated Prefixes cannot overlap with Owner Prefixes (${[...new Set(overlap)].join(' ')}).`,
      );
    }
  }

  if (!draft.clientName.trim()) {
    addError('clientName', 'core', 'Client Display Name cannot be empty.');
  }

  const botToken = draft.botToken.trim();
  if (botToken && !/^\d+:[A-Za-z0-9_-]{20,}$/.test(botToken)) {
    addError('botToken', 'core', 'Assistant Bot Token format looks invalid (expected 123456:ABC-DEF...).');
  }

  // 2. Stickers (.kang)
  const regShortErr = validateShortNameTemplate(
    draft.stickersetNameFormat,
    ['{index}'],
    REGULAR_PLACEHOLDERS,
    'Regular pack short name',
  );
  if (regShortErr) addError('stickersetNameFormat', 'stickers', regShortErr);

  const regTitleErr = validateTitleTemplate(
    draft.stickersetTitleFormat,
    ['{index}'],
    REGULAR_PLACEHOLDERS,
    'Regular pack title',
  );
  if (regTitleErr) addError('stickersetTitleFormat', 'stickers', regTitleErr);

  const themedShortErr = validateShortNameTemplate(
    draft.themedStickersetShortname,
    ['{suffix}', '{index}'],
    THEMED_PLACEHOLDERS,
    'Themed pack short name',
  );
  if (themedShortErr) addError('themedStickersetShortname', 'stickers', themedShortErr);

  const themedTitleErr = validateTitleTemplate(
    draft.themedStickersetDisplayName,
    ['{suffix}', '{index}'],
    THEMED_PLACEHOLDERS,
    'Themed pack title',
  );
  if (themedTitleErr) addError('themedStickersetDisplayName', 'stickers', themedTitleErr);

  // 3. TTS & Translate & Search URLs
  const kokoroErr = validateHttpUrl(draft.kokoroBaseUrl, 'Kokoro Space URL');
  if (kokoroErr) addError('kokoroBaseUrl', 'tts', kokoroErr);

  const targetLang = draft.translateTarget.trim();
  if (!targetLang || /\s/.test(targetLang)) {
    addError('translateTarget', 'translate', 'Default Target Language must be a valid language code (e.g. en).');
  }

  const translateUrlErr = validateHttpUrl(draft.translateApiUrl, 'Translate API URL');
  if (translateUrlErr) addError('translateApiUrl', 'translate', translateUrlErr);

  const groqUrlErr = validateHttpUrl(draft.groqApiUrl, 'Groq Whisper API URL');
  if (groqUrlErr) addError('groqApiUrl', 'translate', groqUrlErr);

  const browserUrlErr = validateHttpUrl(draft.browserApiUrl, 'Search API URL');
  if (browserUrlErr) addError('browserApiUrl', 'integrations', browserUrlErr);

  const sangmata = draft.sangmataBot.trim().replace(/^@/, '');
  if (!sangmata || /\s/.test(sangmata)) {
    addError('sangmataBot', 'integrations', 'SangMata Bot Username cannot be empty or contain spaces.');
  }

  // 4. Numeric fields (Spam & Debug Chat ID)
  const rawMaxSpam = numeric.maxSpamText.trim();
  const parsedMaxSpam = Number(rawMaxSpam);
  if (!/^\d+$/.test(rawMaxSpam) || !Number.isInteger(parsedMaxSpam) || parsedMaxSpam < 1 || parsedMaxSpam > 10_000) {
    addError('maxSpamCount', 'integrations', 'Max Spam Count must be a whole number between 1 and 10000.');
  }

  const rawSpamDelay = numeric.spamDelayText.trim();
  const parsedSpamDelay = Number(rawSpamDelay);
  if (!rawSpamDelay || !Number.isFinite(parsedSpamDelay) || parsedSpamDelay < 0 || parsedSpamDelay > 60) {
    addError('spamDelay', 'integrations', 'Spam Delay must be a number between 0 and 60 seconds.');
  }

  const rawDebugChat = numeric.debugChatText.trim();
  let parsedDebugChat = 0;
  if (rawDebugChat) {
    if (!/^-?\d+$/.test(rawDebugChat)) {
      addError('debugChatId', 'integrations', 'Debug Chat ID must be an integer (e.g. 0 or -1001234567890).');
    } else {
      parsedDebugChat = Number.parseInt(rawDebugChat, 10);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    fieldErrors,
    parsed: {
      maxSpamCount: Number.isInteger(parsedMaxSpam) && parsedMaxSpam >= 1 ? parsedMaxSpam : draft.maxSpamCount,
      spamDelay: Number.isFinite(parsedSpamDelay) && parsedSpamDelay >= 0 ? parsedSpamDelay : draft.spamDelay,
      debugChatId: parsedDebugChat,
    },
  };
}

/** Compute the exact set of modified Settings fields relative to saved `config`. */
export function computeDirtySettingsKeys(
  draft: NekoConfig,
  saved: NekoConfig,
  numeric: NumericSettingsDraft,
): Set<SettingsFieldKey> {
  const dirty = new Set<SettingsFieldKey>();

  const stringKeys: readonly (Exclude<
    SettingsFieldKey,
    | 'autoStartOnBoot'
    | 'aggressiveKeepAlive'
    | 'allowShellExec'
    | 'kangAlwaysShow'
    | 'kangIgnoreDuplicates'
    | 'maxSpamCount'
    | 'spamDelay'
    | 'debugChatId'
    | 'updateCheckIntervalHours'
  >)[] = [
    'cmdPrefix',
    'delegatedPrefix',
    'parseMode',
    'clientName',
    'botToken',
    'stickersetBase',
    'stickersetNameFormat',
    'stickersetTitleFormat',
    'themedStickersetShortname',
    'themedStickersetDisplayName',
    'aiSystemPrompt',
    'ttsDefaultVoice',
    'ttsEdgeVoice',
    'kokoroBaseUrl',
    'translateTarget',
    'translateApiUrl',
    'groqApiUrl',
    'transcribeModel',
    'browserApiUrl',
    'browserApiKeyHeader',
    'browserApiKey',
    'todoistApiToken',
    'sangmataBot',
    'debugLogLevel',
  ];

  for (const key of stringKeys) {
    if (draft[key] !== saved[key]) {
      dirty.add(key);
    }
  }

  if (draft.autoStartOnBoot !== saved.autoStartOnBoot) dirty.add('autoStartOnBoot');
  if (draft.aggressiveKeepAlive !== saved.aggressiveKeepAlive) dirty.add('aggressiveKeepAlive');
  if (draft.allowShellExec !== saved.allowShellExec) dirty.add('allowShellExec');
  if (draft.kangAlwaysShow !== saved.kangAlwaysShow) dirty.add('kangAlwaysShow');
  if (draft.kangIgnoreDuplicates !== saved.kangIgnoreDuplicates) {
    dirty.add('kangIgnoreDuplicates');
  }
  if (draft.updateCheckIntervalHours !== saved.updateCheckIntervalHours) {
    dirty.add('updateCheckIntervalHours');
  }

  if (numeric.maxSpamText.trim() !== String(saved.maxSpamCount)) dirty.add('maxSpamCount');
  if (numeric.spamDelayText.trim() !== String(saved.spamDelay)) dirty.add('spamDelay');
  const savedDebugStr = saved.debugChatId ? String(saved.debugChatId) : '';
  if (numeric.debugChatText.trim() !== savedDebugStr) dirty.add('debugChatId');

  return dirty;
}

// ---------------------------------------------------------------------------
// Settings JSON Export & Import (Strictly excludes sessionString & auth state)
// ---------------------------------------------------------------------------

export const SETTINGS_BACKUP_FORMAT = 'nekoub-settings-v1' as const;

const EXPORTABLE_STRING_KEYS = [
  'botToken',
  'cmdPrefix',
  'delegatedPrefix',
  'clientName',
  'aiSystemPrompt',
  'browserApiUrl',
  'browserApiKey',
  'browserApiKeyHeader',
  'stickersetBase',
  'stickersetNameFormat',
  'stickersetTitleFormat',
  'themedStickersetShortname',
  'themedStickersetDisplayName',
  'ttsDefaultVoice',
  'ttsEdgeVoice',
  'kokoroBaseUrl',
  'translateApiUrl',
  'translateTarget',
  'groqApiUrl',
  'transcribeModel',
  'sangmataBot',
  'todoistApiToken',
] as const;

const EXPORTABLE_BOOLEAN_KEYS = [
  'autoStartOnBoot',
  'aggressiveKeepAlive',
  'allowShellExec',
  'accessSharingEnabled',
  'kangAlwaysShow',
  'kangIgnoreDuplicates',
] as const;

const VALID_PARSE_MODES = new Set<string>(PARSE_MODES);
const VALID_LOG_LEVELS = new Set<string>(LOG_LEVELS);

/**
 * Serialize user settings to formatted JSON for clipboard backup/migration.
 * Strictly omits `sessionString`, `accountProfile`, `apiId`, `apiHash`, `presetId`, and `customApi`.
 */
export function exportSettingsToJson(config: NekoConfig): string {
  const settings: Record<string, unknown> = {};

  for (const key of EXPORTABLE_STRING_KEYS) {
    settings[key] = config[key];
  }
  for (const key of EXPORTABLE_BOOLEAN_KEYS) {
    settings[key] = config[key];
  }

  settings.parseMode = config.parseMode;
  settings.enabledPlugins = { ...config.enabledPlugins };
  settings.aiProviders = config.aiProviders.map((p) => ({
    id: p.id,
    name: p.name,
    url: p.url,
    apiKey: p.apiKey,
    model: p.model,
  }));
  settings.groqApiKeys = [...config.groqApiKeys];
  settings.maxSpamCount = config.maxSpamCount;
  settings.spamDelay = config.spamDelay;
  settings.debugChatId = config.debugChatId;
  settings.debugLogLevel = config.debugLogLevel;
  settings.updateCheckIntervalHours = config.updateCheckIntervalHours;

  return JSON.stringify(
    {
      format: SETTINGS_BACKUP_FORMAT,
      exportedAt: new Date().toISOString(),
      settings,
    },
    null,
    2,
  );
}

export type SettingsImportResult =
  | { ok: true; patch: Partial<NekoConfig>; fieldCount: number }
  | { ok: false; error: string };

/**
 * Parse and validate an exported NekoUB settings JSON payload.
 * Never imports `sessionString`, `accountProfile`, or API credentials.
 */
export function parseImportedSettingsJson(rawJson: string): SettingsImportResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: 'Paste a NekoUB settings JSON backup first.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax. Make sure you copied the full JSON.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Expected a JSON object.' };
  }

  const root = parsed as Record<string, unknown>;
  const source =
    root.settings && typeof root.settings === 'object' && !Array.isArray(root.settings)
      ? (root.settings as Record<string, unknown>)
      : root;

  const patch: Partial<NekoConfig> = {};
  let fieldCount = 0;

  for (const key of EXPORTABLE_STRING_KEYS) {
    if (typeof source[key] === 'string') {
      (patch as Record<string, unknown>)[key] = source[key];
      fieldCount += 1;
    }
  }

  for (const key of EXPORTABLE_BOOLEAN_KEYS) {
    if (typeof source[key] === 'boolean') {
      (patch as Record<string, unknown>)[key] = source[key];
      fieldCount += 1;
    }
  }

  if (typeof source.parseMode === 'string' && VALID_PARSE_MODES.has(source.parseMode)) {
    patch.parseMode = source.parseMode as NekoConfig['parseMode'];
    fieldCount += 1;
  }

  if (typeof source.debugLogLevel === 'string' && VALID_LOG_LEVELS.has(source.debugLogLevel)) {
    patch.debugLogLevel = source.debugLogLevel as NekoConfig['debugLogLevel'];
    fieldCount += 1;
  }

  if (
    typeof source.maxSpamCount === 'number' &&
    Number.isInteger(source.maxSpamCount) &&
    source.maxSpamCount >= 1 &&
    source.maxSpamCount <= 10_000
  ) {
    patch.maxSpamCount = source.maxSpamCount;
    fieldCount += 1;
  }

  if (
    typeof source.spamDelay === 'number' &&
    Number.isFinite(source.spamDelay) &&
    source.spamDelay >= 0 &&
    source.spamDelay <= 60
  ) {
    patch.spamDelay = source.spamDelay;
    fieldCount += 1;
  }

  if (typeof source.debugChatId === 'number' && Number.isInteger(source.debugChatId)) {
    patch.debugChatId = source.debugChatId;
    fieldCount += 1;
  }

  if (
    source.updateCheckIntervalHours === 1 ||
    source.updateCheckIntervalHours === 6 ||
    source.updateCheckIntervalHours === 12 ||
    source.updateCheckIntervalHours === 24
  ) {
    patch.updateCheckIntervalHours = source.updateCheckIntervalHours;
    fieldCount += 1;
  }

  if (
    source.enabledPlugins &&
    typeof source.enabledPlugins === 'object' &&
    !Array.isArray(source.enabledPlugins)
  ) {
    const cleanPlugins: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(source.enabledPlugins as Record<string, unknown>)) {
      if (typeof v === 'boolean') {
        cleanPlugins[k] = v;
      }
    }
    patch.enabledPlugins = cleanPlugins;
    fieldCount += 1;
  }

  if (Array.isArray(source.groqApiKeys)) {
    patch.groqApiKeys = source.groqApiKeys.filter(
      (k): k is string => typeof k === 'string' && k.trim().length > 0,
    );
    fieldCount += 1;
  }

  if (Array.isArray(source.aiProviders)) {
    const validProviders = source.aiProviders
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .map((p, idx) => ({
        id:
          typeof p.id === 'string' && p.id.trim()
            ? p.id.trim()
            : `ai_imp_${Date.now()}_${idx}`,
        name: typeof p.name === 'string' ? p.name.trim() : 'Provider',
        url: typeof p.url === 'string' ? p.url.trim().replace(/\/+$/, '') : '',
        apiKey: typeof p.apiKey === 'string' ? p.apiKey.trim() : '',
        model: typeof p.model === 'string' ? p.model.trim() : '',
      }))
      .filter((p) => p.url && p.model);
    patch.aiProviders = validProviders;
    fieldCount += 1;
  }

  if (fieldCount === 0) {
    return {
      ok: false,
      error: 'No recognizable NekoUB settings fields were found in that JSON.',
    };
  }

  return { ok: true, patch, fieldCount };
}
