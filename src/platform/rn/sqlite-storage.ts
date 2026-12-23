import {
  BaseSqliteStorage,
  BaseSqliteStorageDriver,
  type ISqliteDatabase,
  type ISqliteStatement,
} from '@mtcute/core';
import * as SQLite from 'expo-sqlite';

/**
 * Adapts expo-sqlite's synchronous JSI database API (`openDatabaseSync`, `prepareSync`,
 * `withTransactionSync`) to `@mtcute/core`'s `ISqliteDatabase` contract.
 *
 * Uses WAL mode and native `Uint8Array` BLOB support with bundled SQLite 3.45+
 * (which includes JSON1 `json_each()` required by `SqlitePeersRepository`).
 */
class ExpoSqliteAdapter implements ISqliteDatabase {
  private readonly preparedStatements: SQLite.SQLiteStatement[] = [];

  constructor(private readonly db: SQLite.SQLiteDatabase) {
    this.db.execSync('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  }

  transaction<F extends (...args: never[]) => unknown>(fn: F): F {
    return ((...args: Parameters<F>): ReturnType<F> => {
      let result!: ReturnType<F>;
      this.db.withTransactionSync(() => {
        result = fn(...args) as ReturnType<F>;
      });
      return result;
    }) as F;
  }

  prepare<BindParameters extends unknown[]>(sql: string): ISqliteStatement<BindParameters> {
    const stmt = this.db.prepareSync(sql);
    this.preparedStatements.push(stmt);
    const normalizeBind = (params: BindParameters): SQLite.SQLiteBindParams =>
      params.map((p) => (p === undefined ? null : p)) as SQLite.SQLiteBindParams;

    return {
      run: (...params: BindParameters): void => {
        const res = stmt.executeSync(normalizeBind(params));
        res.resetSync();
      },
      get: (...params: BindParameters): unknown => {
        const res = stmt.executeSync(normalizeBind(params));
        try {
          return res.getFirstSync() ?? undefined;
        } finally {
          res.resetSync();
        }
      },
      all: (...params: BindParameters): unknown[] => {
        const res = stmt.executeSync(normalizeBind(params));
        try {
          return res.getAllSync();
        } finally {
          res.resetSync();
        }
      },
    };
  }

  exec(sql: string): void {
    this.db.execSync(sql);
  }

  close(): void {
    for (const stmt of this.preparedStatements) {
      try {
        stmt.finalizeSync();
      } catch {
        // Ignore already finalized statement
      }
    }
    this.preparedStatements.length = 0;
    this.db.closeSync();
  }
}

export class RnSqliteStorageDriver extends BaseSqliteStorageDriver {
  constructor(private readonly dbName: string) {
    super();
  }

  _createDatabase(): ISqliteDatabase {
    return new ExpoSqliteAdapter(SQLite.openDatabaseSync(this.dbName));
  }
}

/**
 * Persistent SQLite session & peer-cache storage for @mtcute/core on React Native.
 */
export class RnSqliteStorage extends BaseSqliteStorage {
  constructor(dbName = 'nekoub_session.db') {
    super(new RnSqliteStorageDriver(dbName));
  }
}

/** Delete an unused/logged-out SQLite session database cleanly. */
export async function deleteRnSessionDatabase(dbName: string): Promise<void> {
  try {
    await SQLite.deleteDatabaseAsync(dbName);
  } catch {
    // Ignore missing database errors
  }
}
