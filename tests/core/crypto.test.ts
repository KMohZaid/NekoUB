import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RnCryptoProvider } from '../../src/platform/rn/crypto-provider';

function openSslAesEcbBlock(key: Uint8Array, block: Uint8Array, encrypt: boolean): Uint8Array {
  const c = encrypt
    ? crypto.createCipheriv('aes-256-ecb', key, null)
    : crypto.createDecipheriv('aes-256-ecb', key, null);
  c.setAutoPadding(false);
  return new Uint8Array(Buffer.concat([c.update(block), c.final()]));
}

function openSslRefIgeEncrypt(data: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  let iv1 = iv.slice(0, 16);
  let iv2 = iv.slice(16, 32);
  const tmp = new Uint8Array(16);
  for (let i = 0; i < data.length; i += 16) {
    const x = data.subarray(i, i + 16);
    for (let j = 0; j < 16; j++) tmp[j] = x[j] ^ iv1[j];
    const y = openSslAesEcbBlock(key, tmp, true);
    for (let j = 0; j < 16; j++) out[i + j] = y[j] ^ iv2[j];
    iv1 = out.subarray(i, i + 16);
    iv2 = x;
  }
  return out;
}

describe('RnCryptoProvider', () => {
  const provider = new RnCryptoProvider();

  it('matches OpenSSL AES-256-IGE encryption and decrypts cleanly', () => {
    const key = new Uint8Array(crypto.randomBytes(32));
    const iv = new Uint8Array(crypto.randomBytes(32));
    const plain = new Uint8Array(crypto.randomBytes(80)); // 5 blocks

    const ige = provider.createAesIge(key, iv);
    const encrypted = ige.encrypt(plain);
    const expected = openSslRefIgeEncrypt(plain, key, iv);

    expect(Buffer.from(encrypted).equals(Buffer.from(expected))).toBe(true);

    const decrypted = ige.decrypt(encrypted);
    expect(Buffer.from(decrypted).equals(Buffer.from(plain))).toBe(true);
  });

  it('rejects non-16-byte-aligned inputs in AES-256-IGE', () => {
    const ige = provider.createAesIge(new Uint8Array(32), new Uint8Array(32));
    expect(() => ige.encrypt(new Uint8Array(15))).toThrow();
    expect(() => ige.decrypt(new Uint8Array(17))).toThrow();
  });

  it('matches OpenSSL stateful streaming AES-256-CTR across odd boundaries and 128-bit wrap', () => {
    const key = new Uint8Array(crypto.randomBytes(32));
    const iv = new Uint8Array(16).fill(0xff);
    iv[15] = 0xfe; // triggers carry across all 16 bytes on block 2

    const chunks = [
      new Uint8Array(crypto.randomBytes(7)),
      new Uint8Array(crypto.randomBytes(29)),
      new Uint8Array(crypto.randomBytes(33)),
      new Uint8Array(crypto.randomBytes(1)),
    ];

    const rnCtr = provider.createAesCtr(key, iv, true);
    const sslCtr = crypto.createCipheriv('aes-256-ctr', key, iv);

    for (const chunk of chunks) {
      const actual = rnCtr.process(chunk);
      const expected = new Uint8Array(sslCtr.update(chunk));
      expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true);
    }

    // Decrypting the ciphertext stream with a fresh CTR instance restores original plaintext
    const encStream = provider.createAesCtr(key, iv, true);
    const decStream = provider.createAesCtr(key, iv, false);
    for (const chunk of chunks) {
      const restored = decStream.process(encStream.process(chunk));
      expect(Buffer.from(restored).equals(Buffer.from(chunk))).toBe(true);
    }
  });

  it('computes SHA-1, SHA-256, HMAC-SHA256, and async PBKDF2-SHA512 accurately', async () => {
    const msg = new TextEncoder().encode('nekoub-mtproto-test');
    const key = new TextEncoder().encode('secret-key');

    expect(Buffer.from(provider.sha1(msg)).toString('hex')).toBe(
      crypto.createHash('sha1').update(msg).digest('hex'),
    );
    expect(Buffer.from(provider.sha256(msg)).toString('hex')).toBe(
      crypto.createHash('sha256').update(msg).digest('hex'),
    );
    expect(Buffer.from(provider.hmacSha256(msg, key)).toString('hex')).toBe(
      crypto.createHmac('sha256', key).update(msg).digest('hex'),
    );

    const derived = await provider.pbkdf2(msg, key, 1000, 64, 'sha512');
    const expectedPbkdf2 = crypto.pbkdf2Sync(msg, key, 1000, 64, 'sha512');
    expect(Buffer.from(derived).equals(expectedPbkdf2)).toBe(true);
  });

  it('compresses and decompresses gzip/inflate while respecting maxSize', () => {
    const sample = new TextEncoder().encode('hello nekoub '.repeat(60));
    const gz = provider.gzip(sample, 1000);
    expect(gz).not.toBeNull();
    expect(Buffer.from(provider.gunzip(gz!)).equals(Buffer.from(sample))).toBe(true);

    // Too small maxSize returns null
    expect(provider.gzip(sample, 5)).toBeNull();

    // Inflate throws when output exceeds maxSize
    expect(() => provider.inflate(gz!, 10)).toThrow();
    expect(Buffer.from(provider.inflate(gz!, 2000)).equals(Buffer.from(sample))).toBe(true);
  });

  it('fills random bytes via crypto.getRandomValues', () => {
    const bytes = provider.randomBytes(64);
    expect(bytes.length).toBe(64);
    expect(bytes.some((b) => b !== 0)).toBe(true);
  });
});
