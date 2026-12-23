/**
 * Perceptual image hashing (64-bit 32x32 separable 2D-DCT pHash) and SHA-256 helpers
 * for sticker duplicate detection — exact port of NekoUB's `plugins/sticker.py`.
 *
 * Pure TypeScript — zero React Native / Node-only imports.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { INekoMediaBridge } from '../native/types';

export const PHASH_DCT_SIZE = 32;
export const PHASH_LOW_FREQ_SIZE = 8;
export const DEFAULT_PHASH_MAX_HAMMING = 4;

/**
 * Precomputed 8 x 32 cosine table for separable 2D-DCT.
 * Matches `plugins/sticker.py`:
 *   cos((2 * i + 1) * k * pi / (2 * 32)) for k in 0..7, i in 0..31
 */
const DCT_COS: ReadonlyArray<Float64Array> = Array.from(
  { length: PHASH_LOW_FREQ_SIZE },
  (_, k) => {
    const row = new Float64Array(PHASH_DCT_SIZE);
    for (let i = 0; i < PHASH_DCT_SIZE; i++) {
      row[i] = Math.cos(((2 * i + 1) * k * Math.PI) / (2 * PHASH_DCT_SIZE));
    }
    return row;
  },
);

/**
 * Compute a 64-bit perceptual hash (16-char lowercase hex) from a row-major
 * 32x32 (1024-element) EXIF-transposed grayscale luma array (values 0..255).
 *
 * Matches `plugins/sticker.py::_media_fingerprint` bit-for-bit.
 */
export function computePhash64FromGrayscale32x32(
  pixels: ArrayLike<number>,
): string {
  const expected = PHASH_DCT_SIZE * PHASH_DCT_SIZE;
  if (pixels.length !== expected) {
    throw new RangeError(
      `Expected ${expected} grayscale pixels (32x32), got ${pixels.length}`,
    );
  }

  // Pass 1: 1D horizontal DCT across each of the 32 rows (keeping u = 0..7).
  const rowSums = new Float64Array(PHASH_DCT_SIZE * PHASH_LOW_FREQ_SIZE);
  for (let y = 0; y < PHASH_DCT_SIZE; y++) {
    const rowOffset = y * PHASH_DCT_SIZE;
    const sumOffset = y * PHASH_LOW_FREQ_SIZE;
    for (let u = 0; u < PHASH_LOW_FREQ_SIZE; u++) {
      const cosU = DCT_COS[u];
      let sum = 0;
      for (let x = 0; x < PHASH_DCT_SIZE; x++) {
        sum += pixels[rowOffset + x] * cosU[x];
      }
      rowSums[sumOffset + u] = sum;
    }
  }

  // Pass 2: 1D vertical DCT across v = 0..7 (outer v, inner u — matches Python).
  const coeffs = new Float64Array(PHASH_LOW_FREQ_SIZE * PHASH_LOW_FREQ_SIZE);
  for (let v = 0; v < PHASH_LOW_FREQ_SIZE; v++) {
    const cosV = DCT_COS[v];
    const coeffRowOffset = v * PHASH_LOW_FREQ_SIZE;
    for (let u = 0; u < PHASH_LOW_FREQ_SIZE; u++) {
      let sum = 0;
      for (let y = 0; y < PHASH_DCT_SIZE; y++) {
        sum += rowSums[y * PHASH_LOW_FREQ_SIZE + u] * cosV[y];
      }
      coeffs[coeffRowOffset + u] = sum;
    }
  }

  // Median of the 63 AC coefficients (excluding DC coefficient at index 0).
  const ac = Array.from(coeffs.subarray(1)).sort((a, b) => a - b);
  const median = ac[Math.floor(ac.length / 2)];

  let bits = 0n;
  for (let i = 0; i < coeffs.length; i++) {
    if (coeffs[i] > median) {
      bits |= 1n << BigInt(i);
    }
  }

  return normalizePhash64Hex(bits);
}

/**
 * Format a 64-bit unsigned BigInt or hex string as a canonical 16-char lowercase hex string.
 */
export function normalizePhash64Hex(value: string | bigint): string {
  if (typeof value === 'bigint') {
    const masked = BigInt.asUintN(64, value);
    return masked.toString(16).padStart(16, '0');
  }
  const cleaned = value.trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{1,16}$/.test(cleaned)) {
    throw new Error(`Invalid 64-bit pHash hex string: "${value}"`);
  }
  return cleaned.padStart(16, '0');
}

/**
 * Parse a 16-char hex pHash string (or BigInt) into an unsigned 64-bit BigInt.
 */
export function phashHexToBigInt(value: string | bigint): bigint {
  if (typeof value === 'bigint') {
    return BigInt.asUintN(64, value);
  }
  const normalized = normalizePhash64Hex(value);
  return BigInt(`0x${normalized}`);
}

/**
 * Compute Hamming distance (0..64) between two 64-bit perceptual hashes.
 */
export function hammingDistance64(
  a: string | bigint,
  b: string | bigint,
): number {
  let xor = phashHexToBigInt(a) ^ phashHexToBigInt(b);
  let count = 0;
  while (xor !== 0n) {
    xor &= xor - 1n;
    count++;
  }
  return count;
}

/**
 * Return whether two 64-bit perceptual hashes match within `maxDistance` bits (default 4).
 */
export function isPhashMatch(
  a: string | bigint,
  b: string | bigint,
  maxDistance: number = DEFAULT_PHASH_MAX_HAMMING,
): boolean {
  return hammingDistance64(a, b) <= maxDistance;
}

/**
 * Compute lowercase 64-char SHA-256 hex digest for exact media deduplication (WebM / TGS).
 */
export function sha256Hex(data: Uint8Array): string {
  return bytesToHex(sha256(data));
}

/**
 * Compute 64-bit perceptual hash for an image on disk using the native Android media bridge,
 * falling back to 32x32 luma extraction + pure-TS DCT if needed.
 */
export async function computeImagePhash64(
  mediaBridge: INekoMediaBridge,
  imagePath: string,
): Promise<string> {
  try {
    const nativeHash = await mediaBridge.computePhash64(imagePath);
    if (nativeHash && /^[0-9a-fA-F]{1,16}$/.test(nativeHash.trim())) {
      return normalizePhash64Hex(nativeHash);
    }
  } catch {
    // Fall back to grayscale extraction + pure-TS DCT below.
  }
  const pixels = await mediaBridge.extractGrayscale32x32(imagePath);
  return computePhash64FromGrayscale32x32(pixels);
}
