/**
 * NekoUB Translate & Voice-Note Transcription plugin (`translate`).
 * Ported faithfully from `plugins/translate.py`.
 * ZERO react / react-native imports.
 */
import type { FileDownloadLocation, Message } from '@mtcute/core';
import type {
  LogLevel,
  NekoClient,
  NekoConfig,
  Plugin,
  PluginContext,
} from '../../engine/types';
import {
  actorPrefix,
  errorMessage,
  escapeHtml,
  messageText,
} from '../core/helpers';

const DEFAULT_TRANSLATE_API_URL = 'https://translate.googleapis.com/translate_a/single';
const DEFAULT_GROQ_API_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const DEFAULT_TRANSCRIBE_MODEL = 'whisper-large-v3';
const TRANSLATE_TIMEOUT_MS = 20_000;
const GROQ_TIMEOUT_MS = 60_000;

/**
 * 107 known ISO / regional language codes accepted as the optional leading `[lang]` token.
 * Strict superset of all 83 codes from `plugins/translate.py` (including `zh-cn`, `zh-tw`)
 * plus standard Google Translate ISO codes, excluding ambiguous words like `am`/`or`/`st`.
 */
export const KNOWN_LANGS: ReadonlySet<string> = new Set([
  'af', 'ar', 'az', 'be', 'bg', 'bn', 'bs', 'ca', 'ceb', 'co', 'cs', 'cy',
  'da', 'de', 'el', 'en', 'eo', 'es', 'et', 'eu', 'fa', 'fi', 'fr', 'fy',
  'ga', 'gd', 'gl', 'gu', 'ha', 'haw', 'he', 'hi', 'hmn', 'hr', 'ht', 'hu',
  'hy', 'id', 'ig', 'is', 'it', 'ja', 'jv', 'ka', 'kk', 'km', 'kn', 'ko',
  'ku', 'ky', 'la', 'lb', 'lo', 'lt', 'lv', 'mg', 'mi', 'mk', 'ml', 'mn',
  'mr', 'ms', 'mt', 'my', 'ne', 'nl', 'no', 'ny', 'pa', 'pl', 'ps', 'pt',
  'ro', 'ru', 'rw', 'sd', 'si', 'sk', 'sl', 'sm', 'sn', 'so', 'sq', 'sr',
  'su', 'sv', 'sw', 'ta', 'te', 'tg', 'th', 'tk', 'tl', 'tr', 'tt', 'ug',
  'uk', 'ur', 'uz', 'vi', 'xh', 'yi', 'yo', 'zh', 'zu', 'zh-cn', 'zh-tw',
]);

export interface ParsedTranslateArgs {
  target: string;
  text: string;
}

export interface TranslationResult {
  translated: string;
  detected: string | null;
}

export interface TranscribableMedia {
  location: FileDownloadLocation;
  filename: string;
  mime: string;
}

function createTimeoutSignal(
  timeoutMs: number,
  external?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  if (external?.aborted) {
    controller.abort(external.reason);
    return { signal: controller.signal, cleanup: () => undefined };
  }
  const onAbort = () => controller.abort(external?.reason);
  external?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    const err = new Error(`Request timed out after ${timeoutMs}ms`);
    err.name = 'TimeoutError';
    controller.abort(err);
  }, timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
  };
}

/**
 * Parse `[lang] <text>` from command arguments, checking the first token against `KNOWN_LANGS`.
 */
export function parseTranslateArgs(
  argsText: string,
  defaultTarget: string,
): ParsedTranslateArgs {
  const fallback = (defaultTarget || 'en').trim().toLowerCase() || 'en';
  const trimmed = argsText.trim();
  if (!trimmed) {
    return { target: fallback, text: '' };
  }
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) {
    return { target: fallback, text: trimmed };
  }
  const first = match[1].toLowerCase();
  if (KNOWN_LANGS.has(first)) {
    return { target: first, text: match[2] ?? '' };
  }
  return { target: fallback, text: trimmed };
}

/** Extract clean, non-empty Groq API keys from config. */
export function getGroqKeys(config: Pick<NekoConfig, 'groqApiKeys'>): string[] {
  return (config.groqApiKeys ?? [])
    .map((key) => key.trim())
    .filter((key) => key.length > 0);
}

/** Identify voice, audio, or video_note media on a message for Whisper transcription. */
export function getTranscribableMedia(
  msg: Message | null | undefined,
): TranscribableMedia | null {
  const media = msg?.media;
  if (!media) return null;
  if (media.type === 'voice') {
    return { location: media, filename: 'audio.ogg', mime: 'audio/ogg' };
  }
  if (media.type === 'video' && media.isRound) {
    return { location: media, filename: 'video.mp4', mime: 'video/mp4' };
  }
  if (media.type === 'audio') {
    return { location: media, filename: 'audio.mp3', mime: 'audio/mpeg' };
  }
  return null;
}

/** Parse Google Translate `gtx` JSON payload into `{ translated, detected }`. */
export function parseGtxResponse(payload: unknown): TranslationResult {
  if (!Array.isArray(payload)) {
    return { translated: '', detected: null };
  }
  const segments = Array.isArray(payload[0]) ? payload[0] : [];
  let translated = '';
  for (const seg of segments) {
    if (Array.isArray(seg) && typeof seg[0] === 'string' && seg[0]) {
      translated += seg[0];
    }
  }
  const detected =
    typeof payload[2] === 'string' && payload[2].trim() ? payload[2].trim() : null;
  return { translated, detected };
}

/** Translate text using Google Translate `gtx` endpoint. */
export async function translateText(
  config: Pick<NekoConfig, 'translateApiUrl'>,
  text: string,
  target: string,
  source = 'auto',
  signal?: AbortSignal,
): Promise<TranslationResult> {
  const baseUrl = config.translateApiUrl?.trim() || DEFAULT_TRANSLATE_API_URL;
  const url = new URL(baseUrl);
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', source);
  url.searchParams.set('tl', target);
  url.searchParams.set('dt', 't');
  url.searchParams.set('q', text);

  const { signal: reqSignal, cleanup } = createTimeoutSignal(TRANSLATE_TIMEOUT_MS, signal);
  try {
    const response = await fetch(url.toString(), {
      method: 'GET',
      signal: reqSignal,
    });
    if (!response.ok) {
      const err = new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      err.name = 'HttpStatusError';
      throw err;
    }
    const payload: unknown = await response.json();
    return parseGtxResponse(payload);
  } finally {
    cleanup();
  }
}

/**
 * Transcribe a voice / audio / video_note message with Groq Whisper.
 * Rotates over `config.groqApiKeys` until an HTTP 200 response is returned.
 * Returns `null` if no Groq keys are configured, or `""` if transcription failed.
 */
export async function transcribeMedia(
  client: Pick<NekoClient, 'downloadAsBuffer'>,
  message: Message,
  config: Pick<NekoConfig, 'groqApiUrl' | 'groqApiKeys' | 'transcribeModel'>,
  log?: (level: LogLevel, message: string, meta?: Record<string, unknown>) => void,
  signal?: AbortSignal,
): Promise<string | null> {
  const keys = getGroqKeys(config);
  if (keys.length === 0) {
    return null;
  }

  const mediaInfo = getTranscribableMedia(message);
  if (!mediaInfo) {
    return '';
  }

  const data = await client.downloadAsBuffer(mediaInfo.location, { abortSignal: signal });
  if (!data || data.byteLength === 0) {
    return '';
  }

  const groqUrl = config.groqApiUrl?.trim() || DEFAULT_GROQ_API_URL;
  const model = config.transcribeModel?.trim() || DEFAULT_TRANSCRIBE_MODEL;
  const arrayBuf = data.buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength,
  ) as ArrayBuffer;

  for (const key of keys) {
    const { signal: reqSignal, cleanup } = createTimeoutSignal(GROQ_TIMEOUT_MS, signal);
    try {
      const form = new FormData();
      const blob = new Blob([arrayBuf], { type: mediaInfo.mime });
      form.append('file', blob, mediaInfo.filename);
      form.append('model', model);

      const response = await fetch(groqUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form,
        signal: reqSignal,
      });

      if (response.status === 200) {
        const json = (await response.json()) as { text?: unknown };
        return typeof json?.text === 'string' ? json.text.trim() : '';
      }
      const errBody = await response.text().catch(() => '');
      log?.('DEBUG', `[TRANSLATE] Groq ${response.status}: ${errBody.slice(0, 120)}`);
    } catch (err) {
      log?.('DEBUG', `[TRANSLATE] Groq request failed: ${errorMessage(err)}`);
    } finally {
      cleanup();
    }
  }

  return '';
}

function errorName(err: unknown): string {
  if (err instanceof Error && err.name) return err.name;
  return 'Error';
}

export const translatePlugin: Plugin = {
  id: 'translate',
  displayName: 'Translate',
  category: 'AI & Tools',
  description: 'Translate text, replied messages, and voice notes.',

  commands: [
    {
      trigger: 'tr',
      aliases: ['translate'],
      sudo: true,
      share: true,
      grantable: true,
      usage: '[lang] <text>',
      description: 'Translate text, replied messages, and voice notes.',
      examples: [
        { command: '{cmd} Hello', description: 'Translate text to the default target language.' },
        { command: '{cmd} es Hello', description: 'Translate text to Spanish.' },
        {
          command: '{cmd} hi (reply)',
          description: 'Translate a replied message or voice note to Hindi.',
        },
      ],
      async handler(ctx: PluginContext): Promise<void> {
        const parsed = parseTranslateArgs(ctx.argsText, ctx.config.translateTarget);
        const target = parsed.target;
        let text = parsed.text;
        let transcript = '';

        const reply = !text ? await ctx.getReply() : null;
        if (!text && reply) {
          const mediaInfo = getTranscribableMedia(reply);
          if (mediaInfo) {
            const keys = getGroqKeys(ctx.config);
            if (keys.length === 0) {
              const model = ctx.config.transcribeModel || DEFAULT_TRANSCRIBE_MODEL;
              await ctx.respond(
                `Transcribing voice notes needs a Groq key. Add a key in Settings ` +
                  `(<code>groqApiKeys</code>, model: <code>${escapeHtml(model)}</code>).`,
                { parseMode: 'html' },
              );
              return;
            }
            if (ctx.actorIsOwner) {
              await ctx.respond('🎙️ Transcribing...', { parseMode: 'html' });
            }
            const result = await transcribeMedia(
              ctx.client,
              reply,
              ctx.config,
              (level, msg, meta) => ctx.log(level, msg, meta),
            );
            transcript = result ?? '';
            if (!transcript) {
              await ctx.respond('Could not transcribe the audio.', { parseMode: 'html' });
              return;
            }
            text = transcript;
          } else {
            text = messageText(reply);
          }
        }

        if (!text) {
          const p = escapeHtml(actorPrefix(ctx));
          await ctx.respond(
            `Provide text or reply to a message/voice note.\n` +
              `<code>${p}tr [lang] &lt;text&gt;</code>`,
            { parseMode: 'html' },
          );
          return;
        }

        if (ctx.actorIsOwner) {
          await ctx.respond('🌐 Translating...', { parseMode: 'html' });
        }

        let translated: string;
        let detected: string | null;
        try {
          ({ translated, detected } = await translateText(ctx.config, text, target));
        } catch (err) {
          ctx.log('ERROR', `[TRANSLATE] Failed: ${errorMessage(err)}`);
          await ctx.respond(`Translation failed: <code>${escapeHtml(errorName(err))}</code>`, {
            parseMode: 'html',
          });
          return;
        }

        if (!translated) {
          await ctx.respond('Could not translate that text.', { parseMode: 'html' });
          return;
        }

        let header = `<b>Translated to ${escapeHtml(target)}</b>`;
        if (detected && detected.toLowerCase() !== target.toLowerCase()) {
          header += ` (from ${escapeHtml(detected)})`;
        }
        const prefix = transcript
          ? `<b>Transcript:</b> ${escapeHtml(transcript)}\n\n`
          : '';
        await ctx.respond(`${prefix}${header}:\n\n${escapeHtml(translated)}`, {
          parseMode: 'html',
        });
      },
    },
  ],
};
