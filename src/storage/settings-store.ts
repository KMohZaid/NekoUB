import {
  DEFAULT_NEKO_CONFIG,
  SECRET_CONFIG_KEYS,
  type NekoConfig,
  type SettingsStore,
  type TelegramUserProfile,
} from '../engine/types';
import type { NekoDatabase } from './database';

export interface SecretKvBackend {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

export interface PlainKvBackend {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

const PLAIN_CONFIG_KEY = 'nekoub:config:v1';
const KEEPALIVE_MIGRATION_KEY = 'nekoub:migration:keepalive_v2';
const SECRET_KEY_PREFIX = 'nekoub_secret_';

/** In-memory KV backend for Vitest unit tests and non-RN hosts. */
export class InMemoryKvBackend implements SecretKvBackend, PlainKvBackend {
  private readonly map = new Map<string, string>();

  async getItem(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }

  async deleteItem(key: string): Promise<void> {
    this.map.delete(key);
  }
}

/** SQLite-backed KV store for non-secret NekoConfig fields (`kv_settings` table). */
export class SqlitePlainKvBackend implements PlainKvBackend {
  constructor(private readonly db: NekoDatabase) {}

  async getItem(key: string): Promise<string | null> {
    const row = await this.db.getFirst<{ value: string }>(
      'SELECT value FROM kv_settings WHERE key = ?',
      [key],
    );
    return row?.value ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    await this.db.run(
      'INSERT OR REPLACE INTO kv_settings (key, value) VALUES (?, ?)',
      [key, value],
    );
  }

  async deleteItem(key: string): Promise<void> {
    await this.db.run('DELETE FROM kv_settings WHERE key = ?', [key]);
  }
}

/**
 * Android Keystore-backed SecureStore backend.
 * Splits values > 1800 bytes into numbered chunks to stay safely below
 * Android EncryptedSharedPreferences / Keystore per-entry size limits.
 */
export function createExpoSecureStoreBackend(): SecretKvBackend {
  const CHUNK_SIZE = 1800;

  const getModule = async () => import('expo-secure-store');

  return {
    async getItem(key: string): Promise<string | null> {
      const SecureStore = await getModule();
      const chunkCountRaw = await SecureStore.getItemAsync(`${key}__chunks`);
      if (chunkCountRaw) {
        const count = Number.parseInt(chunkCountRaw, 10);
        if (Number.isInteger(count) && count > 0) {
          const parts: string[] = [];
          for (let i = 0; i < count; i++) {
            const chunk = await SecureStore.getItemAsync(`${key}__c${i}`);
            if (chunk === null) return null;
            parts.push(chunk);
          }
          return parts.join('');
        }
      }
      return SecureStore.getItemAsync(key);
    },

    async setItem(key: string, value: string): Promise<void> {
      const SecureStore = await getModule();
      // Clean up previous chunks if any
      const prevChunksRaw = await SecureStore.getItemAsync(`${key}__chunks`);
      const prevCount = prevChunksRaw ? Number.parseInt(prevChunksRaw, 10) : 0;

      if (value.length <= CHUNK_SIZE) {
        await SecureStore.setItemAsync(key, value);
        if (prevCount > 0) {
          await SecureStore.deleteItemAsync(`${key}__chunks`);
          for (let i = 0; i < prevCount; i++) {
            await SecureStore.deleteItemAsync(`${key}__c${i}`);
          }
        }
        return;
      }

      const chunks: string[] = [];
      for (let i = 0; i < value.length; i += CHUNK_SIZE) {
        chunks.push(value.slice(i, i + CHUNK_SIZE));
      }
      for (let i = 0; i < chunks.length; i++) {
        await SecureStore.setItemAsync(`${key}__c${i}`, chunks[i]);
      }
      await SecureStore.setItemAsync(`${key}__chunks`, String(chunks.length));
      await SecureStore.deleteItemAsync(key);

      for (let i = chunks.length; i < prevCount; i++) {
        await SecureStore.deleteItemAsync(`${key}__c${i}`);
      }
    },

    async deleteItem(key: string): Promise<void> {
      const SecureStore = await getModule();
      const prevChunksRaw = await SecureStore.getItemAsync(`${key}__chunks`);
      const prevCount = prevChunksRaw ? Number.parseInt(prevChunksRaw, 10) : 0;
      await SecureStore.deleteItemAsync(key);
      if (prevCount > 0) {
        await SecureStore.deleteItemAsync(`${key}__chunks`);
        for (let i = 0; i < prevCount; i++) {
          await SecureStore.deleteItemAsync(`${key}__c${i}`);
        }
      }
    },
  };
}

/** Derive default `stickersetBase` from a Telegram account profile (matches NekoUB spec). */
export function deriveStickersetBase(profile: TelegramUserProfile): string {
  if (profile.username && profile.username.trim()) {
    return `@${profile.username.trim().replace(/^@/, '')}`;
  }
  const fullName = [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim();
  if (fullName) return fullName;
  if (profile.displayName && profile.displayName.trim()) {
    return profile.displayName.trim();
  }
  return 'User';
}

const SECRET_KEY_SET = new Set<keyof NekoConfig>(SECRET_CONFIG_KEYS);

function cloneDefaultConfig(): NekoConfig {
  return {
    ...DEFAULT_NEKO_CONFIG,
    enabledPlugins: { ...DEFAULT_NEKO_CONFIG.enabledPlugins },
    unlockedPlugins: { ...DEFAULT_NEKO_CONFIG.unlockedPlugins },
    cachedRestrictedChats: [],
    aiProviders: [...DEFAULT_NEKO_CONFIG.aiProviders],
    groqApiKeys: [...DEFAULT_NEKO_CONFIG.groqApiKeys],
  };
}

export class NekoSettingsStore implements SettingsStore {
  private config: NekoConfig = cloneDefaultConfig();
  private readonly listeners = new Set<(config: NekoConfig) => void>();

  constructor(
    private readonly plainKv: PlainKvBackend,
    private readonly secretKv: SecretKvBackend,
  ) {}

  async load(): Promise<NekoConfig> {
    const merged = cloneDefaultConfig();

    const rawPlain = await this.plainKv.getItem(PLAIN_CONFIG_KEY);
    if (rawPlain) {
      try {
        const parsed = JSON.parse(rawPlain) as Partial<NekoConfig>;
        if (parsed && typeof parsed === 'object') {
          Object.assign(merged, parsed);
          if (parsed.enabledPlugins && typeof parsed.enabledPlugins === 'object') {
            merged.enabledPlugins = {
              ...DEFAULT_NEKO_CONFIG.enabledPlugins,
              ...parsed.enabledPlugins,
            };
          }
        }
      } catch {
        // Corrupted JSON falls back cleanly to defaults
      }
    }

    // Load secret keys from Keystore/SecureStore
    for (const key of SECRET_CONFIG_KEYS) {
      try {
        const rawSecret = await this.secretKv.getItem(`${SECRET_KEY_PREFIX}${String(key)}`);
        if (rawSecret !== null) {
          const decoded = JSON.parse(rawSecret) as NekoConfig[typeof key];
          (merged as unknown as Record<string, unknown>)[key] = decoded;
        }
      } catch {
        // Ignore single secret key decode error
      }
    }

    // Sanity guards on critical defaults
    if (!merged.cmdPrefix || typeof merged.cmdPrefix !== 'string') {
      merged.cmdPrefix = DEFAULT_NEKO_CONFIG.cmdPrefix;
    }
    if (!merged.delegatedPrefix || typeof merged.delegatedPrefix !== 'string') {
      merged.delegatedPrefix = DEFAULT_NEKO_CONFIG.delegatedPrefix;
    }
    if (!Array.isArray(merged.aiProviders)) merged.aiProviders = [];
    if (!Array.isArray(merged.groqApiKeys)) merged.groqApiKeys = [];
    if (!Array.isArray(merged.cachedRestrictedChats)) merged.cachedRestrictedChats = [];
    merged.restrictedChatsUnlocked = Boolean(merged.restrictedChatsUnlocked);
    merged.accessSharingUnlocked = Boolean(merged.accessSharingUnlocked);
    merged.usageNoticeAccepted = Boolean(merged.usageNoticeAccepted);

    // One-time upgrade migration from v2.0.0-v2.0.2 where `aggressiveKeepAlive` defaulted to false.
    // Enables CPU & Wi-Fi WakeLock automatically for existing installs (essential under Android
    // Battery Saver) while respecting any future opt-out toggle by the user.
    let migratedKeepAlive = false;
    try {
      const done = await this.plainKv.getItem(KEEPALIVE_MIGRATION_KEY);
      if (!done) {
        if (rawPlain && merged.aggressiveKeepAlive === false) {
          merged.aggressiveKeepAlive = true;
          migratedKeepAlive = true;
        }
        await this.plainKv.setItem(KEEPALIVE_MIGRATION_KEY, '1');
      }
    } catch {
      // Non-fatal
    }

    if (migratedKeepAlive) {
      await this.persist(merged, []);
    }

    this.config = merged;
    this.emit();
    return this.get();
  }

  get(): NekoConfig {
    return {
      ...this.config,
      enabledPlugins: { ...this.config.enabledPlugins },
      unlockedPlugins: { ...this.config.unlockedPlugins },
      cachedRestrictedChats: (this.config.cachedRestrictedChats ?? []).map((c) => ({ ...c })),
      aiProviders: this.config.aiProviders.map((p) => ({ ...p })),
      groqApiKeys: [...this.config.groqApiKeys],
    };
  }

  async update(patch: Partial<NekoConfig>): Promise<NekoConfig> {
    const next: NekoConfig = {
      ...this.config,
      ...patch,
      enabledPlugins: patch.enabledPlugins
        ? { ...this.config.enabledPlugins, ...patch.enabledPlugins }
        : { ...this.config.enabledPlugins },
      unlockedPlugins: patch.unlockedPlugins
        ? { ...this.config.unlockedPlugins, ...patch.unlockedPlugins }
        : { ...this.config.unlockedPlugins },
      cachedRestrictedChats: patch.cachedRestrictedChats
        ? patch.cachedRestrictedChats.map((c) => ({ ...c }))
        : (this.config.cachedRestrictedChats ?? []).map((c) => ({ ...c })),
      aiProviders: patch.aiProviders
        ? patch.aiProviders.map((p) => ({ ...p }))
        : this.config.aiProviders.map((p) => ({ ...p })),
      groqApiKeys: patch.groqApiKeys
        ? [...patch.groqApiKeys]
        : [...this.config.groqApiKeys],
    };

    await this.persist(next, Object.keys(patch) as (keyof NekoConfig)[]);
    this.config = next;
    this.emit();
    return this.get();
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<NekoConfig> {
    return this.update({
      enabledPlugins: {
        ...this.config.enabledPlugins,
        [pluginId]: enabled,
      },
    });
  }

  async applyAccountDefaults(profile: TelegramUserProfile): Promise<NekoConfig> {
    const patch: Partial<NekoConfig> = {
      accountProfile: profile,
    };
    if (!this.config.stickersetBase.trim()) {
      patch.stickersetBase = deriveStickersetBase(profile);
    }
    return this.update(patch);
  }

  async reset(): Promise<NekoConfig> {
    const fresh = cloneDefaultConfig();
    await this.plainKv.deleteItem(PLAIN_CONFIG_KEY);
    for (const key of SECRET_CONFIG_KEYS) {
      await this.secretKv.deleteItem(`${SECRET_KEY_PREFIX}${String(key)}`);
    }
    this.config = fresh;
    this.emit();
    return this.get();
  }

  subscribe(listener: (config: NekoConfig) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async persist(cfg: NekoConfig, changedKeys: (keyof NekoConfig)[]): Promise<void> {
    const plainPayload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(cfg)) {
      if (!SECRET_KEY_SET.has(k as keyof NekoConfig)) {
        plainPayload[k] = v;
      }
    }
    await this.plainKv.setItem(PLAIN_CONFIG_KEY, JSON.stringify(plainPayload));

    for (const key of changedKeys) {
      if (SECRET_KEY_SET.has(key)) {
        const val = cfg[key];
        await this.secretKv.setItem(`${SECRET_KEY_PREFIX}${String(key)}`, JSON.stringify(val));
      }
    }
  }

  private emit(): void {
    const snapshot = this.get();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber error
      }
    }
  }
}
