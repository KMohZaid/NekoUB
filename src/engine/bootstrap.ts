import type { ReconnectionStrategy } from '@fuman/net';
import { networkMiddlewares } from '@mtcute/core';
import { BaseTelegramClient, TelegramClient } from '@mtcute/core/client.js';
import type { INekoNativeBridge } from '../native/types';
import {
  RnAutoTransport,
  RnCryptoProvider,
  RnPlatform,
  RnSqliteStorage,
} from '../platform/rn';
import { createMobileStoresSync } from '../storage';
import { resolveClientCredentials } from './api-presets';
import { MtcuteClientAdapter } from './client-adapter';
import { NekoEngine } from './runtime';
import type { INekoEngine, NekoConfig, Plugin } from './types';

/**
 * Battery-friendly mobile reconnection backoff:
 * fast recovery on brief WiFi/5G blips, capping at 30s during extended outages.
 */
const MOBILE_BACKOFF_MS = [0, 1000, 2000, 5000, 10_000, 15_000, 30_000];
const mobileReconnectionStrategy: ReconnectionStrategy = (state) => {
  const idx = Math.min(Math.max(0, state.consequentFails), MOBILE_BACKOFF_MS.length - 1);
  return MOBILE_BACKOFF_MS[idx];
};

/**
 * Synchronous factory assembling the complete mobile NekoUB engine:
 *  - Unified SQLite (`nekoub.db`) + Android Keystore `SecureStore`
 *  - `@mtcute/core` userbot (`disableUpdates: false`, `pingInterval: 45_000`)
 *    wired to `RnCryptoProvider`, `RnWebSocketTransport`, `RnSqliteStorage`, `RnPlatform`
 *  - Optional Assistant Bot client when `botToken` is configured in UI Settings
 *  - All provided public plugins + Android Foreground Service bridge
 */
export function createMobileEngine(
  nativeBridge: INekoNativeBridge,
  plugins: readonly Plugin[],
): INekoEngine {
  const { stores } = createMobileStoresSync('nekoub.db');

  let engineRef: NekoEngine | null = null;

  const engine = new NekoEngine({
    stores,
    native: nativeBridge,
    plugins,

    async createUserClient(config: NekoConfig) {
      const creds = resolveClientCredentials(config.presetId, config.customApi);
      const apiId = config.apiId > 0 ? config.apiId : creds.apiId;
      const apiHash = config.apiHash.trim() || creds.apiHash;

      const platform = new RnPlatform({
        onLog(level, tag, message) {
          const mapped =
            level <= 1 ? 'ERROR' : level === 2 ? 'WARNING' : level === 3 ? 'INFO' : 'DEBUG';
          engineRef?.log(mapped, `mtcute.${tag}`, message);
        },
      });

      let lastLoggedTransport = '';
      const transport = new RnAutoTransport({
        onTransportSelected(mode, detail) {
          const key = `${mode}:${detail}`;
          if (key !== lastLoggedTransport) {
            lastLoggedTransport = key;
            engineRef?.log(
              'INFO',
              'transport',
              mode === 'tcp'
                ? `Connected via Direct MTProto TCP (${detail})`
                : `Connected via WebSocket fallback (${detail})`,
            );
          }
        },
      });

      const base = new BaseTelegramClient({
        apiId,
        apiHash,
        crypto: new RnCryptoProvider(),
        transport,
        storage: new RnSqliteStorage('nekoub_user_session.db'),
        storageOptions: {
          saveInterval: 10_000,
          peers: { cacheSize: 2000, updatesWriteInterval: 60_000 },
          refMessages: { cacheSize: 2000 },
        },
        platform,
        initConnectionOptions: creds.initConnectionOptions,
        disableUpdates: false, // Userbot MUST receive updates!
        updates: { catchUp: false },
        reconnectionStrategy: mobileReconnectionStrategy,
        network: {
          pingInterval: 30_000, // Beats mobile 5G CGNAT idle timeouts reliably
          middlewares: networkMiddlewares.basic({
            floodWaiter: { maxWait: 10_000 },
          }),
        },
      });

      const tg = new TelegramClient({
        client: base,
        disableUpdates: false,
      });

      // Import persisted session string into SQLite session DB if provided
      if (config.sessionString.trim()) {
        await tg.importSession(config.sessionString.trim(), false);
      }

      const adapter = new MtcuteClientAdapter(tg, { isBotClient: false });
      return {
        client: adapter,
        triggerExit: () => platform.triggerExit(),
      };
    },

    async createBotClient(config: NekoConfig) {
      const token = config.botToken.trim();
      if (!token) return null;

      const creds = resolveClientCredentials(config.presetId, config.customApi);
      const apiId = config.apiId > 0 ? config.apiId : creds.apiId;
      const apiHash = config.apiHash.trim() || creds.apiHash;

      const platform = new RnPlatform();
      const base = new BaseTelegramClient({
        apiId,
        apiHash,
        crypto: new RnCryptoProvider(),
        transport: new RnAutoTransport(),
        storage: new RnSqliteStorage('nekoub_bot_session.db'),
        storageOptions: {
          saveInterval: 15_000,
          peers: { cacheSize: 1000, updatesWriteInterval: 60_000 },
          refMessages: { cacheSize: 1000 },
        },
        platform,
        initConnectionOptions: creds.initConnectionOptions,
        disableUpdates: false,
        reconnectionStrategy: mobileReconnectionStrategy,
        network: {
          pingInterval: 30_000,
          middlewares: networkMiddlewares.basic({
            floodWaiter: { maxWait: 10_000 },
          }),
        },
      });

      const tg = new TelegramClient({
        client: base,
        disableUpdates: false,
      });

      await tg.start({ botToken: token });
      const adapter = new MtcuteClientAdapter(tg, { isBotClient: true });
      return {
        client: adapter,
        triggerExit: () => platform.triggerExit(),
      };
    },
  });

  engineRef = engine;
  return engine;
}
