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

    const nextBlock = (): void => {
      // encryptBlock mutates its input buffer in place, so copy counter first
      blockInput.set(counter);
      keystream.set(aesUnsafe.encryptBlock(encKey, blockInput));
      for (let c = 15; c >= 0; c--) {
        const next = (counter[c] + 1) & 0xff;
        counter[c] = next;
        if (next !== 0) break;
      }
      ksPos = 0;
    };

    return {
      process(data: Uint8Array): Uint8Array {
        const len = data.length;
        const out = new Uint8Array(len);
        let i = 0;

        // Finish any partial keystream block remaining from a previous odd-sized call
        while (i < len && ksPos < 16) {
          out[i] = data[i] ^ keystream[ksPos++];
          i++;
        }

        // Fast path: full 16-byte blocks with zero per-byte branch checks
        const fullEnd = len - 15;
        while (i < fullEnd) {
          nextBlock();
          out[i] = data[i] ^ keystream[0];
          out[i + 1] = data[i + 1] ^ keystream[1];
          out[i + 2] = data[i + 2] ^ keystream[2];
          out[i + 3] = data[i + 3] ^ keystream[3];
          out[i + 4] = data[i + 4] ^ keystream[4];
          out[i + 5] = data[i + 5] ^ keystream[5];
          out[i + 6] = data[i + 6] ^ keystream[6];
          out[i + 7] = data[i + 7] ^ keystream[7];
          out[i + 8] = data[i + 8] ^ keystream[8];
          out[i + 9] = data[i + 9] ^ keystream[9];
          out[i + 10] = data[i + 10] ^ keystream[10];
          out[i + 11] = data[i + 11] ^ keystream[11];
          out[i + 12] = data[i + 12] ^ keystream[12];
          out[i + 13] = data[i + 13] ^ keystream[13];
          out[i + 14] = data[i + 14] ^ keystream[14];
          out[i + 15] = data[i + 15] ^ keystream[15];
          i += 16;
          ksPos = 16;
        }

        // Trailing partial block (< 16 bytes)
        if (i < len) {
          nextBlock();
          while (i < len) {
            out[i] = data[i] ^ keystream[ksPos++];
            i++;
          }
        }

        return out;
      },
    };
  }

  /**
   * MTProto AES-256-IGE built over single-block AES-256-ECB.
   * iv = iv1 (16B previous ciphertext y_{i-1}) || iv2 (16B previous plaintext x_{i-1}).
   * Lazily expands only the encryption or decryption key schedule (halving per-packet
   * key expansion cost on Hermes) and performs zero per-block subarray allocations.
   */
  createAesIge(key: Uint8Array, iv: Uint8Array): IEncryptionScheme {
    const keyCopy = new Uint8Array(key);
    let encKey: Uint32Array | null = null;
    let decKey: Uint32Array | null = null;
    const initIv1 = iv.slice(0, 16);
    const initIv2 = iv.slice(16, 32);

    return {
      encrypt(data: Uint8Array): Uint8Array {
        const len = data.length;
        if (len % 16 !== 0) {
          throw new Error(`AES-IGE encrypt input length (${len}) must be a multiple of 16`);
        }
        if (!encKey) encKey = aesUnsafe.expandKeyLE(keyCopy);
        const out = new Uint8Array(len);
        const iv1 = new Uint8Array(initIv1);
        const iv2 = new Uint8Array(initIv2);
        const tmp = new Uint8Array(16);

        for (let i = 0; i < len; i += 16) {
          for (let j = 0; j < 16; j++) tmp[j] = data[i + j] ^ iv1[j];
          const y = aesUnsafe.encryptBlock(encKey, tmp);
          for (let j = 0; j < 16; j++) {
            const c = y[j] ^ iv2[j];
            out[i + j] = c;
            iv2[j] = data[i + j];
            iv1[j] = c;
          }
        }
        return out;
      },

      decrypt(data: Uint8Array): Uint8Array {
        const len = data.length;
        if (len % 16 !== 0) {
          throw new Error(`AES-IGE decrypt input length (${len}) must be a multiple of 16`);
        }
        if (!decKey) decKey = aesUnsafe.expandKeyDecLE(keyCopy);
        const out = new Uint8Array(len);
        const iv1 = new Uint8Array(initIv1);
        const iv2 = new Uint8Array(initIv2);
        const tmp = new Uint8Array(16);

        for (let i = 0; i < len; i += 16) {
          for (let j = 0; j < 16; j++) tmp[j] = data[i + j] ^ iv2[j];
          const x = aesUnsafe.decryptBlock(decKey, tmp);
          for (let j = 0; j < 16; j++) {
            const p = x[j] ^ iv1[j];
            out[i + j] = p;
            iv1[j] = data[i + j];
            iv2[j] = p;
          }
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
