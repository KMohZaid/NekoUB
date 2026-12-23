import { describe, expect, it } from 'vitest';
import {
  WAVEFORM_BINS,
  WAVEFORM_BYTE_LENGTH,
  encodeWaveformFromPcm16,
  normalizeVoiceMetadata,
  packWaveformLevels,
  unpackWaveformLevels,
} from '../../src/utils/waveform';

describe('Telegram 63-byte 5-bit waveform encoder', () => {
  it('packs and unpacks 100 5-bit bins losslessly into exactly 63 bytes', () => {
    const input = Array.from({ length: WAVEFORM_BINS }, (_, i) => i % 32);
    const packed = packWaveformLevels(input);

    expect(packed).toBeInstanceOf(Uint8Array);
    expect(packed.byteLength).toBe(WAVEFORM_BYTE_LENGTH);

    // Verify first few bytes manually:
    // bin0 = 0 (bits 0..4), bin1 = 1 (bits 5..9), bin2 = 2 (bits 10..14), bin3 = 3 (bits 15..19)
    // byte0 = (0 << 0) | ((1 << 5) & 0xff) = 0x20
    expect(packed[0]).toBe(0x20);
    // byte1 = (1 >> 3) | (2 << 2) | ((3 << 7) & 0xff) = 0 | 8 | 128 = 136 (0x88)
    expect(packed[1]).toBe(0x88);

    const unpacked = unpackWaveformLevels(packed);
    expect(unpacked).toEqual(input);
  });

  it('clamps out-of-range levels to [0, 31]', () => {
    const levels = [-10, 0, 15, 31, 999];
    const packed = packWaveformLevels(levels);
    const unpacked = unpackWaveformLevels(packed);
    expect(unpacked.slice(0, 5)).toEqual([0, 0, 15, 31, 31]);
    expect(unpacked.slice(5).every((v) => v === 0)).toBe(true);
  });

  it('encodes silent / empty PCM to 63 zero bytes', () => {
    expect(encodeWaveformFromPcm16(new Uint8Array(0))).toEqual(
      new Uint8Array(WAVEFORM_BYTE_LENGTH),
    );
    expect(encodeWaveformFromPcm16(new Uint8Array(400))).toEqual(
      new Uint8Array(WAVEFORM_BYTE_LENGTH),
    );
  });

  it('encodes 16-bit signed LE PCM peaks (including -32768) accurately across 100 bins', () => {
    // 1000 samples = 10 samples per bin
    const sampleCount = 1000;
    const pcm = new Uint8Array(sampleCount * 2);
    const view = new DataView(pcm.buffer);

    // Bin 0: peak = 16384 (~half max -> level ~16)
    view.setInt16(0 * 2, 16384, true);
    // Bin 50: negative full-scale peak = -32768 (max -> level 31)
    view.setInt16(500 * 2, -32768, true);
    // Bin 99: quarter peak = 8192 (-> level ~8)
    view.setInt16(995 * 2, -8192, true);

    const waveform = encodeWaveformFromPcm16(pcm);
    expect(waveform.byteLength).toBe(WAVEFORM_BYTE_LENGTH);

    const levels = unpackWaveformLevels(waveform);
    expect(levels[0]).toBe(16);
    expect(levels[50]).toBe(31);
    expect(levels[99]).toBe(8);
    expect(levels[25]).toBe(0);
  });

  it('normalizes native VoiceMetadataResult from either waveformBytes or waveformBase64', () => {
    const sampleLevels = Array.from({ length: 100 }, (_, i) => (i * 3) % 32);
    const rawBytes = packWaveformLevels(sampleLevels);
    const b64 = Buffer.from(rawBytes).toString('base64');

    const fromArray = normalizeVoiceMetadata({
      durationSeconds: 12.6,
      waveformBase64: '',
      waveformBytes: Array.from(rawBytes),
    });
    expect(fromArray.duration).toBe(13);
    expect(fromArray.waveform).toEqual(rawBytes);

    const fromB64 = normalizeVoiceMetadata({
      durationSeconds: 4.2,
      waveformBase64: b64,
      waveformBytes: [],
    });
    expect(fromB64.duration).toBe(4);
    expect(fromB64.waveform).toEqual(rawBytes);
  });
});
