import * as SQLite from 'expo-sqlite';

export type SqlParam = string | number | Uint8Array | null;

export interface SqlRunResult {
  changes: number;
  lastInsertRowId: number;
}

/**
 * Minimal portable SQLite interface so storage stores run identically on
 * `expo-sqlite` (Android) and mock/in-memory adapters (Vitest/Node).
 */
export interface NekoDatabase {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: readonly SqlParam[]): Promise<SqlRunResult>;
  getFirst<T>(sql: string, params?: readonly SqlParam[]): Promise<T | null>;
  getAll<T>(sql: string, params?: readonly SqlParam[]): Promise<T[]>;
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS kv_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sudoers (
  user_id     INTEGER PRIMARY KEY,
  first_name  TEXT,
  last_name   TEXT
);

CREATE TABLE IF NOT EXISTS share_users (
  user_id     INTEGER PRIMARY KEY,
  first_name  TEXT,
  last_name   TEXT
);

CREATE TABLE IF NOT EXISTS ignored_chats (
  chat_id     INTEGER PRIMARY KEY,
  title       TEXT
);

CREATE TABLE IF NOT EXISTS saved_profile_names (
  user_id     INTEGER PRIMARY KEY,
  first_name  TEXT NOT NULL,
  last_name   TEXT
);

CREATE TABLE IF NOT EXISTS allowed_cmds (
  user_id     INTEGER NOT NULL,
  command     TEXT NOT NULL,
  PRIMARY KEY (user_id, command)
);

CREATE TABLE IF NOT EXISTS automations (
  chat_id     INTEGER NOT NULL,
  id          INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  match_text  TEXT NOT NULL DEFAULT '',
  output      TEXT NOT NULL,
  flag_tag    INTEGER NOT NULL DEFAULT 0,
  flag_reply  INTEGER NOT NULL DEFAULT 0,
  flag_exact  INTEGER NOT NULL DEFAULT 0,
  enabled     INTEGER NOT NULL DEFAULT 1,
  interval_s  REAL,
  delay_s     REAL,
  at_hhmm     TEXT,
  next_run    REAL,
  last_fired  REAL,
  created_at  REAL NOT NULL,
  PRIMARY KEY (chat_id, id)
);
CREATE INDEX IF NOT EXISTS idx_automations_schedule
  ON automations(enabled, kind, next_run);

CREATE TABLE IF NOT EXISTS ai_chat_settings (
  chat_id       INTEGER PRIMARY KEY,
  model         TEXT,
  system_prompt TEXT,
  updated_at    REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_chat_history (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id    INTEGER NOT NULL,
  role       TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_history_chat ON ai_chat_history(chat_id, id);

CREATE TABLE IF NOT EXISTS sticker_kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sticker_index_metadata (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sticker_packs (
  pack_id     TEXT PRIMARY KEY,
  short_name  TEXT NOT NULL,
  is_emoji    INTEGER NOT NULL,
  is_archived INTEGER NOT NULL,
  updated_at  REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS packs_short_name ON sticker_packs(short_name);

CREATE TABLE IF NOT EXISTS sticker_items (
  pack_id          TEXT NOT NULL,
  document_id      TEXT NOT NULL,
  file_unique_id   TEXT,
  mime_type        TEXT,
  size             INTEGER,
  is_video         INTEGER NOT NULL,
  fingerprint_kind TEXT,
  fingerprint      TEXT,
  verified         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (pack_id, document_id),
  FOREIGN KEY (pack_id) REFERENCES sticker_packs(pack_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS stickers_unique_id ON sticker_items(file_unique_id);
CREATE INDEX IF NOT EXISTS stickers_media ON sticker_items(mime_type, size, is_video);
CREATE INDEX IF NOT EXISTS stickers_fingerprint ON sticker_items(fingerprint_kind, fingerprint);
CREATE INDEX IF NOT EXISTS stickers_pack_media
  ON sticker_items(pack_id, is_video, verified, mime_type, size);

CREATE TABLE IF NOT EXISTS engine_logs (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  level     TEXT NOT NULL,
  logger    TEXT NOT NULL,
  message   TEXT NOT NULL,
  meta_json TEXT
);
`;

function isStaleNativeDbError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('NullPointerException') ||
    msg.includes('AccessClosedResourceException') ||
    msg.includes('NativeDatabase.prepareSync') ||
    msg.includes('closed')
  );
}

class ExpoNekoDatabase implements NekoDatabase {
  private closedByCaller = false;

  constructor(
    private db: SQLite.SQLiteDatabase,
    private readonly dbName: string,
  ) {}

  private reopen(): void {
    const fresh = SQLite.openDatabaseSync(this.dbName);
    fresh.execSync(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;',
    );
    this.db = fresh;
  }

  private withRetry<T>(op: () => T): T {
    try {
      return op();
    } catch (err) {
      if (!this.closedByCaller && isStaleNativeDbError(err)) {
        this.reopen();
        return op();
      }
      throw err;
    }
  }

  async exec(sql: string): Promise<void> {
    this.withRetry(() => {
      this.db.execSync(sql);
    });
  }

  async run(sql: string, params: readonly SqlParam[] = []): Promise<SqlRunResult> {
    const res = this.withRetry(() =>
      this.db.runSync(sql, params as SQLite.SQLiteBindParams),
    );
    return {
      changes: res.changes,
      lastInsertRowId: res.lastInsertRowId,
    };
  }

  async getFirst<T>(sql: string, params: readonly SqlParam[] = []): Promise<T | null> {
    const row = this.withRetry(() =>
      this.db.getFirstSync<T>(sql, params as SQLite.SQLiteBindParams),
    );
    return row ?? null;
  }

  async getAll<T>(sql: string, params: readonly SqlParam[] = []): Promise<T[]> {
    return this.withRetry(() =>
      this.db.getAllSync<T>(sql, params as SQLite.SQLiteBindParams),
    );
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.withRetry(() => {
      this.db.execSync('BEGIN IMMEDIATE');
    });
    try {
      const result = await fn();
      this.db.execSync('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.execSync('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  async close(): Promise<void> {
    this.closedByCaller = true;
    this.db.closeSync();
  }
}

/** Open and migrate the unified NekoUB SQLite database synchronously (`expo-sqlite` JSI). */
export function openNekoDatabaseSync(dbName = 'nekoub.db'): NekoDatabase {
  const raw = SQLite.openDatabaseSync(dbName);
  raw.execSync(SCHEMA_SQL);
  return new ExpoNekoDatabase(raw, dbName);
}

/** Open and migrate the unified NekoUB SQLite database (`nekoub.db`, WAL mode). */
export async function openNekoDatabase(dbName = 'nekoub.db'): Promise<NekoDatabase> {
  return openNekoDatabaseSync(dbName);
}

export { SCHEMA_SQL };
