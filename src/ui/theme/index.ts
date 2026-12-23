import * as Haptics from 'expo-haptics';

export * from './tokens';

/** Safe haptic helpers that never throw on emulators or unsupported devices. */
export const haptic = {
  light(): void {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  },
  medium(): void {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  },
  selection(): void {
    void Haptics.selectionAsync().catch(() => {});
  },
  success(): void {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  },
  warning(): void {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  },
  error(): void {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
  },
};

export function formatUptime(uptimeMs: number): string {
  const totalSec = Math.max(0, Math.floor(uptimeMs / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (days > 0) return `${days}d ${hours}h ${mins}m ${secs}s`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatTimestamp(tsMs: number): string {
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function maskSecret(value: string, visibleTail = 4): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= visibleTail + 2) return '•'.repeat(trimmed.length);
  return `${trimmed.slice(0, 3)}${'•'.repeat(Math.min(10, trimmed.length - visibleTail - 3))}${trimmed.slice(-visibleTail)}`;
}

/**
 * Translate raw Telegram MTProto / RPC error codes into clear, friendly user copy.
 */
export function formatTelegramError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : String(err ?? 'Unknown error');

  const upper = raw.toUpperCase();

  const floodMatch = upper.match(/FLOOD_WAIT[_\s]*(\d+)/);
  if (floodMatch) {
    const secs = Number(floodMatch[1]);
    const mins = Math.ceil(secs / 60);
    return secs >= 60
      ? `Telegram rate limit reached. Please wait about ${mins} minute${mins === 1 ? '' : 's'} (${secs}s) before retrying.`
      : `Telegram rate limit reached. Please wait ${secs} seconds before retrying.`;
  }

  if (upper.includes('PASSWORD_HASH_INVALID')) {
    return 'Incorrect 2FA cloud password. Double-check your password hint and try again.';
  }
  if (upper.includes('SRP_ID_INVALID')) {
    return '2FA session expired. Please submit your password again.';
  }
  if (upper.includes('PHONE_CODE_INVALID')) {
    return 'That verification code is invalid. Please check the digits and try again.';
  }
  if (upper.includes('PHONE_CODE_EXPIRED')) {
    return 'That verification code has expired. Tap "Resend Code" to request a fresh one.';
  }
  if (upper.includes('PHONE_NUMBER_INVALID')) {
    return 'Invalid phone number. Include your country code (for example, +1 555 123 4567).';
  }
  if (upper.includes('PHONE_NUMBER_BANNED')) {
    return 'This phone number has been banned by Telegram.';
  }
  if (upper.includes('PHONE_NUMBER_UNOCCUPIED')) {
    return 'No Telegram account exists for this phone number. Sign up in the official Telegram app first.';
  }
  if (upper.includes('API_ID_INVALID')) {
    return 'Invalid API ID or API Hash. Switch to the Telegram Desktop preset or check your credentials.';
  }
  if (upper.includes('API_ID_PUBLISHED_FLOOD')) {
    return 'This API credential preset is temporarily rate-limited by Telegram. Try switching presets or using a Custom API ID & Hash.';
  }
  if (upper.includes('SESSION_REVOKED') || upper.includes('AUTH_KEY_UNREGISTERED')) {
    return 'This Telegram session has been revoked or expired. Please sign in again.';
  }
  if (upper.includes('SESSION_PASSWORD_NEEDED')) {
    return 'Two-step verification is enabled on this account. Please enter your cloud password.';
  }
  if (upper.includes('NETWORK') || upper.includes('WEBSOCKET') || upper.includes('TIMEOUT')) {
    return 'Could not reach Telegram servers. Check your internet connection and try again.';
  }

  return raw;
}
