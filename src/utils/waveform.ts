/**
 * Telegram voice-note waveform encoder (100 bins x 5 bits = 500 bits packed into 63 bytes).
 * Exact port of NekoUB's `plugins/tts.py::_voice_metadata` & `plugins/voice_note.py::_voice_metadata`.
 *
 * Pure TypeScript — zero React Native / Node-only imports.
 */
import type { VoiceMetadataResult } from '../native/types';

export const WAVEFORM_BINS = 100;
export const WAVEFORM_BITS_PER_BIN = 5;
export const WAVEFORM_MAX_LEVEL = 31; // (1 << 5) - 1
export const WAVEFORM_BYTE_LENGTH = 63; // Math.ceil((100 * 5) / 8)

/**
 * Bit-pack 100 normalized amplitude levels (each 0..31) into Telegram's 63-byte waveform format.
 */
export function packWaveformLevels(levels: ArrayLike<number>): Uint8Array {
  const waveform = new Uint8Array(WAVEFORM_BYTE_LENGTH);
  const count = Math.min(WAVEFORM_BINS, levels.length);

  for (let index = 0; index < count; index++) {
    const clamped = Math.max(
      0,
      Math.min(WAVEFORM_MAX_LEVEL, Math.round(levels[index] || 0)),
    );
    const bitOffset = index * WAVEFORM_BITS_PER_BIN;
    const byteIndex = bitOffset >> 3;
    const shift = bitOffset & 7;
    const shifted = clamped << shift;

    waveform[byteIndex] |= shifted & 0xff;
    if (byteIndex + 1 < WAVEFORM_BYTE_LENGTH) {
      waveform[byteIndex + 1] |= (shifted >> 8) & 0xff;
    }
  }

  return waveform;
}

/**
 * Unpack a 63-byte Telegram voice waveform back into 100 integer levels (0..31).
 */
export function unpackWaveformLevels(waveform: Uint8Array): number[] {
  const levels: number[] = new Array(WAVEFORM_BINS);
  for (let index = 0; index < WAVEFORM_BINS; index++) {
    const bitOffset = index * WAVEFORM_BITS_PER_BIN;
    const byteIndex = bitOffset >> 3;
    const shift = bitOffset & 7;

    const lo = byteIndex < waveform.length ? waveform[byteIndex] : 0;
    const hi = byteIndex + 1 < waveform.length ? waveform[byteIndex + 1] : 0;
    const combined = lo | (hi << 8);
    levels[index] = (combined >> shift) & WAVEFORM_MAX_LEVEL;
  }
  return levels;
}

/**
 * Encode a 63-byte Telegram waveform directly from raw signed 16-bit little-endian
 * mono PCM samples (typically 8 kHz mono `s16le` from FFmpeg).
 *
 * Matches Python's exact bin boundaries and peak normalization:
 *   start = Math.floor(i * sampleCount / 100)
 *   end   = Math.max(start + 1, Math.floor((i + 1) * sampleCount / 100))
 */
export function encodeWaveformFromPcm16(pcmLe: Uint8Array): Uint8Array {
  const sampleCount = Math.floor(pcmLe.byteLength / 2);
  if (sampleCount <= 0) {
    return new Uint8Array(WAVEFORM_BYTE_LENGTH);
  }

  const view = new DataView(pcmLe.buffer, pcmLe.byteOffset, sampleCount * 2);
  const peaks = new Int32Array(WAVEFORM_BINS);
  let maximum = 0;

  for (let index = 0; index < WAVEFORM_BINS; index++) {
    const start = Math.floor((index * sampleCount) / WAVEFORM_BINS);
    const end = Math.max(
      start + 1,
      Math.floor(((index + 1) * sampleCount) / WAVEFORM_BINS),
    );
    const limit = Math.min(end, sampleCount);

    let peak = 0;
    for (let sampleIndex = start; sampleIndex < limit; sampleIndex++) {
      const sample = view.getInt16(sampleIndex * 2, true);
      const abs = sample < 0 ? -sample : sample;
      if (abs > peak) {
        peak = abs;
      }
    }
    peaks[index] = peak;
    if (peak > maximum) {
      maximum = peak;
    }
  }

  const divisor = maximum || 1;
  const levels = new Uint8Array(WAVEFORM_BINS);
  for (let index = 0; index < WAVEFORM_BINS; index++) {
    levels[index] = Math.min(
      WAVEFORM_MAX_LEVEL,
      Math.round((peaks[index] * WAVEFORM_MAX_LEVEL) / divisor),
    );
  }

  return packWaveformLevels(levels);
}

/**
 * Decode a base64 string into a Uint8Array (portable across Hermes, browsers, and Node).
 */
export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/[^A-Za-z0-9+/=]/g, '');
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Int16Array(128).fill(-1);
  for (let i = 0; i < alphabet.length; i++) {
    lookup[alphabet.charCodeAt(i)] = i;
  }
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (code === 61 /* '=' */) break;
    const val = code < 128 ? lookup[code] : -1;
    if (val < 0) continue;
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

/**
 * Normalize native `VoiceMetadataResult` into `{ duration, waveform }` ready for `client.sendVoice`.
 */
export function normalizeVoiceMetadata(meta: VoiceMetadataResult): {
  duration: number;
  waveform: Uint8Array;
} {
  const duration = Math.max(0, Math.round(meta.durationSeconds || 0));
  if (Array.isArray(meta.waveformBytes) && meta.waveformBytes.length > 0) {
    const bytes = new Uint8Array(WAVEFORM_BYTE_LENGTH);
    for (
      let i = 0;
      i < Math.min(WAVEFORM_BYTE_LENGTH, meta.waveformBytes.length);
      i++
    ) {
      bytes[i] = meta.waveformBytes[i] & 0xff;
    }
    return { duration, waveform: bytes };
  }
  if (meta.waveformBase64) {
    const decoded = base64ToBytes(meta.waveformBase64);
    if (decoded.length === WAVEFORM_BYTE_LENGTH) {
      return { duration, waveform: decoded };
    }
    const bytes = new Uint8Array(WAVEFORM_BYTE_LENGTH);
    bytes.set(decoded.subarray(0, WAVEFORM_BYTE_LENGTH));
    return { duration, waveform: bytes };
  }
  return { duration, waveform: new Uint8Array(WAVEFORM_BYTE_LENGTH) };
}
