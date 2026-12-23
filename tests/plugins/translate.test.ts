import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@mtcute/core';
import {
  KNOWN_LANGS,
  getTranscribableMedia,
  parseGtxResponse,
  parseTranslateArgs,
  transcribeMedia,
  translatePlugin,
  translateText,
} from '../../src/plugins/ai-web/translate';
import { fakeMessage, mockContext } from './helpers/mock';

const trCommand = translatePlugin.commands[0];

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  });
}

describe('translate.ts helpers', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('KNOWN_LANGS & parseTranslateArgs', () => {
    it('contains 107 known codes including zh-cn/zh-tw and avoids ambiguous English words', () => {
      expect(KNOWN_LANGS.size).toBe(107);
      expect(KNOWN_LANGS.has('zh-cn')).toBe(true);
      expect(KNOWN_LANGS.has('zh-tw')).toBe(true);
      expect(KNOWN_LANGS.has('es')).toBe(true);
      expect(KNOWN_LANGS.has('hi')).toBe(true);
      expect(KNOWN_LANGS.has('ja')).toBe(true);
      expect(KNOWN_LANGS.has('am')).toBe(false);
      expect(KNOWN_LANGS.has('or')).toBe(false);
    });

    it('detects leading language code case-insensitively and preserves multiline text', () => {
      expect(parseTranslateArgs('es Hello world', 'en')).toEqual({
        target: 'es',
        text: 'Hello world',
      });
      expect(parseTranslateArgs('ZH-TW   Line 1\nLine 2', 'en')).toEqual({
        target: 'zh-tw',
        text: 'Line 1\nLine 2',
      });
      expect(parseTranslateArgs('hi', 'en')).toEqual({
        target: 'hi',
        text: '',
      });
    });

    it('falls back to translateTarget when first token is not in KNOWN_LANGS', () => {
      expect(parseTranslateArgs('Hello world', 'fr')).toEqual({
        target: 'fr',
        text: 'Hello world',
      });
      expect(parseTranslateArgs('or maybe later', 'en')).toEqual({
        target: 'en',
        text: 'or maybe later',
      });
      expect(parseTranslateArgs('   ', 'de')).toEqual({
        target: 'de',
        text: '',
      });
    });
  });

  describe('parseGtxResponse & translateText', () => {
    it('joins multi-segment gtx payloads and extracts detected language', () => {
      const payload = [
        [
          ['Hello ', 'Hola ', null, null, 1],
          ['world!', 'mundo!', null, null, 1],
        ],
        null,
        'es',
      ];
      expect(parseGtxResponse(payload)).toEqual({
        translated: 'Hello world!',
        detected: 'es',
      });
      expect(parseGtxResponse(null)).toEqual({ translated: '', detected: null });
      expect(parseGtxResponse([[], null, ''])).toEqual({ translated: '', detected: null });
    });

    it('calls Google gtx endpoint with expected query parameters', async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse([[['Bonjour', 'Hello']], null, 'en']),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await translateText(
        { translateApiUrl: 'https://translate.googleapis.com/translate_a/single' },
        'Hello',
        'fr',
      );
      expect(res).toEqual({ translated: 'Bonjour', detected: 'en' });

      const calledUrl = new URL(String((fetchMock.mock.calls[0] as unknown as [string])[0]));
      expect(calledUrl.origin + calledUrl.pathname).toBe(
        'https://translate.googleapis.com/translate_a/single',
      );
      expect(calledUrl.searchParams.get('client')).toBe('gtx');
      expect(calledUrl.searchParams.get('sl')).toBe('auto');
      expect(calledUrl.searchParams.get('tl')).toBe('fr');
      expect(calledUrl.searchParams.get('dt')).toBe('t');
      expect(calledUrl.searchParams.get('q')).toBe('Hello');
    });
  });

  describe('getTranscribableMedia & transcribeMedia (Groq key rotation)', () => {
    it('detects voice, audio, and round video_note only', () => {
      expect(getTranscribableMedia(fakeMessage({ media: { type: 'voice' } }))).toMatchObject({
        filename: 'audio.ogg',
        mime: 'audio/ogg',
      });
      expect(getTranscribableMedia(fakeMessage({ media: { type: 'audio' } }))).toMatchObject({
        filename: 'audio.mp3',
        mime: 'audio/mpeg',
      });
      expect(
        getTranscribableMedia(fakeMessage({ media: { type: 'video', isRound: true } })),
      ).toMatchObject({
        filename: 'video.mp4',
        mime: 'video/mp4',
      });
      expect(
        getTranscribableMedia(fakeMessage({ media: { type: 'video', isRound: false } })),
      ).toBeNull();
      expect(getTranscribableMedia(fakeMessage({ media: { type: 'photo' } }))).toBeNull();
    });

    it('rotates Groq keys until HTTP 200 and sends multipart FormData + Blob', async () => {
      const voiceMsg = fakeMessage({ media: { type: 'voice' } });
      const downloadAsBuffer = vi.fn(async () => new Uint8Array([1, 2, 3, 4]));
      const seenAuth: string[] = [];
      const seenModels: string[] = [];
      const seenFiles: string[] = [];

      const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>;
        seenAuth.push(headers.Authorization);
        const form = init?.body as FormData;
        seenModels.push(String(form.get('model')));
        const fileEntry = form.get('file') as File;
        seenFiles.push(`${fileEntry.name}:${fileEntry.type}:${fileEntry.size}`);

        if (seenAuth.length === 1) {
          return new Response('rate limited', { status: 429 });
        }
        if (seenAuth.length === 2) {
          throw new Error('network reset');
        }
        return jsonResponse({ text: '  Salut tout le monde  ' }, 200);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const transcript = await transcribeMedia(
        { downloadAsBuffer },
        voiceMsg,
        {
          groqApiUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
          groqApiKeys: ['key-1', 'key-2', 'key-3', 'key-4'],
          transcribeModel: 'whisper-large-v3-turbo',
        },
      );

      expect(transcript).toBe('Salut tout le monde');
      expect(downloadAsBuffer).toHaveBeenCalledTimes(1);
      expect(seenAuth).toEqual(['Bearer key-1', 'Bearer key-2', 'Bearer key-3']);
      expect(seenModels).toEqual([
        'whisper-large-v3-turbo',
        'whisper-large-v3-turbo',
        'whisper-large-v3-turbo',
      ]);
      expect(seenFiles[2]).toBe('audio.ogg:audio/ogg:4');
    });

    it('returns null without keys and empty string when all keys fail', async () => {
      const msg = fakeMessage({ media: { type: 'audio' } });
      const dl = vi.fn(async () => new Uint8Array([9, 8]));

      expect(
        await transcribeMedia({ downloadAsBuffer: dl }, msg, {
          groqApiUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
          groqApiKeys: ['  '],
          transcribeModel: 'whisper-large-v3',
        }),
      ).toBeNull();
      expect(dl).not.toHaveBeenCalled();

      globalThis.fetch = vi.fn(async () => new Response('err', { status: 500 })) as unknown as typeof fetch;
      expect(
        await transcribeMedia({ downloadAsBuffer: dl }, msg, {
          groqApiUrl: 'https://api.groq.com/openai/v1/audio/transcriptions',
          groqApiKeys: ['k1', 'k2'],
          transcribeModel: 'whisper-large-v3',
        }),
      ).toBe('');
    });
  });
});

describe('translatePlugin', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('matches frozen plugin metadata and access policy', () => {
    expect(translatePlugin.id).toBe('translate');
    expect(translatePlugin.category).toBe('AI & Tools');
    expect(trCommand.trigger).toBe('tr');
    expect(trCommand.aliases).toEqual(['translate']);
    expect(trCommand.sudo).toBe(true);
    expect(trCommand.share).toBe(true);
    expect(trCommand.grantable).toBe(true);
  });

  it('translates inline text for owner via ctx.respond with HTML escaping', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse([[['<Hola> & amigos', '<Hello> & friends']], null, 'en']),
    ) as unknown as typeof fetch;

    const m = mockContext({ trigger: 'tr', argsText: 'es <Hello> & friends' });
    await trCommand.handler(m.ctx);

    expect(m.raw.edit).not.toHaveBeenCalled();
    expect(m.raw.respond).toHaveBeenCalledWith('🌐 Translating...', { parseMode: 'html' });
    expect(m.responses.at(-1)).toBe(
      '<b>Translated to es</b> (from en):\n\n&lt;Hola&gt; &amp; amigos',
    );
  });

  it('replies via ctx.respond (never edit) for share users', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse([[['Hallo Welt', 'Hello world']], null, 'en']),
    ) as unknown as typeof fetch;

    const m = mockContext({
      trigger: 'tr',
      argsText: 'de Hello world',
      actorIsOwner: false,
      accessRoute: 'share',
    });
    await trCommand.handler(m.ctx);

    expect(m.raw.edit).not.toHaveBeenCalled();
    expect(m.raw.respond).toHaveBeenCalledTimes(1);
    expect(m.raw.respond).toHaveBeenCalledWith(
      '<b>Translated to de</b> (from en):\n\nHallo Welt',
      { parseMode: 'html' },
    );
  });

  it('translates replied text message and shows usage with actor prefix when empty', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse([[['Good morning', 'Bonjour']], null, 'fr']),
    ) as unknown as typeof fetch;

    const replyMsg = fakeMessage({ text: 'Bonjour' });
    const m = mockContext({ trigger: 'tr', argsText: '', reply: replyMsg });
    await trCommand.handler(m.ctx);
    expect(m.responses.at(-1)).toBe('<b>Translated to en</b> (from fr):\n\nGood morning');

    const emptyShare = mockContext({
      trigger: 'tr',
      argsText: '',
      actorIsOwner: false,
      accessRoute: 'share',
    });
    await trCommand.handler(emptyShare.ctx);
    expect(emptyShare.responses[0]).toContain('<code>,tr [lang] &lt;text&gt;</code>');
    expect(emptyShare.raw.edit).not.toHaveBeenCalled();
  });

  it('transcribes and translates a replied video_note via Groq Whisper + gtx', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ text: 'Buenos días' }, 200))
      .mockResolvedValueOnce(jsonResponse([[['Good morning', 'Buenos días']], null, 'es']));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const replyVideoNote = fakeMessage({
      media: { type: 'video', isRound: true },
    }) as Message;

    const m = mockContext({
      trigger: 'tr',
      argsText: 'en',
      reply: replyVideoNote,
      config: { groqApiKeys: ['groq-live-key'] },
    });
    (m.client as Record<string, unknown>).downloadAsBuffer = vi.fn(
      async () => new Uint8Array([0, 1, 2]),
    );

    await trCommand.handler(m.ctx);

    expect(m.responses).toContain('🎙️ Transcribing...');
    expect(m.responses).toContain('🌐 Translating...');
    expect(m.responses.at(-1)).toBe(
      '<b>Transcript:</b> Buenos días\n\n<b>Translated to en</b> (from es):\n\nGood morning',
    );
  });

  it('reports missing Groq key when replying to voice note without groqApiKeys', async () => {
    const replyVoice = fakeMessage({ media: { type: 'voice' } });
    const m = mockContext({
      trigger: 'tr',
      argsText: '',
      reply: replyVoice,
      config: { groqApiKeys: [], transcribeModel: 'whisper-large-v3' },
    });
    await trCommand.handler(m.ctx);
    expect(m.responses[0]).toContain('groqApiKeys');
    expect(m.responses[0]).toContain('whisper-large-v3');
  });

  it('reports translation errors gracefully', async () => {
    globalThis.fetch = vi.fn(async () => new Response('boom', { status: 503 })) as unknown as typeof fetch;

    const m = mockContext({ trigger: 'tr', argsText: 'es Hello' });
    await trCommand.handler(m.ctx);
    expect(m.responses.at(-1)).toContain('Translation failed: <code>HttpStatusError</code>');
  });
});
