import type { LogEntry, LogLevel, TelemetryStore } from '../engine/types';
import type { NekoDatabase } from './database';

const COMMANDS_EXECUTED_KEY = 'nekoub:stats:commands_executed';
const MAX_PERSISTED_LOGS = 1500;
const PRUNE_EVERY_N_WRITES = 50;

interface LogRow {
  id: number;
  timestamp: number;
  level: string;
  logger: string;
  message: string;
  meta_json: string | null;
}

function isValidLogLevel(raw: string): raw is LogLevel {
  return raw === 'DEBUG' || raw === 'INFO' || raw === 'WARNING' || raw === 'ERROR';
}

export class SqliteTelemetryStore implements TelemetryStore {
  private writeCount = 0;

  constructor(private readonly db: NekoDatabase) {}

  async loadRecentLogs(limit = 500): Promise<LogEntry[]> {
    const safeLimit = Math.max(1, Math.min(MAX_PERSISTED_LOGS, Math.floor(limit)));
    const rows = await this.db.getAll<LogRow>(
      `SELECT id, timestamp, level, logger, message, meta_json
         FROM engine_logs
        ORDER BY id DESC
        LIMIT ?`,
      [safeLimit],
    );
    rows.reverse();
    return rows.map((row) => {
      let meta: Record<string, unknown> | undefined;
      if (row.meta_json) {
        try {
          const parsed = JSON.parse(row.meta_json);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            meta = parsed as Record<string, unknown>;
          }
        } catch {
          // Ignore malformed meta JSON
        }
      }
      return {
        id: row.id,
        timestamp: row.timestamp,
        level: isValidLogLevel(row.level) ? row.level : 'INFO',
        logger: row.logger,
        message: row.message,
        meta,
      };
    });
  }

  async appendLog(entry: Omit<LogEntry, 'id'>): Promise<void> {
    let metaJson: string | null = null;
    if (entry.meta !== undefined) {
      try {
        metaJson = JSON.stringify(entry.meta);
      } catch {
        metaJson = null;
      }
    }
    await this.db.run(
      `INSERT INTO engine_logs (timestamp, level, logger, message, meta_json)
       VALUES (?, ?, ?, ?, ?)`,
      [entry.timestamp, entry.level, entry.logger, entry.message, metaJson],
    );

    this.writeCount += 1;
    if (this.writeCount % PRUNE_EVERY_N_WRITES === 0) {
      await this.db.run(
        `DELETE FROM engine_logs
          WHERE id NOT IN (
            SELECT id FROM engine_logs ORDER BY id DESC LIMIT ?
          )`,
        [MAX_PERSISTED_LOGS],
      );
    }
  }

  async clearLogs(): Promise<void> {
    await this.db.run('DELETE FROM engine_logs');
  }

  async getCommandsExecuted(): Promise<number> {
    const row = await this.db.getFirst<{ value: string }>(
      'SELECT value FROM kv_settings WHERE key = ?',
      [COMMANDS_EXECUTED_KEY],
    );
    if (!row) return 0;
    const parsed = Number.parseInt(row.value, 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  }

  async setCommandsExecuted(count: number): Promise<void> {
    const safe = Number.isInteger(count) && count >= 0 ? count : 0;
    await this.db.run(
      'INSERT OR REPLACE INTO kv_settings (key, value) VALUES (?, ?)',
      [COMMANDS_EXECUTED_KEY, String(safe)],
    );
  }
}
