import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NekoClient, NekoConfig, PluginContext } from '../../src/engine/types';
import { DEFAULT_NEKO_CONFIG } from '../../src/engine/types';
import type { INekoNativeBridge } from '../../src/native/types';
import {
  setTempFsAdapter,
  type TempFsAdapter,
} from '../../src/plugins/media-stickers/temp-fs';
import {
  createVoiceNotePlugin,
  parseVoiceNoteDeleteFlag,
} from '../../src/plugins/media-stickers/voice_note';
import {
  EDGE_VOICE,
  KOKORO_VOICE_LIST,
  formatEdgeRate,
  formatTtsHelpHtml,
  generateSecMsGec,
  parseGradioSseEvents,
  parseTtsCommandArgs,
  parseTtsDialogue,
  resolveTtsVoice,
  synthesizeEdgeTts,
  synthesizeKokoro,
} from '../../src/utils/tts-engines';

describe('TTS command & dialogue parsing', () => {
  it('contains all 28 Kokoro voices and renders help HTML', () => {
    expect(KOKORO_VOICE_LIST).toHaveLength(28);
    expect(resolveTtsVoice('Adam')).toBe('am_adam');
    expect(resolveTtsVoice('heart')).toBe('af_heart');
    expect(resolveTtsVoice('Daniel')).toBe('bm_daniel');
    expect(resolveTtsVoice('edge')).toBe(EDGE_VOICE);
    expect(formatTtsHelpHtml('.')).toContain('29. Edge TTS');
  });

  it('parses leading flags and preserves flags inside spoken text verbatim', () => {
    const basic = parseTtsCommandArgs('Hello world');
    expect(basic).toEqual({
      multi: false,
      voice: 'am_adam',
      speed: 1,
      info: false,
      transcript: false,
      text: 'Hello world',
    });

    const withFlags = parseTtsCommandArgs('-v heart -s 0.9 -i -t Hello there!');
    expect(withFlags).toEqual({
      multi: false,
      voice: 'af_heart',
      speed: 0.9,
      info: true,
      transcript: true,
      text: 'Hello there!',
    });

    const withEdgeFlag = parseTtsCommandArgs('--edge -s=1.25 Good morning');
    expect(withEdgeFlag.voice).toBe(EDGE_VOICE);
    expect(withEdgeFlag.speed).toBe(1.25);
    expect(withEdgeFlag.text).toBe('Good morning');

    // Stops parsing flags once text starts!
    const literalFlags = parseTtsCommandArgs('Adam -s 0.1 hello');
    expect(literalFlags.speed).toBe(1);
    expect(literalFlags.text).toBe('Adam -s 0.1 hello');
  });

  it('rejects invalid flag combinations, speeds, duplicates, and unknown voices', () => {
    expect(() => parseTtsCommandArgs('-m -v heart Adam: hi')).toThrow(/Multi mode/);
    expect(() => parseTtsCommandArgs('-m -e Adam: hi')).toThrow(/Multi mode/);
    expect(() => parseTtsCommandArgs('-m -s 1.2 Adam: hi')).toThrow(/Multi mode/);
    expect(() => parseTtsCommandArgs('-e -v heart hi')).toThrow(/Cannot combine/);
    expect(() => parseTtsCommandArgs('-s 3.0 hi')).toThrow(/between 0.5 and 2/);
    expect(() => parseTtsCommandArgs('-s 0.2 hi')).toThrow(/between 0.5 and 2/);
    expect(() => parseTtsCommandArgs('-v nobody hi')).toThrow(/Unknown voice/);
    expect(() => parseTtsCommandArgs('-i -i hi')).toThrow(/more than once/);
  });

  it('parses multi-voice dialogue with per-speaker speeds and Edge speaker', () => {
    const turns = parseTtsDialogue(
      'Adam: Hello bro!\nGeorge 1.2: Yo what is up?\n\nedge 0.85: Greetings from Edge.',
    );
    expect(turns).toEqual([
      { voice: 'am_adam', speed: 1, text: 'Hello bro!' },
      { voice: 'bm_george', speed: 1.2, text: 'Yo what is up?' },
      { voice: 'edge', speed: 0.85, text: 'Greetings from Edge.' },
    ]);

    expect(() => parseTtsDialogue('NoColonHere')).toThrow(/Speaker: text/);
    expect(() => parseTtsDialogue('Adam:   ')).toThrow(/no text/);
    expect(() => parseTtsDialogue('   \n  ')).toThrow(/at least one/);
  });
});

describe('Kokoro Gradio SSE & Edge TTS WebSocket engines', () => {
  it('parses Gradio SSE events and downloads HLS segments', async () => {
    const sse =
      'data: {"msg":"estimation","event_id":"ev1"}\n' +
      'data: {"msg":"process_completed","event_id":"ev1","output":{"success":true,"data":[{"url":"https://space.example/out/playlist.m3u8"}]}}\n';
    expect(parseGradioSseEvents(sse, 'ev1')).toEqual({
      playlistUrl: 'https://space.example/out/playlist.m3u8',
      completed: true,
      failedReason: null,
    });

    const seg1 = new Uint8Array([10, 20, 30]);
    const seg2 = new Uint8Array([40, 50]);
    const mockFetch = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.endsWith('/gradio_api/queue/join')) {
        return new Response(JSON.stringify({ event_id: 'ev1' }), { status: 200 });
      }
      if (s.includes('/gradio_api/queue/data')) {
        return new Response(sse, { status: 200 });
      }
      if (s.endsWith('/playlist.m3u8')) {
        return new Response('#EXTM3U\npart0.aac\npart1.aac\n', { status: 200 });
      }
      if (s.endsWith('/part0.aac')) {
        return new Response(seg1, { status: 200 });
      }
      if (s.endsWith('/part1.aac')) {
        return new Response(seg2, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const segments = await synthesizeKokoro('Hello', 'am_adam', 1.0, {
      baseUrl: 'https://space.example',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(segments).toEqual([seg1, seg2]);
  });

  it('generates deterministic 5-minute-bucket Sec-MS-GEC token and streams Edge MP3 frames', async () => {
    const t1 = generateSecMsGec(1_700_000_010);
    const t2 = generateSecMsGec(1_700_000_250); // same 300s bucket (1700000000..1700000299? let's verify bucket!)
    expect(t1).toMatch(/^[0-9A-F]{64}$/);
    expect(generateSecMsGec(1_700_000_100)).toBe(generateSecMsGec(1_700_000_101));
    expect(t1.length).toBe(64);
    expect(t2.length).toBe(64);
    expect(formatEdgeRate(1.0)).toBe('+0%');
    expect(formatEdgeRate(1.25)).toBe('+25%');
    expect(formatEdgeRate(0.8)).toBe('-20%');

    const mp3Payload = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);
    const headerStr = 'X-RequestId:abc\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n';
    const headerBytes = new TextEncoder().encode(headerStr);
    const frame = new Uint8Array(2 + headerBytes.length + mp3Payload.length);
    frame[0] = (headerBytes.length >> 8) & 0xff;
    frame[1] = headerBytes.length & 0xff;
    frame.set(headerBytes, 2);
    frame.set(mp3Payload, 2 + headerBytes.length);

    class MockWebSocket {
      binaryType = 'arraybuffer';
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      sent: string[] = [];

      constructor(public url: string) {
        queueMicrotask(() => {
          this.onopen?.();
        });
      }

      send(payload: string) {
        this.sent.push(payload);
        if (payload.includes('Path:ssml')) {
          queueMicrotask(() => {
            this.onmessage?.({ data: frame.buffer });
            this.onmessage?.({ data: 'Path:turn.end\r\n\r\n' });
          });
        }
      }

      close() {
        // noop
      }
    }

    const mp3 = await synthesizeEdgeTts('Hello Edge', 1.1, {
      edgeVoice: 'en-US-AriaNeural',
      WebSocketCtor: MockWebSocket as unknown as typeof WebSocket,
    });
    expect(mp3).toEqual(mp3Payload);
  });
});

describe('VoiceNotePlugin (.vn)', () => {
  beforeEach(() => {
    const store = new Map<string, Uint8Array>();
    let seq = 0;
    const memFs: TempFsAdapter = {
      async createTempDir(prefix) {
        return `/mem/${prefix}${++seq}`;
      },
      joinPath(d, ...segs) {
        return [d, ...segs].join('/');
      },
      async writeBytes(p, b) {
        store.set(p, new Uint8Array(b));
      },
      async writeText(p, t) {
        store.set(p, new TextEncoder().encode(t));
      },
      async readBytes(p) {
        return store.get(p) ?? new Uint8Array([0x4f, 0x67, 0x67, 0x53]);
      },
      async fileSize(p) {
        return store.get(p)?.byteLength ?? 4;
      },
      async remove() {
        store.clear();
      },
    };
    setTempFsAdapter(memFs);
  });

  afterEach(() => {
    setTempFsAdapter(null);
  });

  it('parses optional -d flag strictly', () => {
    expect(parseVoiceNoteDeleteFlag('')).toBe(false);
    expect(parseVoiceNoteDeleteFlag('  -d  ')).toBe(true);
    expect(() => parseVoiceNoteDeleteFlag('-x')).toThrow(/Usage:/);
  });

  it('converts replied audio to Opus voice note with 63-byte waveform and deletes owner command', async () => {
    const sendVoice = vi.fn().mockResolvedValue({ id: 500 });
    const del = vi.fn().mockResolvedValue(undefined);
    const audioToVoiceNote = vi.fn().mockImplementation(async (_s, dst) => ({
      path: dst,
      bytes: 4,
      durationSeconds: 7.4,
      waveformBase64: '',
      waveformBytes: Array.from({ length: 63 }, (_, i) => i % 256),
    }));

    const client = {
      downloadToFile: vi.fn().mockImplementation(async (_loc, dst) => dst),
      sendChatAction: vi.fn().mockResolvedValue(undefined),
      sendVoice,
      sendText: vi.fn(),
    } as unknown as NekoClient;

    const native = {
      media: {
        isAvailable: true,
        audioToVoiceNote,
      },
      shell: { isAvailable: false },
      foregroundService: {
        isAvailable: false,
        acquireCommandWakeLock: vi.fn().mockResolvedValue(undefined),
        releaseCommandWakeLock: vi.fn().mockResolvedValue(undefined),
      },
    } as unknown as INekoNativeBridge;

    const plugin = createVoiceNotePlugin();
    const vnCmd = plugin.commands[0];
    const config: NekoConfig = { ...DEFAULT_NEKO_CONFIG };

    const ctx = {
      client,
      botClient: null,
      engine: {},
      message: { id: 11, chat: { id: 777 }, media: null },
      chatId: 777,
      senderId: 1,
      trigger: 'vn',
      matchedPrefix: '.',
      rawText: '.vn',
      argsText: '',
      options: {
        values: {},
        positional: [''],
        rawTail: '',
        getString: () => undefined,
        getNumber: () => undefined,
        getBoolean: (_n: string, fb = false) => fb,
        getArray: () => [],
      },
      actorIsOwner: true,
      accessRoute: 'owner',
      config,
      native,
      respond: vi.fn(),
      delete: del,
      getReply: vi.fn().mockResolvedValue({
        id: 10,
        chat: { id: 777 },
        media: { type: 'audio', mimeType: 'audio/mpeg' },
      }),
      log: vi.fn(),
    } as unknown as PluginContext;

    await vnCmd.handler(ctx);

    expect(del).toHaveBeenCalledTimes(1);
    expect(audioToVoiceNote).toHaveBeenCalledWith(
      expect.stringContaining('/source'),
      expect.stringContaining('/voice-note.ogg'),
      { bitrateKbps: 48, sampleRate: 48000 },
    );
    expect(sendVoice).toHaveBeenCalledWith(
      777,
      expect.objectContaining({
        fileName: 'voice-note.ogg',
        duration: 7,
        replyTo: 10,
      }),
    );
    const passedWaveform = sendVoice.mock.calls[0][1].waveform as Uint8Array;
    expect(passedWaveform).toBeInstanceOf(Uint8Array);
    expect(passedWaveform.byteLength).toBe(63);

    plugin.onDisable?.();
  });
});
