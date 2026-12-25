// Types & Constants
export * from './types';

// Presets & Error/FloodWait Utilities
export {
  CREDENTIAL_PRESETS,
  getAvailablePresets,
  getDefaultPresetId,
  resolveClientCredentials,
} from './api-presets';
export {
  friendlyTelegramError,
  isSessionPasswordNeededError,
  isSrpIdInvalidError,
  isUnauthorizedSessionError,
  parseFloodWaitSeconds,
} from './error-utils';
export {
  isAbortError,
  sleepWithSignal,
  withFloodWaitRetry,
  type FloodWaitRetryOptions,
} from './flood-wait';

// Auth & MTProto Adapter
export {
  MtcuteAuthClient,
  createAuthClient,
  importSessionString,
  type AuthClientRuntimeDeps,
} from './auth-controller';
export {
  MtcuteClientAdapter,
  formatInputText,
  mapMtcuteUserToProfile,
  type FileWriterAdapter,
  type MtcuteClientAdapterOptions,
} from './client-adapter';

// Core Engine Modules
export {
  authorizeCommand,
  normalizeCommandName,
  type AccessDecision,
  type AuthorizeCommandParams,
} from './access-policy';
export {
  hashPluginPassphrase,
  isPluginUnlocked,
  verifyAccessSharingPassphrase,
  verifyPluginPassphrase,
} from './plugin-lock';
export {
  RESTRICTED_CHAT_ALLOWED_COMMANDS,
  RESTRICTED_CHAT_IDS,
  buildTelegramChatDeepLinks,
  canRunCommandInChat,
  isChatRestricted,
  isCommandAllowedInRestrictedChat,
  isHardcodedRestrictedChat,
  verifyRestrictedChatsPassphrase,
} from './chat-restrictions';
export {
  OptionParseError,
  createParsedOptions,
  extractRawTail,
  parseOptions,
  shlexSplit,
} from './option-parser';
export { TaskRegistry } from './task-registry';
export {
  LogBus,
  formatOnlineAnnouncement,
  formatTelegramLogLine,
} from './log-bus';
export { createPluginContext, type CreatePluginContextParams } from './plugin-context';
export { PluginManager } from './plugin-manager';
export { NekoEngine, type ClientFactoryResult, type NekoEngineOptions } from './runtime';
export { createMobileEngine } from './bootstrap';
export {
  getOrCreateSingletonEngine,
  getExistingSingletonEngine,
  resetSingletonEngine,
} from './singleton';
export {
  UPDATE_CHECK_INTERVAL_OPTIONS,
  UPDATE_MANIFEST_URL,
  UPDATE_METADATA_BRANCH,
  fetchUpdateManifest,
  isUpdateAvailable,
  normalizeUpdateIntervalHours,
  parseUpdateManifest,
  selectApkForAbis,
  shouldCheckForUpdate,
  shouldCleanupDownloadedApk,
  type SelectedUpdateApk,
  type UpdateApkAsset,
  type UpdateManifest,
} from './updater';

// Re-export convenient Settings helper for UI
export { deriveStickersetBase } from '../storage/settings-store';
