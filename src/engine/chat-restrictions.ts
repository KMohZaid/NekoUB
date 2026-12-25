import { verifyPluginPassphrase } from './plugin-lock';
import type { NekoConfig, RestrictedChatInfo } from './types';

/**
 * Hardcoded Telegram chat IDs where NekoUB is completely disabled by default
 * (no commands, reactions, replies, listeners, callbacks, or automations) so it
 * complies with chats that prohibit userbots.
 *
 * Add additional Bot-API marked chat IDs (e.g. `-100...`) to this list as needed.
 */
export const RESTRICTED_CHAT_IDS: readonly number[] = [
  -1003346545393,
  -1001030085238,
] as const;

const RESTRICTED_CHAT_ID_SET = new Set<number>(RESTRICTED_CHAT_IDS);

/**
 * Canonical command triggers allowed inside hardcoded restricted chats while
 * restrictions remain locked. Intentionally empty: NekoUB never handles any
 * command (not even `.todo`, `.kang`, or `.sticker`) in restricted chats.
 */
export const RESTRICTED_CHAT_ALLOWED_COMMANDS: readonly string[] = [] as const;

const RESTRICTED_CHAT_ALLOWED_SET = new Set<string>(RESTRICTED_CHAT_ALLOWED_COMMANDS);

/** Returns `true` if `chatId` is in the hardcoded restricted chat list (regardless of unlock state). */
export function isHardcodedRestrictedChat(chatId: number | null | undefined): boolean {
  if (typeof chatId !== 'number' || !Number.isFinite(chatId)) return false;
  return RESTRICTED_CHAT_ID_SET.has(chatId);
}

/**
 * Returns `true` when chat restrictions are actively enforced for `chatId`
 * (i.e. chat is in the hardcoded list AND the user has not unlocked restrictions).
 */
export function isChatRestricted(
  chatId: number | null | undefined,
  config?: Pick<NekoConfig, 'restrictedChatsUnlocked'> | null,
): boolean {
  if (!isHardcodedRestrictedChat(chatId)) return false;
  return !config?.restrictedChatsUnlocked;
}

/**
 * Returns `true` if the canonical command trigger is permitted inside an actively
 * restricted chat.
 */
export function isCommandAllowedInRestrictedChat(canonicalTrigger: string): boolean {
  return RESTRICTED_CHAT_ALLOWED_SET.has(canonicalTrigger.trim().toLowerCase());
}

/**
 * Returns `true` if `canonicalTrigger` is allowed to execute in `chatId` under `config`.
 */
export function canRunCommandInChat(
  chatId: number | null | undefined,
  canonicalTrigger: string,
  config?: Pick<NekoConfig, 'restrictedChatsUnlocked'> | null,
): boolean {
  if (!isChatRestricted(chatId, config)) return true;
  return isCommandAllowedInRestrictedChat(canonicalTrigger);
}

/** Verify the restricted-chat unlock passphrase against the build-time SHA-256 digest. */
export function verifyRestrictedChatsPassphrase(
  candidate: string,
  expectedHash: string | null | undefined,
): boolean {
  return verifyPluginPassphrase(candidate, expectedHash);
}

/**
 * Build primary (`tg://`) and fallback (`https://t.me/...`) deep links to open a
 * restricted chat directly in Telegram.
 */
export function buildTelegramChatDeepLinks(
  chat: Pick<RestrictedChatInfo, 'chatId' | 'username'>,
): { primary: string; fallback: string } {
  const cleanUsername = (chat.username ?? '').trim().replace(/^@/, '');
  if (cleanUsername) {
    return {
      primary: `tg://resolve?domain=${encodeURIComponent(cleanUsername)}`,
      fallback: `https://t.me/${encodeURIComponent(cleanUsername)}`,
    };
  }

  const idStr = String(chat.chatId);
  if (idStr.startsWith('-100') && idStr.length > 4) {
    const bareChannelId = idStr.slice(4);
    return {
      primary: `tg://openmessage?chat_id=${bareChannelId}`,
      fallback: `https://t.me/c/${bareChannelId}/1`,
    };
  }

  const absId = String(Math.abs(chat.chatId));
  return {
    primary: `tg://openmessage?chat_id=${absId}`,
    fallback: `https://t.me/c/${absId}/1`,
  };
}
