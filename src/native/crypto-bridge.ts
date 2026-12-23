/**
 * Optional native Android crypto accelerator bridge (`NekoCryptoModule`).
 *
 * Uses lazy `require('react-native')` so Vitest / Node / CLI / Web hosts can
 * import this file safely without react-native installed, returning `isAvailable = false`.
 */

declare const require: ((id: string) => unknown) | undefined;

export interface NativeSrpResult {
  A: Uint8Array;
  M1: Uint8Array;
}

export interface INekoCryptoBridge {
  readonly isAvailable: boolean;
  pbkdf2(
    password: Uint8Array,
    salt: Uint8Array,
    iterations: number,
    keyLen: number,
    algo: string,
  ): Promise<Uint8Array>;
  factorizePQ(pq: Uint8Array): Promise<[Uint8Array, Uint8Array]>;
  computeSrpParams(params: {
    password: string;
    salt1: Uint8Array;
    salt2: Uint8Array;
    g: number;
    p: Uint8Array;
    srpB: Uint8Array;
  }): Promise<NativeSrpResult>;
}

interface RawNekoCryptoModule {
  pbkdf2(
    passwordBase64: string,
    saltBase64: string,
    iterations: number,
    keyLen: number,
    algo: string,
  ): Promise<string>;
  factorizePQ(pqBase64: string): Promise<[string, string]>;
  computeSrpParams(
    passwordUtf8: string,
    salt1Base64: string,
    salt2Base64: string,
    gInt: number,
    pBase64: string,
    srpBBase64: string,
  ): Promise<{ a: string; m1: string }>;
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Uint8Array(128).fill(255);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(triple >>> 18) & 63];
    out += B64_CHARS[(triple >>> 12) & 63];
    out += i + 1 < len ? B64_CHARS[(triple >>> 6) & 63] : '=';
    out += i + 2 < len ? B64_CHARS[triple & 63] : '=';
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s]/g, '');
  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;
  const outLen = Math.max(0, (clean.length * 3) / 4 - pad);
  const out = new Uint8Array(outLen);
  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_LOOKUP[clean.charCodeAt(i)] ?? 0;
    const c1 = B64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0;
    const c2 = clean[i + 2] === '=' ? 0 : (B64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0);
    const c3 = clean[i + 3] === '=' ? 0 : (B64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0);
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < outLen) out[outIdx++] = (triple >>> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triple >>> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triple & 0xff;
  }
  return out;
}

function getNativeCryptoModule(): RawNekoCryptoModule | null {
  try {
    if (typeof require !== 'function') return null;
    const rn = require('react-native') as {
      NativeModules?: Record<string, unknown>;
      Platform?: { OS?: string };
    };
    if (rn?.Platform?.OS !== 'android') return null;
    const mod = rn?.NativeModules?.NekoCryptoModule as RawNekoCryptoModule | undefined;
    return mod ?? null;
  } catch {
    return null;
  }
}

let cachedBridge: INekoCryptoBridge | null = null;

export function getNativeCryptoBridge(): INekoCryptoBridge {
  if (cachedBridge) return cachedBridge;
  const nativeMod = getNativeCryptoModule();

  cachedBridge = {
    get isAvailable(): boolean {
      return nativeMod !== null;
    },

    async pbkdf2(
      password: Uint8Array,
      salt: Uint8Array,
      iterations: number,
      keyLen: number,
      algo: string,
    ): Promise<Uint8Array> {
      if (!nativeMod) {
        throw new Error('NekoCryptoModule is unavailable');
      }
      const resB64 = await nativeMod.pbkdf2(
        bytesToBase64(password),
        bytesToBase64(salt),
        iterations,
        keyLen,
        algo,
      );
      return base64ToBytes(resB64);
    },

    async factorizePQ(pq: Uint8Array): Promise<[Uint8Array, Uint8Array]> {
      if (!nativeMod) {
        throw new Error('NekoCryptoModule is unavailable');
      }
      const [pB64, qB64] = await nativeMod.factorizePQ(bytesToBase64(pq));
      return [base64ToBytes(pB64), base64ToBytes(qB64)];
    },

    async computeSrpParams(params: {
      password: string;
      salt1: Uint8Array;
      salt2: Uint8Array;
      g: number;
      p: Uint8Array;
      srpB: Uint8Array;
    }): Promise<NativeSrpResult> {
      if (!nativeMod) {
        throw new Error('NekoCryptoModule is unavailable');
      }
      const res = await nativeMod.computeSrpParams(
        params.password,
        bytesToBase64(params.salt1),
        bytesToBase64(params.salt2),
        params.g,
        bytesToBase64(params.p),
        bytesToBase64(params.srpB),
      );
      return {
        A: base64ToBytes(res.a),
        M1: base64ToBytes(res.m1),
      };
    },
  };

  return cachedBridge;
}
