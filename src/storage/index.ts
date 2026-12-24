import type { INekoStores } from '../engine/types';
import { SqliteAccessStore } from './access-store';
import { SqliteAiStore } from './ai-store';
import { SqliteAutomationsStore } from './automations-store';
import { openNekoDatabase, openNekoDatabaseSync, type NekoDatabase } from './database';
import {
  InMemoryKvBackend,
  NekoSettingsStore,
  SqlitePlainKvBackend,
  createExpoSecureStoreBackend,
  deriveStickersetBase,
  type PlainKvBackend,
  type SecretKvBackend,
} from './settings-store';
import { SqliteStickerIndexStore } from './sticker-index-store';
import { SqliteTelemetryStore } from './telemetry-store';

export {
  InMemoryKvBackend,
  NekoSettingsStore,
  SqliteAccessStore,
  SqliteAiStore,
  SqliteAutomationsStore,
  SqlitePlainKvBackend,
  SqliteStickerIndexStore,
  SqliteTelemetryStore,
  createExpoSecureStoreBackend,
  deriveStickersetBase,
  openNekoDatabase,
  openNekoDatabaseSync,
  type NekoDatabase,
  type PlainKvBackend,
  type SecretKvBackend,
};

/** Synchronously instantiate all 5 NekoUB stores backed by unified `nekoub.db` + SecureStore. */
export function createMobileStoresSync(dbName = 'nekoub.db'): {
  db: NekoDatabase;
  stores: INekoStores;
} {
  const db = openNekoDatabaseSync(dbName);
  const plainKv = new SqlitePlainKvBackend(db);
  const secretKv = createExpoSecureStoreBackend();

  const stores: INekoStores = {
    access: new SqliteAccessStore(db),
    settings: new NekoSettingsStore(plainKv, secretKv),
    automations: new SqliteAutomationsStore(db),
    ai: new SqliteAiStore(db),
    stickerIndex: new SqliteStickerIndexStore(db),
    telemetry: new SqliteTelemetryStore(db),
  };

  return { db, stores };
}

/** Instantiate and hydrate all 5 NekoUB stores backed by unified `nekoub.db` + SecureStore. */
export async function createMobileStores(dbName = 'nekoub.db'): Promise<{
  db: NekoDatabase;
  stores: INekoStores;
}> {
  const result = createMobileStoresSync(dbName);
  await result.stores.settings.load();
  return result;
}
