import type { LogEntry, LogLevel, NekoClient } from './types';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
};

const MAX_RING_BUFFER = 1000;
const MAX_TG_BUFFER = 2000;
const MAX_LINE_LEN = 3000;
const MAX_TG_MESSAGE = 3500;
const FLUSH_INTERVAL_MS = 2000;
const SKIP_TG_PREFIXES = ['mtproto', 'mtcute', 'fetch', 'telegram_logging'];

function formatClock(timestampMs: number): string {
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatDateTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  const yyyy = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd} ${formatClock(timestampMs)}`;
}

export function formatTelegramLogLine(entry: LogEntry): string {
  const cleanLogger = entry.logger.startsWith('plugins.')
    ? entry.logger.slice('plugins.'.length)
    : entry.logger;
  const levelPadded = entry.level.padEnd(8, ' ');
  const line = `[${formatClock(entry.timestamp)}] ${levelPadded} ${cleanLogger}: ${entry.message}`;
  return line.length > MAX_LINE_LEN ? `${line.slice(0, MAX_LINE_LEN - 1)}…` : line;
}

export function formatOnlineAnnouncement(
  reason: 'started' | 'restarted' | 'device rebooted' = 'started',
): string {
  return `🟢 NekoUB online (${reason}) — ${formatDateTime(Date.now())}`;
}

/**
 * Central structured log bus with:
 *  - In-memory 500-entry ring buffer for the mobile Live Logs screen
 *  - 250ms throttled subscriber notifications (zero UI jank under heavy traffic)
 *  - Optional TelegramLogForwarder to `debugChatId` with feedback-loop protection
 */
export class LogBus {
  private nextId = 1;
  private readonly entries: LogEntry[] = [];
  private readonly subscribers = new Set<(entries: LogEntry[]) => void>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private onPersistEmit: ((entry: LogEntry) => void) | null = null;
  private onPersistClear: (() => void) | null = null;

  // Telegram log forwarding state
  private tgChatId = 0;
  private tgMinLevel: LogLevel = 'INFO';
  private readonly tgQueue: string[] = [];
  private tgSending = false;
  private tgAnnounced = false;
  private tgPollTimer: ReturnType<typeof setInterval> | null = null;
  private tgClientProvider: (() => NekoClient | null) | null = null;
  private startupReason: 'started' | 'restarted' | 'device rebooted' = 'started';

  setPersistence(hooks: {
    onEmit?: (entry: LogEntry) => void;
    onClear?: () => void;
  }): void {
    this.onPersistEmit = hooks.onEmit ?? null;
    this.onPersistClear = hooks.onClear ?? null;
  }

  /**
   * Prepend persisted historical entries loaded from SQLite before any live
   * entries emitted during early boot, without triggering re-persistence.
   */
  hydrate(persisted: readonly LogEntry[]): void {
    if (persisted.length === 0) return;
    let maxId = this.nextId - 1;
    for (const item of persisted) {
      if (item.id > maxId) maxId = item.id;
    }

    // Re-index any live entries emitted before hydration so IDs stay strictly increasing
    const liveEntries = this.entries.map((entry, idx) => ({
      ...entry,
      id: maxId + 1 + idx,
    }));
    this.nextId = maxId + 1 + liveEntries.length;

    const merged = [...persisted, ...liveEntries];
    this.entries.length = 0;
    if (merged.length > MAX_RING_BUFFER) {
      this.entries.push(...merged.slice(merged.length - MAX_RING_BUFFER));
    } else {
      this.entries.push(...merged);
    }
    this.flushNotifyNow();
  }

  emit(level: LogLevel, logger: string, message: string, meta?: Record<string, unknown>): void {
    const entry: LogEntry = {
      id: this.nextId++,
      timestamp: Date.now(),
      level,
      logger,
      message,
      meta,
    };

    this.entries.push(entry);
    if (this.entries.length > MAX_RING_BUFFER) {
      this.entries.splice(0, this.entries.length - MAX_RING_BUFFER);
    }

    try {
      this.onPersistEmit?.(entry);
    } catch {
      // Never allow storage persistence errors to disrupt logging
    }

    this.scheduleNotify();
    this.enqueueForTelegram(entry);
  }

  getRecent(limit = MAX_RING_BUFFER): LogEntry[] {
    if (limit >= this.entries.length) return [...this.entries];
    return this.entries.slice(this.entries.length - limit);
  }

  clear(): void {
    this.entries.length = 0;
    try {
      this.onPersistClear?.();
    } catch {
      // Ignore persistence clear errors
    }
    this.flushNotifyNow();
  }

  subscribe(listener: (entries: LogEntry[]) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  configureTelegramForwarding(params: {
    chatId: number;
    level: LogLevel;
    getClient: () => NekoClient | null;
    reason?: 'started' | 'restarted' | 'device rebooted';
  }): void {
    const chatChanged = this.tgChatId !== params.chatId;
    this.tgChatId = params.chatId;
    this.tgMinLevel = params.level;
    this.tgClientProvider = params.getClient;
    if (params.reason) this.startupReason = params.reason;
    if (chatChanged) {
      this.tgAnnounced = false;
    }

    if (this.tgPollTimer) {
      clearInterval(this.tgPollTimer);
      this.tgPollTimer = null;
    }

    if (this.tgChatId) {
      this.tgPollTimer = setInterval(() => {
        void this.flushTelegramQueue();
      }, FLUSH_INTERVAL_MS);
      void this.flushTelegramQueue();
    }
  }

  stopTelegramForwarding(): void {
    if (this.tgPollTimer) {
      clearInterval(this.tgPollTimer);
      this.tgPollTimer = null;
    }
    this.tgAnnounced = false;
  }

  destroy(): void {
    this.stopTelegramForwarding();
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
    this.subscribers.clear();
  }

  private enqueueForTelegram(entry: LogEntry): void {
    if (!this.tgChatId || this.tgSending) return;
    if (LEVEL_WEIGHT[entry.level] < LEVEL_WEIGHT[this.tgMinLevel]) return;
    if (SKIP_TG_PREFIXES.some((prefix) => entry.logger.startsWith(prefix))) return;

    this.tgQueue.push(formatTelegramLogLine(entry));
    if (this.tgQueue.length > MAX_TG_BUFFER) {
      this.tgQueue.splice(0, this.tgQueue.length - MAX_TG_BUFFER);
    }
  }

  private async flushTelegramQueue(): Promise<void> {
    if (!this.tgChatId || this.tgSending) return;
    const client = this.tgClientProvider?.();
    if (!client || !client.isConnected) return;

    this.tgSending = true;
    try {
      if (!this.tgAnnounced) {
        await client.sendText(this.tgChatId, formatOnlineAnnouncement(this.startupReason), {
          parseMode: 'disabled',
        });
        this.tgAnnounced = true;
      }

      if (this.tgQueue.length > 0) {
        const batch: string[] = [];
        let size = 0;
        while (this.tgQueue.length > 0 && size < MAX_TG_MESSAGE) {
          const next = this.tgQueue[0];
          if (batch.length > 0 && size + next.length + 1 > MAX_TG_MESSAGE) break;
          this.tgQueue.shift();
          batch.push(next);
          size += next.length + 1;
        }
        if (batch.length > 0) {
          await client.sendText(
            this.tgChatId,
            batch.join('\n').slice(0, MAX_TG_MESSAGE),
            { parseMode: 'disabled' },
          );
        }
      }
    } catch {
      // Never allow log forwarding errors to disrupt the userbot
    } finally {
      this.tgSending = false;
    }
  }

  private scheduleNotify(): void {
    if (this.subscribers.size === 0 || this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.flushNotifyNow();
    }, 250);
  }

  private flushNotifyNow(): void {
    const snapshot = [...this.entries];
    for (const sub of this.subscribers) {
      try {
        sub(snapshot);
      } catch {
        // Ignore subscriber error
      }
    }
  }
}
