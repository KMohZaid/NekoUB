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
 * Uses WAL mode, busy timeout, in-memory temp tables, and 8 MB page cache with
 * bundled SQLite 3.45+ (including JSON1 `json_each()` required by `SqlitePeersRepository`).
 */
class ExpoSqliteAdapter implements ISqliteDatabase {
  private readonly preparedStatements: SQLite.SQLiteStatement[] = [];

  constructor(private readonly db: SQLite.SQLiteDatabase) {
    this.db.execSync(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -8000;',
    );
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
 *
 * Batches `refMessages.store` and `refMessages.deleteByPeer` into the driver's
 * deferred write queue (`_writeLater`) with a read-after-write flush on `getByPeer`,
 * eliminating hundreds of individual autocommit flash transactions during `getDialogs`
 * and busy supergroup update bursts.
 */
export class RnSqliteStorage extends BaseSqliteStorage {
  constructor(dbName = 'nekoub_session.db') {
    const driver = new RnSqliteStorageDriver(dbName);
    super(driver);

    const refs = this.refMessages as unknown as {
      _driver: BaseSqliteStorageDriver & {
        _writeLater: (stmt: ISqliteStatement<unknown[]>, params: unknown[]) => void;
        _save: () => void;
      };
      _store?: ISqliteStatement<unknown[]>;
      _delByPeer?: ISqliteStatement<unknown[]>;
      _getByPeer?: ISqliteStatement<unknown[]>;
      store: (peerId: number, chatId: number, msgId: number) => void;
      deleteByPeer: (peerId: number) => void;
      getByPeer: (peerId: number) => [number, number] | null;
    };

    let hasPendingRefWrites = false;
    const origSave = driver._save.bind(driver);
    driver._save = () => {
      hasPendingRefWrites = false;
      origSave();
    };

    const origStore = refs.store.bind(refs);
    refs.store = (peerId: number, chatId: number, msgId: number) => {
      if (refs._store) {
        refs._driver._writeLater(refs._store, [peerId, chatId, msgId]);
        hasPendingRefWrites = true;
      } else {
        origStore(peerId, chatId, msgId);
      }
    };

    const origDeleteByPeer = refs.deleteByPeer.bind(refs);
    refs.deleteByPeer = (peerId: number) => {
      if (refs._delByPeer) {
        refs._driver._writeLater(refs._delByPeer, [peerId]);
        hasPendingRefWrites = true;
      } else {
        origDeleteByPeer(peerId);
      }
    };

    const origGetByPeer = refs.getByPeer.bind(refs);
    refs.getByPeer = (peerId: number) => {
      if (hasPendingRefWrites) {
        driver._save();
      }
      return origGetByPeer(peerId);
    };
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
