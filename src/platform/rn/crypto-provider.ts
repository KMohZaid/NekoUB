import {
  factorizePQSync,
  type IAesCtr,
  type ICryptoProvider,
  type IEncryptionScheme,
} from '@mtcute/core/utils.js';
import type { tl } from '@mtcute/core';
import { unsafe as aesUnsafe } from '@noble/ciphers/aes.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { gzip as pakoGzip, inflate as pakoInflate, ungzip as pakoUngzip } from 'pako';
import { getNativeCryptoBridge, type INekoCryptoBridge } from '../../native/crypto-bridge';

const HASH_ALGORITHMS = {
  sha1,
  sha256,
  sha512,
} as const;

type SupportedHashAlgo = keyof typeof HASH_ALGORITHMS;

/**
 * React Native / Hermes-compatible MTProto ICryptoProvider (zero WASM, zero C++ NDK).
 *
 * Uses audited pure-TS primitives (@noble/ciphers, @noble/hashes, pako) and
 * globalThis.crypto.getRandomValues (backed by Android SecureRandom via polyfills.ts).
 *
 * - AES-256-IGE and stateful 128-bit big-endian streaming AES-256-CTR are
 *   bit-for-bit verified against @mtcute/wasm.
 * - PBKDF2 uses pbkdf2Async so 100,000-iteration 2FA SRP derivation yields to the
 *   JS event loop instead of freezing the React Native UI thread.
 */
export class RnCryptoProvider implements ICryptoProvider {
  private readonly nativeCrypto: INekoCryptoBridge;

  constructor(nativeCrypto?: INekoCryptoBridge) {
    this.nativeCrypto = nativeCrypto ?? getNativeCryptoBridge();
  }

  sha1(data: Uint8Array): Uint8Array {
    return sha1(data);
  }

  sha256(data: Uint8Array): Uint8Array {
    return sha256(data);
  }

  randomBytes(size: number): Uint8Array {
    const buf = new Uint8Array(size);
    this.randomFill(buf);
    return buf;
  }

  factorizePQ(pq: Uint8Array): [Uint8Array, Uint8Array] | Promise<[Uint8Array, Uint8Array]> {
    if (this.nativeCrypto.isAvailable) {
      return this.nativeCrypto.factorizePQ(pq).catch(() => factorizePQSync(this, pq));
    }
    return factorizePQSync(this, pq);
  }

  async pbkdf2(
    password: Uint8Array,
    salt: Uint8Array,
    iterations: number,
    keylen = 64,
    algo = 'sha512',
  ): Promise<Uint8Array> {
    if (this.nativeCrypto.isAvailable) {
      try {
        return await this.nativeCrypto.pbkdf2(password, salt, iterations, keylen, algo);
      } catch {
        // Fall back to pure-JS implementation on unexpected native error
      }
    }
    const key = algo.toLowerCase() as SupportedHashAlgo;
    const hashFn = HASH_ALGORITHMS[key] ?? sha512;
    return pbkdf2Async(hashFn, password, salt, {
      c: iterations,
      dkLen: keylen,
    });
  }

  /**
   * Native Android BoringSSL-accelerated Telegram 2FA SRP derivation.
   * Returns `null` when unavailable or for unsupported KDF algorithms so
   * `@mtcute/core` seamlessly falls back to its built-in JS derivation.
   */
  async computeSrpParamsNative(
    request: tl.account.RawPassword,
    password: string,
  ): Promise<tl.RawInputCheckPasswordSRP | null> {
    if (!this.nativeCrypto.isAvailable) return null;
    const algo = request.currentAlgo;
    if (
      !algo ||
      algo._ !== 'passwordKdfAlgoSHA256SHA256PBKDF2HMACSHA512iter100000SHA256ModPow' ||
      !request.srpB ||
      !request.srpId
    ) {
      return null;
    }

    const res = await this.nativeCrypto.computeSrpParams({
      password,
      salt1: algo.salt1,
      salt2: algo.salt2,
      g: algo.g,
      p: algo.p,
      srpB: request.srpB,
    });

    return {
      _: 'inputCheckPasswordSRP',
      srpId: request.srpId,
      A: res.A,
      M1: res.M1,
    };
  }

  hmacSha256(data: Uint8Array, key: Uint8Array): Uint8Array {
    return hmac(sha256, key, data);
  }

  /**
   * Stateful streaming AES-256-CTR with 128-bit big-endian counter increment.
   * ObfuscatedPacketCodec calls .process() with arbitrary chunk sizes; counter and
   * keystream offset MUST persist across calls.
   */
  createAesCtr(key: Uint8Array, iv: Uint8Array, _encrypt: boolean): IAesCtr {
    const encKey = aesUnsafe.expandKeyLE(key);
    const counter = new Uint8Array(16);
    counter.set(iv.subarray(0, 16));
    const keystream = new Uint8Array(16);
    const blockInput = new Uint8Array(16);
    let ksPos = 16;

    const incrementCounter = (): void => {
      for (let i = 15; i >= 0; i--) {
        counter[i] = (counter[i] + 1) & 0xff;
        if (counter[i] !== 0) break;
      }
    };

    return {
      process(data: Uint8Array): Uint8Array {
        const out = new Uint8Array(data.length);
        for (let i = 0; i < data.length; i++) {
          if (ksPos === 16) {
            // encryptBlock mutates its input buffer in place, so always copy counter first
            blockInput.set(counter);
            keystream.set(aesUnsafe.encryptBlock(encKey, blockInput));
            incrementCounter();
            ksPos = 0;
          }
          out[i] = data[i] ^ keystream[ksPos++];
        }
        return out;
      },
    };
  }

  /**
   * MTProto AES-256-IGE built over single-block AES-256-ECB.
   * iv = iv1 (16B previous ciphertext y_{i-1}) || iv2 (16B previous plaintext x_{i-1}).
   */
  createAesIge(key: Uint8Array, iv: Uint8Array): IEncryptionScheme {
    const encKey = aesUnsafe.expandKeyLE(key);
    const decKey = aesUnsafe.expandKeyDecLE(key);
    const initIv1 = iv.slice(0, 16);
    const initIv2 = iv.slice(16, 32);

    return {
      encrypt(data: Uint8Array): Uint8Array {
        if (data.length % 16 !== 0) {
          throw new Error(`AES-IGE encrypt input length (${data.length}) must be a multiple of 16`);
        }
        const out = new Uint8Array(data.length);
        const iv1 = new Uint8Array(initIv1);
        const iv2 = new Uint8Array(initIv2);
        const tmp = new Uint8Array(16);

        for (let i = 0; i < data.length; i += 16) {
          const x = data.subarray(i, i + 16);
          for (let j = 0; j < 16; j++) tmp[j] = x[j] ^ iv1[j];
          const y = aesUnsafe.encryptBlock(encKey, tmp);
          for (let j = 0; j < 16; j++) out[i + j] = y[j] ^ iv2[j];
          iv2.set(x);
          iv1.set(out.subarray(i, i + 16));
        }
        return out;
      },

      decrypt(data: Uint8Array): Uint8Array {
        if (data.length % 16 !== 0) {
          throw new Error(`AES-IGE decrypt input length (${data.length}) must be a multiple of 16`);
        }
        const out = new Uint8Array(data.length);
        const iv1 = new Uint8Array(initIv1);
        const iv2 = new Uint8Array(initIv2);
        const tmp = new Uint8Array(16);

        for (let i = 0; i < data.length; i += 16) {
          const y = data.subarray(i, i + 16);
          for (let j = 0; j < 16; j++) tmp[j] = y[j] ^ iv2[j];
          const x = aesUnsafe.decryptBlock(decKey, tmp);
          for (let j = 0; j < 16; j++) out[i + j] = x[j] ^ iv1[j];
          iv1.set(y);
          iv2.set(out.subarray(i, i + 16));
        }
        return out;
      },
    };
  }

  gzip(data: Uint8Array, maxSize: number): Uint8Array | null {
    const compressed = pakoGzip(data);
    return compressed.length <= maxSize ? compressed : null;
  }

  gunzip(data: Uint8Array): Uint8Array {
    return pakoUngzip(data);
  }

  inflate(data: Uint8Array, maxSize: number): Uint8Array {
    const inflated = pakoInflate(data);
    if (inflated.length > maxSize) {
      throw new Error(`Inflated payload (${inflated.length} bytes) exceeds maxSize (${maxSize})`);
    }
    return inflated;
  }

  randomFill(buf: Uint8Array): void {
    const cryptoObj = globalThis.crypto;
    if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
      throw new Error('crypto.getRandomValues is unavailable; ensure polyfills.ts is loaded first');
    }
    for (let i = 0; i < buf.length; i += 65536) {
      cryptoObj.getRandomValues(buf.subarray(i, i + 65536));
    }
  }
}
