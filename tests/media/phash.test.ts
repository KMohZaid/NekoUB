import { describe, expect, it, vi } from 'vitest';
import type { INekoMediaBridge } from '../../src/native/types';
import {
  computeImagePhash64,
  computePhash64FromGrayscale32x32,
  hammingDistance64,
  isPhashMatch,
  normalizePhash64Hex,
  phashHexToBigInt,
  sha256Hex,
} from '../../src/utils/phash';

function makeGradientGrid(
  fn: (x: number, y: number) => number,
): Uint8Array {
  const out = new Uint8Array(32 * 32);
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      out[y * 32 + x] = Math.max(0, Math.min(255, Math.round(fn(x, y))));
    }
  }
  return out;
}

describe('phash64 & sha256 utilities', () => {
  it('throws on wrong pixel count', () => {
    expect(() => computePhash64FromGrayscale32x32(new Uint8Array(100))).toThrow(
      RangeError,
    );
  });

  it('produces identical 16-char hex hashes for identical 32x32 images', () => {
    const grid = makeGradientGrid(
      (x, y) => 128 + 60 * Math.sin(x / 4) + 50 * Math.cos(y / 5),
    );
    const h1 = computePhash64FromGrayscale32x32(grid);
    const h2 = computePhash64FromGrayscale32x32(new Uint8Array(grid));
    expect(h1).toMatch(/^[0-9a-f]{16}$/);
    expect(h1).toBe(h2);
    expect(hammingDistance64(h1, h2)).toBe(0);
    expect(isPhashMatch(h1, h2)).toBe(true);
  });

  it('keeps Hamming distance <= 4 under mild brightness shift / compression noise', () => {
    const base = makeGradientGrid(
      (x, y) =>
        120 +
        70 * Math.sin((x + 1) * 0.25) * Math.cos((y + 2) * 0.22) +
        (x * 2 + y),
    );
    const noisy = makeGradientGrid((x, y) => {
      const orig = base[y * 32 + x];
      const jitter = ((x * 7 + y * 13) % 5) - 2;
      return orig + 6 + jitter;
    });

    const hBase = computePhash64FromGrayscale32x32(base);
    const hNoisy = computePhash64FromGrayscale32x32(noisy);
    const dist = hammingDistance64(hBase, hNoisy);
    expect(dist).toBeLessThanOrEqual(4);
    expect(isPhashMatch(hBase, hNoisy, 4)).toBe(true);
  });

  it('separates structurally different images with high Hamming distance', () => {
    const horizontal = makeGradientGrid((x, y) =>
      y < 16 ? 240 - x * 3 : 20 + x * 3,
    );
    const vertical = makeGradientGrid((x, y) =>
      x < 16 ? 15 + y * 4 : 245 - y * 4,
    );

    const h1 = computePhash64FromGrayscale32x32(horizontal);
    const h2 = computePhash64FromGrayscale32x32(vertical);
    expect(hammingDistance64(h1, h2)).toBeGreaterThan(10);
    expect(isPhashMatch(h1, h2, 4)).toBe(false);
  });

  it('computes exact Hamming distances across all 64 bits (hex and BigInt)', () => {
    expect(hammingDistance64('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hammingDistance64('0000000000000000', '000000000000000f')).toBe(4);
    expect(hammingDistance64(0x123456789abcdef0n, 0x123456789abcdef1n)).toBe(1);
    expect(normalizePhash64Hex('abc')).toBe('0000000000000abc');
    expect(phashHexToBigInt('00000000000000ff')).toBe(255n);
  });

  it('computes exact SHA-256 hex digest (NIST test vector)', () => {
    const bytes = new TextEncoder().encode('abc');
    expect(sha256Hex(bytes)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('uses native computePhash64 first and falls back to extractGrayscale32x32', async () => {
    const grid = Array.from(makeGradientGrid((x, y) => (x * 8 + y * 4) % 256));
    const expected = computePhash64FromGrayscale32x32(grid);

    const nativeFast = {
      isAvailable: true,
      computePhash64: vi.fn().mockResolvedValue('ABCDEF0123456789'),
      extractGrayscale32x32: vi.fn(),
    } as unknown as INekoMediaBridge;

    expect(await computeImagePhash64(nativeFast, '/tmp/a.webp')).toBe(
      'abcdef0123456789',
    );
    expect(nativeFast.extractGrayscale32x32).not.toHaveBeenCalled();

    const nativeFallback = {
      isAvailable: true,
      computePhash64: vi.fn().mockRejectedValue(new Error('not implemented')),
      extractGrayscale32x32: vi.fn().mockResolvedValue(grid),
    } as unknown as INekoMediaBridge;

    expect(await computeImagePhash64(nativeFallback, '/tmp/b.webp')).toBe(
      expected,
    );
  });
});
