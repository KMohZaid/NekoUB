import {
  MemoryStorage,
  SentCode,
  networkMiddlewares,
  type ICorePlatform,
  type ITelegramStorageProvider,
  type TelegramTransport,
  type tl,
} from '@mtcute/core';
import type { ICryptoProvider } from '@mtcute/core/utils.js';
import { BaseTelegramClient, TelegramClient } from '@mtcute/core/client.js';
import {
  RnCryptoProvider,
  RnPlatform,
  RnWebSocketTransport,
} from '../platform/rn';
import { mapMtcuteUserToProfile } from './client-adapter';
import { isSrpIdInvalidError } from './error-utils';
import type {
  AuthPasswordInfo,
  AuthSentCodeInfo,
  INekoAuthClient,
  ResolvedCredentials,
  TelegramUserProfile,
} from './types';

export interface AuthClientRuntimeDeps {
  crypto?: ICryptoProvider;
  transport?: TelegramTransport;
  platform?: ICorePlatform;
  storage?: ITelegramStorageProvider;
}

/**
 * ChikaTG-style interactive MTProto authentication client:
 *  - Phone -> OTP (`sendCode` / `resendCode` / `signIn`)
 *  - QR login (`signInQr`)
 *  - 2FA password (`account.getPassword` fetching `hint` + caching `passwordObj` +
 *    automatic 1-shot `SRP_ID_INVALID` refresh retry)
 *  - Session string export for persistent SecureStore storage
 */
export class MtcuteAuthClient implements INekoAuthClient {
  private readonly client: TelegramClient;
  private cachedPasswordInfo: AuthPasswordInfo | null = null;

  constructor(creds: ResolvedCredentials, deps: AuthClientRuntimeDeps = {}) {
    const cryptoProvider = deps.crypto ?? new RnCryptoProvider();
    const base = new BaseTelegramClient({
      apiId: creds.apiId,
      apiHash: creds.apiHash,
      crypto: cryptoProvider,
      transport: deps.transport ?? new RnWebSocketTransport(),
      platform: deps.platform ?? new RnPlatform(),
      storage: deps.storage ?? new MemoryStorage(),
      initConnectionOptions: creds.initConnectionOptions,
      disableUpdates: true, // Updates stay disabled during login (QR still works via onServerUpdate)
      network: {
        middlewares: networkMiddlewares.basic({
          floodWaiter: { maxWait: 0 },
        }),
      },
    });

    // Accelerate Telegram 2FA SRP derivation (100k PBKDF2-SHA512 + 3x 2048-bit modPow)
    // using Android native BoringSSL when available (~150ms vs ~90s in Hermes JS).
    const maybeNativeSrp = cryptoProvider as ICryptoProvider & {
      computeSrpParamsNative?: (
        request: tl.account.RawPassword,
        password: string,
      ) => Promise<tl.RawInputCheckPasswordSRP | null>;
    };
    if (typeof maybeNativeSrp.computeSrpParamsNative === 'function') {
      const originalComputeSrp = base.computeSrpParams.bind(base);
      base.computeSrpParams = async (request, password) => {
        try {
          const nativeRes = await maybeNativeSrp.computeSrpParamsNative!(request, password);
          if (nativeRes) return nativeRes;
        } catch {
          // Fall back cleanly to @mtcute/core JS SRP derivation
        }
        return originalComputeSrp(request, password);
      };
    }

    this.client = new TelegramClient({
      client: base,
      disableUpdates: true,
    });
  }

  async connect(): Promise<void> {
    await this.client.connect();
  }

  async disconnect(): Promise<void> {
    await this.client.disconnect();
  }

  async destroy(): Promise<void> {
    this.cachedPasswordInfo = null;
    await this.client.destroy();
  }

  async sendCode(
    phone: string,
    abortSignal?: AbortSignal,
  ): Promise<
    | { kind: 'code'; sentCode: AuthSentCodeInfo }
    | { kind: 'authorized'; user: TelegramUserProfile }
  > {
    const digits = phone.replace(/\D/g, '');
    const normalized = `+${digits}`;
    const res = await this.client.sendCode({
      phone: normalized,
      abortSignal,
    });

    if (res instanceof SentCode) {
      return {
        kind: 'code',
        sentCode: {
          phone: normalized,
          phoneCodeHash: res.phoneCodeHash,
          type: res.type,
          length: res.length,
          timeout: res.timeout,
          nextType: res.nextType,
          beginning: res.beginning ?? null,
        },
      };
    }

    const dcId = await this.client.getPrimaryDcId().catch(() => 2);
    return {
      kind: 'authorized',
      user: mapMtcuteUserToProfile(res, dcId),
    };
  }

  async resendCode(
    phone: string,
    phoneCodeHash: string,
    abortSignal?: AbortSignal,
  ): Promise<AuthSentCodeInfo> {
    const digits = phone.replace(/\D/g, '');
    const normalized = `+${digits}`;
    const res = await this.client.resendCode({
      phone: normalized,
      phoneCodeHash,
      abortSignal,
    });

    return {
      phone: normalized,
      phoneCodeHash: res.phoneCodeHash,
      type: res.type,
      length: res.length,
      timeout: res.timeout,
      nextType: res.nextType,
      beginning: res.beginning ?? null,
    };
  }

  async signIn(params: {
    phone: string;
    phoneCodeHash: string;
    phoneCode: string;
    abortSignal?: AbortSignal;
  }): Promise<TelegramUserProfile> {
    const user = await this.client.signIn({
      phone: params.phone,
      phoneCodeHash: params.phoneCodeHash,
      phoneCode: params.phoneCode.trim(),
      abortSignal: params.abortSignal,
    });
    const dcId = await this.client.getPrimaryDcId().catch(() => 2);
    return mapMtcuteUserToProfile(user, dcId);
  }

  async signInQr(params: {
    onUrlUpdated: (url: string, expires: Date) => void;
    onQrScanned?: () => void;
    abortSignal?: AbortSignal;
  }): Promise<TelegramUserProfile> {
    const user = await this.client.signInQr({
      onUrlUpdated: params.onUrlUpdated,
      onQrScanned: params.onQrScanned,
      abortSignal: params.abortSignal,
    });
    const dcId = await this.client.getPrimaryDcId().catch(() => 2);
    return mapMtcuteUserToProfile(user, dcId);
  }

  /**
   * Explicitly calls `account.getPassword` to surface the 2FA password hint
   * (`res.hint`) and cache the SRP state (`passwordObj`) for `checkPassword`.
   */
  async getPasswordInfo(abortSignal?: AbortSignal): Promise<AuthPasswordInfo> {
    const res = await this.client.call(
      { _: 'account.getPassword' },
      { abortSignal },
    );
    const hint = res.hint?.trim() || null;
    const info: AuthPasswordInfo = {
      hasPassword: Boolean(res.hasPassword),
      hint,
      srpId: res.srpId,
      raw: res,
    };
    this.cachedPasswordInfo = info;
    return info;
  }

  /**
   * Submits 2FA cloud password using cached `passwordObj`, with automatic 1-shot
   * refresh & retry if Telegram returns `SRP_ID_INVALID`.
   */
  async checkPassword(
    password: string,
    passwordInfo?: AuthPasswordInfo | null,
    abortSignal?: AbortSignal,
  ): Promise<TelegramUserProfile> {
    const activeInfo = passwordInfo ?? this.cachedPasswordInfo;
    try {
      const user = await this.client.checkPassword(
        activeInfo?.raw
          ? { password, passwordObj: activeInfo.raw, abortSignal }
          : { password, abortSignal },
      );
      const dcId = await this.client.getPrimaryDcId().catch(() => 2);
      return mapMtcuteUserToProfile(user, dcId);
    } catch (err) {
      if (isSrpIdInvalidError(err)) {
        const fresh = await this.getPasswordInfo(abortSignal);
        const user = await this.client.checkPassword(
          fresh.raw
            ? { password, passwordObj: fresh.raw, abortSignal }
            : { password, abortSignal },
        );
        const dcId = await this.client.getPrimaryDcId().catch(() => 2);
        return mapMtcuteUserToProfile(user, dcId);
      }
      throw err;
    }
  }

  async exportSession(): Promise<string> {
    return this.client.exportSession();
  }

  async getMe(): Promise<TelegramUserProfile> {
    const [user, dcId] = await Promise.all([
      this.client.getMe(),
      this.client.getPrimaryDcId().catch(() => 2),
    ]);
    return mapMtcuteUserToProfile(user, dcId);
  }
}

/** Create an ephemeral RN MTProto auth client for the Login Wizard. */
export function createAuthClient(
  creds: ResolvedCredentials,
  deps?: AuthClientRuntimeDeps,
): INekoAuthClient {
  return new MtcuteAuthClient(creds, deps);
}

/**
 * Validate a pasted `@mtcute/core` v3 session string against Telegram and
 * return the authorized user profile.
 */
export async function importSessionString(
  creds: ResolvedCredentials,
  sessionString: string,
  deps: AuthClientRuntimeDeps = {},
): Promise<TelegramUserProfile> {
  const trimmed = sessionString.trim();
  if (!trimmed) {
    throw new Error('Please paste a valid session string.');
  }
  const base = new BaseTelegramClient({
    apiId: creds.apiId,
    apiHash: creds.apiHash,
    crypto: deps.crypto ?? new RnCryptoProvider(),
    transport: deps.transport ?? new RnWebSocketTransport(),
    platform: deps.platform ?? new RnPlatform(),
    storage: deps.storage ?? new MemoryStorage(),
    initConnectionOptions: creds.initConnectionOptions,
    disableUpdates: true,
  });
  const client = new TelegramClient({ client: base, disableUpdates: true });
  try {
    await client.importSession(trimmed, true);
    await client.connect();
    const [user, dcId] = await Promise.all([
      client.getMe(),
      client.getPrimaryDcId().catch(() => 2),
    ]);
    return mapMtcuteUserToProfile(user, dcId);
  } finally {
    await client.destroy().catch(() => {});
  }
}
