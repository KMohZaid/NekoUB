import { describe, expect, it, vi } from 'vitest';
import { LogBus } from '../../src/engine/log-bus';
import type { LogEntry } from '../../src/engine/types';
import { SqliteTelemetryStore } from '../../src/storage/telemetry-store';
import type { NekoDatabase, SqlParam, SqlRunResult } from '../../src/storage/database';

function createMockTelemetryDb(): NekoDatabase {
  let nextLogId = 1;
  const logs: Array<{
    id: number;
    timestamp: number;
    level: string;
    logger: string;
    message: string;
    meta_json: string | null;
  }> = [];
  const kv = new Map<string, string>();

  return {
    async exec(): Promise<void> {},
    async run(sql: string, params: readonly SqlParam[] = []): Promise<SqlRunResult> {
      if (sql.includes('INSERT INTO engine_logs')) {
        const id = nextLogId++;
        logs.push({
          id,
          timestamp: Number(params[0]),
          level: String(params[1]),
          logger: String(params[2]),
          message: String(params[3]),
          meta_json: params[4] === null ? null : String(params[4]),
        });
        return { changes: 1, lastInsertRowId: id };
      }
      if (sql.includes('DELETE FROM engine_logs') && !sql.includes('WHERE')) {
        const count = logs.length;
        logs.length = 0;
        return { changes: count, lastInsertRowId: 0 };
      }
      if (sql.includes('INSERT OR REPLACE INTO kv_settings')) {
        kv.set(String(params[0]), String(params[1]));
        return { changes: 1, lastInsertRowId: 0 };
      }
      return { changes: 0, lastInsertRowId: 0 };
    },
    async getFirst<T>(sql: string, params: readonly SqlParam[] = []): Promise<T | null> {
      if (sql.includes('FROM kv_settings')) {
        const val = kv.get(String(params[0]));
        return val !== undefined ? ({ value: val } as T) : null;
      }
      return null;
    },
    async getAll<T>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
      if (sql.includes('FROM engine_logs')) {
        const limit = Number(params[0] ?? 500);
        return logs.slice(-limit).reverse() as T[];
      }
      return [];
    },
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      return fn();
    },
    async close(): Promise<void> {},
  };
}

describe('persistent logs and commandsExecuted telemetry', () => {
  it('hydrates historical logs before live logs and invokes persistence hooks', () => {
    const onEmit = vi.fn();
    const onClear = vi.fn();
    const bus = new LogBus();
    bus.setPersistence({ onEmit, onClear });

    bus.emit('INFO', 'engine', 'boot log');
    expect(onEmit).toHaveBeenCalledTimes(1);

    const historical: LogEntry[] = [
      { id: 10, timestamp: 1000, level: 'INFO', logger: 'dispatcher', message: 'old 1' },
      { id: 11, timestamp: 2000, level: 'ERROR', logger: 'plugins.eval', message: 'old 2' },
    ];
    bus.hydrate(historical);

    const recent = bus.getRecent();
    expect(recent.map((e) => e.message)).toEqual(['old 1', 'old 2', 'boot log']);
    expect(recent[0].id).toBe(10);
    expect(recent[1].id).toBe(11);
    expect(recent[2].id).toBe(12);

    bus.clear();
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(bus.getRecent()).toEqual([]);
  });

  it('persists logs and commandsExecuted across store instances until manually cleared', async () => {
    const db = createMockTelemetryDb();
    const store1 = new SqliteTelemetryStore(db);

    await store1.appendLog({
      timestamp: 100,
      level: 'INFO',
      logger: 'engine',
      message: 'first boot',
    });
    await store1.appendLog({
      timestamp: 200,
      level: 'WARNING',
      logger: 'mtproto',
      message: 'reconnected',
      meta: { dc: 5 },
    });
    await store1.setCommandsExecuted(42);

    // Simulate app restart / upgrade with fresh store instance on same SQLite DB
    const store2 = new SqliteTelemetryStore(db);
    const loadedLogs = await store2.loadRecentLogs(50);
    expect(loadedLogs).toHaveLength(2);
    expect(loadedLogs[0].message).toBe('first boot');
    expect(loadedLogs[1].message).toBe('reconnected');
    expect(loadedLogs[1].meta).toEqual({ dc: 5 });
    expect(await store2.getCommandsExecuted()).toBe(42);

    // Clearing logs clears only engine_logs, leaving commandsExecuted intact
    await store2.clearLogs();
    expect(await store2.loadRecentLogs(50)).toEqual([]);
    expect(await store2.getCommandsExecuted()).toBe(42);
  });
});
