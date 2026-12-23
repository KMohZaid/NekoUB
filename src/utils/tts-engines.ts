/**
 * Pure-TypeScript TTS engines for NekoUB:
 *  - Kokoro 82M HuggingFace Gradio Space SSE + HLS `.aac` client (all 28 voices)
 *  - Microsoft Edge ReadAloud WebSocket client (pure TS, replaces Python `edge-tts`)
 *  - Leading-flag command parser & multi-voice dialogue parser
 *
 * Zero React Native / Node-only imports.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export const DEFAULT_KOKORO_URL = 'https://kmohzaid-kokoro-tts.hf.space';
export const DEFAULT_EDGE_VOICE = 'en-US-AriaNeural';
export const EDGE_VOICE = 'edge';
export const MIN_SPEED = 0.5;
export const MAX_SPEED = 2.0;

/** All 28 Kokoro 82M voices in exact display order from NekoUB's `plugins/tts.py`. */
export const KOKORO_VOICE_LIST: ReadonlyArray<readonly [name: string, flag: string]> = [
  ['Heart ❤️', '🇺🇸 🚺'],
  ['Bella 🔥', '🇺🇸 🚺'],
  ['Nicole 🎧', '🇺🇸 🚺'],
  ['Aoede', '🇺🇸 🚺'],
  ['Kore', '🇺🇸 🚺'],
  ['Sarah', '🇺🇸 🚺'],
  ['Nova', '🇺🇸 🚺'],
  ['Sky', '🇺🇸 🚺'],
  ['Alloy', '🇺🇸 🚺'],
  ['Jessica', '🇺🇸 🚺'],
  ['River', '🇺🇸 🚺'],
  ['Michael', '🇺🇸 🚹'],
  ['Fenrir', '🇺🇸 🚹'],
  ['Puck', '🇺🇸 🚹'],
  ['Echo', '🇺🇸 🚹'],
  ['Eric', '🇺🇸 🚹'],
  ['Liam', '🇺🇸 🚹'],
  ['Onyx', '🇺🇸 🚹'],
  ['Santa', '🇺🇸 🚹'],
  ['Adam', '🇺🇸 🚹'],
  ['Emma', '🇬🇧 🚺'],
  ['Isabella', '🇬🇧 🚺'],
  ['Alice', '🇬🇧 🚺'],
  ['Lily', '🇬🇧 🚺'],
  ['George', '🇬🇧 🚹'],
  ['Fable', '🇬🇧 🚹'],
  ['Lewis', '🇬🇧 🚹'],
  ['Daniel', '🇬🇧 🚹'],
];

export const KOKORO_VOICE_IDS: Readonly<Record<string, string>> = {
  heart: 'af_heart',
  bella: 'af_bella',
  nicole: 'af_nicole',
  aoede: 'af_aoede',
  kore: 'af_kore',
  sarah: 'af_sarah',
  nova: 'af_nova',
  sky: 'af_sky',
  alloy: 'af_alloy',
  jessica: 'af_jessica',
  river: 'af_river',
  michael: 'am_michael',
  fenrir: 'am_fenrir',
  puck: 'am_puck',
  echo: 'am_echo',
  eric: 'am_eric',
  liam: 'am_liam',
  onyx: 'am_onyx',
  santa: 'am_santa',
  adam: 'am_adam',
  emma: 'bf_emma',
  isabella: 'bf_isabella',
  alice: 'bf_alice',
  lily: 'bf_lily',
  george: 'bm_george',
  fable: 'bm_fable',
  lewis: 'bm_lewis',
  daniel: 'bm_daniel',
};

export const KOKORO_VOICE_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.values(KOKORO_VOICE_IDS).map((voiceId) => {
    const raw = voiceId.split('_', 2)[1] ?? voiceId;
    return [voiceId, raw.charAt(0).toUpperCase() + raw.slice(1)];
  }),
);

export const KOKORO_TOKEN_NOTE =
  '💡 Customize pronunciation with Markdown link syntax and /slashes/ like [Kokoro](/kˈOkəɹO/)\n' +
  '💬 Adjust intonation with punctuation ;:,.!?—…"()“” or stress marks ˈ and ˌ\n' +
  '⬇️ Lower stress with [1 level](-1) or [2 levels](-2)\n' +
  '⬆️ Raise stress with [or](+2) (works best on less-stressed, usually short words)';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatTtsHelpHtml(prefix: string = '.'): string {
  const p = escapeHtml(prefix.charAt(0) || '.');
  const voiceLines = KOKORO_VOICE_LIST.map(
    ([name, flag], index) => `${index + 1}. ${flag} ${name}`,
  );
  voiceLines.push(`${KOKORO_VOICE_LIST.length + 1}. Edge TTS`);

  return (
    `<b>🎙 Text to speech · ${p}say / ${p}tts</b>\n\n` +
    `<b>Single voice</b>\n` +
    `<code>${p}say [-v voice] [-e] [-s speed] [-i] [-t] text</code>\n` +
    `<b>Multi voice</b>\n` +
    `<code>${p}say -m [-i] [-t] speaker lines</code>\n\n` +
    `<blockquote><b>Put options before the text.</b> Once text starts, everything after it is spoken literally. For example, <code>${p}say Adam -s 0.1 hello</code> speaks “Adam -s 0.1 hello”.\n\n` +
    `<code>-v</code> / <code>-voice</code> selects a voice (default: Adam).\n` +
    `<code>-e</code> / <code>--edge</code> selects Microsoft Edge TTS directly.\n` +
    `<code>-s</code> / <code>-speed</code> sets speed from 0.5 to 2 (default: 1; 0.9 means 90% speed).\n` +
    `<code>-m</code> / <code>-multi</code> enables speaker-labelled dialogue. Do not combine multi mode with global <code>-v</code>, <code>-e</code>, or <code>-s</code>; set speed per speaker, e.g. <code>Adam 0.8: Hello</code>.\n` +
    `<code>-i</code> / <code>-info</code> adds generation details (model, voices, input length, generation time, and speech duration) to the caption.\n` +
    `<code>-t</code> / <code>-transcript</code> sends the input text separately in a blockquote reply to the voice note.\n` +
    `When replying to a text message, you can omit the text; flags still work, e.g. <code>${p}say -v heart -i</code>.</blockquote>\n\n` +
    `<b>Examples</b>\n` +
    `<pre><code>1. ${p}say Hello, how are you?\n` +
    `2. ${p}tts -v heart -s 0.9 Hello there!\n` +
    `3. ${p}say -voice George Tell me a story.\n` +
    `4. ${p}say -e Good morning!\n` +
    `5. ${p}say -i This voice note includes generation info.\n` +
    `6. ${p}say -m\n` +
    `Adam: Hello bro, I am Adam. Who are you?\n` +
    `George: Bro, I am George.\n` +
    `7. ${p}say -m\n` +
    `Adam 0.5: I will speak slowly.\n` +
    `George 1.2: And I will answer faster.\n` +
    `8. ${p}say -m -i -t Adam: Info in caption. Heart: Transcript in reply.</code></pre>\n\n` +
    `<b>Kokoro voices</b>\n` +
    `<blockquote>${voiceLines.join('\n')}</blockquote>\n\n` +
    `<b>Kokoro pronunciation tips</b>\n` +
    `<blockquote>${escapeHtml(KOKORO_TOKEN_NOTE)}</blockquote>\n\n` +
    `<b>Edge TTS</b>\n` +
    `Edge TTS is separate from Kokoro and supports many languages. Select it with <code>-e</code> / <code>--edge</code>, <code>-v edge</code>, or use <code>edge:</code> as a speaker in multi mode. Configure the Edge voice in Settings → TTS &amp; Voice.`
  );
}

// ---------------------------------------------------------------------------
// Command & Dialogue Parsing
// ---------------------------------------------------------------------------

export interface ParsedTtsCommand {
  multi: boolean;
  voice: string; // Kokoro voice ID (e.g. 'am_adam') or 'edge'
  speed: number;
  info: boolean;
  transcript: boolean;
  text: string;
}

export interface TtsDialogueTurn {
  voice: string; // Kokoro voice ID or 'edge'
  speed: number;
  text: string;
}

export function validateSpeed(value: string | number): number {
  const speed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(speed)) {
    throw new Error('Speed must be a number from 0.5 to 2.');
  }
  if (speed < MIN_SPEED || speed > MAX_SPEED) {
    throw new Error('Speed must be between 0.5 and 2.');
  }
  return speed;
}

export function resolveTtsVoice(value: string): string {
  const key = value.trim().toLowerCase();
  if (key === 'edge' || key === 'edge tts' || key === 'edge-tts') {
    return EDGE_VOICE;
  }
  if (key in KOKORO_VOICE_IDS) {
    return KOKORO_VOICE_IDS[key];
  }
  // Also accept raw Kokoro IDs like 'af_heart' directly.
  if (key in KOKORO_VOICE_NAMES) {
    return key;
  }
  const choices = KOKORO_VOICE_LIST.map(([name]) => name.split(' ')[0]).join(', ');
  throw new Error(`Unknown voice '${value}'. Kokoro voices: ${choices}; Edge.`);
}

type TtsFlagSpec = {
  name: 'multi' | 'voice' | 'speed' | 'info' | 'transcript' | 'edge';
  takesValue: boolean;
  tokens: readonly string[];
};

const TTS_FLAGS: readonly TtsFlagSpec[] = [
  { name: 'multi', takesValue: false, tokens: ['-m', '-multi', '--multi'] },
  { name: 'voice', takesValue: true, tokens: ['-v', '-voice', '--voice'] },
  { name: 'edge', takesValue: false, tokens: ['-e', '-edge', '--edge'] },
  { name: 'speed', takesValue: true, tokens: ['-s', '-speed', '--speed'] },
  { name: 'info', takesValue: false, tokens: ['-i', '-info', '--info'] },
  { name: 'transcript', takesValue: false, tokens: ['-t', '-transcript', '--transcript'] },
];

/**
 * Parse leading TTS flags while preserving dialogue newlines and literal text.
 * Stops parsing flags at the first non-option token so e.g.
 * `.say Adam -s 0.1 hello` speaks "Adam -s 0.1 hello".
 */
export function parseTtsCommandArgs(
  raw: string,
  defaultVoice: string = 'adam',
): ParsedTtsCommand {
  let multi = false;
  let voiceRaw: string | null = null;
  let edgeFlag = false;
  let speedRaw: string | null = null;
  let info = false;
  let transcript = false;

  const seen = new Set<string>();
  let pos = 0;

  while (pos < raw.length) {
    while (pos < raw.length && /\s/.test(raw[pos])) {
      pos++;
    }
    if (pos >= raw.length) break;

    const rest = raw.slice(pos);
    const match = /^\S+/.exec(rest);
    if (!match) break;

    const token = match[0];
    const eqIndex = token.indexOf('=');
    const optionToken = eqIndex >= 0 ? token.slice(0, eqIndex) : token;
    const hasAttached = eqIndex >= 0;
    const attached = hasAttached ? token.slice(eqIndex + 1) : '';

    const flag = TTS_FLAGS.find((spec) => spec.tokens.includes(optionToken));
    if (!flag) {
      break;
    }

    if (seen.has(flag.name)) {
      throw new Error(`Option ${optionToken} was provided more than once.`);
    }

    let nextPos = pos + token.length;
    if (!flag.takesValue) {
      if (hasAttached) {
        throw new Error(`Option ${optionToken} does not take a value.`);
      }
      if (flag.name === 'multi') multi = true;
      else if (flag.name === 'info') info = true;
      else if (flag.name === 'transcript') transcript = true;
      else if (flag.name === 'edge') edgeFlag = true;
      pos = nextPos;
    } else {
      let value: string;
      if (hasAttached) {
        value = attached;
      } else {
        while (nextPos < raw.length && /\s/.test(raw[nextPos])) {
          nextPos++;
        }
        const valueMatch = /^\S+/.exec(raw.slice(nextPos));
        if (!valueMatch) {
          throw new Error(`Specify a value after ${optionToken}.`);
        }
        value = valueMatch[0];
        nextPos += value.length;
      }
      if (flag.name === 'voice') {
        voiceRaw = value;
      } else if (flag.name === 'speed') {
        speedRaw = value;
      }
      pos = nextPos;
    }

    seen.add(flag.name);
  }

  const text = raw.slice(pos).trim();

  if (edgeFlag && voiceRaw !== null) {
    throw new Error('Cannot combine -e/--edge with -v/--voice.');
  }

  const voiceSelected = voiceRaw !== null || edgeFlag;
  const speedSelected = speedRaw !== null;

  if (multi && (voiceSelected || speedSelected)) {
    throw new Error(
      'Multi mode cannot use global -v, -e, or -s; set the voice and optional speed on each speaker line.',
    );
  }

  const voice = edgeFlag
    ? EDGE_VOICE
    : resolveTtsVoice(voiceRaw ?? (defaultVoice || 'adam'));
  const speed = validateSpeed(speedSelected ? (speedRaw as string) : 1.0);

  return { multi, voice, speed, info, transcript, text };
}

/**
 * Parse multi-voice dialogue lines in format:
 *   Speaker [speed]: text
 */
export function parseTtsDialogue(text: string): TtsDialogueTurn[] {
  const turns: TtsDialogueTurn[] = [];
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1;
    const line = lines[i].trim();
    if (!line) continue;

    const colonIndex = line.indexOf(':');
    if (colonIndex < 0) {
      throw new Error(`Dialogue line ${lineNumber} must use 'Speaker: text'.`);
    }

    const label = line.slice(0, colonIndex).trim();
    const speech = line.slice(colonIndex + 1).trim();
    const labelParts = label ? label.split(/\s+/) : [];

    if (labelParts.length === 0) {
      throw new Error(`Dialogue line ${lineNumber} has no speaker name.`);
    }
    if (labelParts.length > 2) {
      throw new Error(
        `Dialogue line ${lineNumber}: use 'Speaker [speed]: text'.`,
      );
    }

    const speaker = resolveTtsVoice(labelParts[0]);
    const speed = labelParts.length === 2 ? validateSpeed(labelParts[1]) : 1.0;

    if (!speech) {
      throw new Error(
        `Dialogue line ${lineNumber} has no text after the speaker name.`,
      );
    }

    turns.push({ voice: speaker, speed, text: speech });
  }

  if (turns.length === 0) {
    throw new Error("Add at least one 'Speaker: text' line after -m.");
  }

  return turns;
}

// ---------------------------------------------------------------------------
// Kokoro 82M Gradio Space Client (SSE + HLS .m3u8 -> .aac segments)
// ---------------------------------------------------------------------------

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToHex(bytes);
}

export interface KokoroSynthesizeOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  abortSignal?: AbortSignal;
}

/**
 * Parse Gradio SSE text stream lines for the final playlist URL.
 * Works for both incremental chunks and complete buffered responses.
 */
export function parseGradioSseEvents(
  sseText: string,
  eventId: string,
): { playlistUrl: string | null; completed: boolean; failedReason: string | null } {
  let playlistUrl: string | null = null;
  let completed = false;
  let failedReason: string | null = null;

  for (const rawLine of sseText.split(/\r?\n/)) {
    if (!rawLine.startsWith('data: ')) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(rawLine.slice(6)) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (event.event_id != null && event.event_id !== eventId) {
      continue;
    }
    const msg = event.msg;
    if (msg === 'process_generating' || msg === 'process_completed') {
      const output = event.output as { data?: unknown[]; success?: boolean } | undefined;
      const first = output?.data?.[0] as { url?: unknown } | undefined;
      if (first && typeof first === 'object' && typeof first.url === 'string') {
        playlistUrl = first.url;
      }
    }
    if (msg === 'process_failed') {
      failedReason = 'Kokoro generation failed in the Space.';
      break;
    }
    if (msg === 'process_completed') {
      const output = event.output as { success?: boolean } | undefined;
      if (output && output.success === false) {
        failedReason = 'Kokoro generation failed in the Space.';
      } else {
        completed = true;
      }
      break;
    }
  }

  return { playlistUrl, completed, failedReason };
}

/**
 * Synthesize speech via the Kokoro 82M HuggingFace Gradio Space.
 * Returns raw `.aac` audio segments from the HLS playlist.
 */
export async function synthesizeKokoro(
  text: string,
  voiceId: string,
  speed: number,
  options: KokoroSynthesizeOptions = {},
): Promise<Uint8Array[]> {
  const baseUrl = (options.baseUrl || DEFAULT_KOKORO_URL).replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const sessionHash = randomHex(16);

  const joinRes = await fetchFn(`${baseUrl}/gradio_api/queue/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data: [text, voiceId, speed, false],
      fn_index: 6,
      session_hash: sessionHash,
    }),
    signal: options.abortSignal,
  });
  if (!joinRes.ok) {
    throw new Error(`Kokoro queue join failed (HTTP ${joinRes.status}).`);
  }
  const joinJson = (await joinRes.json()) as { event_id?: string };
  const eventId = joinJson.event_id;
  if (!eventId) {
    throw new Error('Kokoro did not return a queue event id.');
  }

  const sseRes = await fetchFn(
    `${baseUrl}/gradio_api/queue/data?session_hash=${encodeURIComponent(sessionHash)}`,
    {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      signal: options.abortSignal,
    },
  );
  if (!sseRes.ok) {
    throw new Error(`Kokoro event stream failed (HTTP ${sseRes.status}).`);
  }

  let playlistUrl: string | null = null;
  let failedReason: string | null = null;

  // Prefer streaming reader when supported, fall back to full text on Hermes fetch.
  if (sseRes.body && typeof sseRes.body.getReader === 'function') {
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lastNewline = buffer.lastIndexOf('\n');
        if (lastNewline < 0) continue;
        const completeChunk = buffer.slice(0, lastNewline + 1);
        buffer = buffer.slice(lastNewline + 1);
        const parsed = parseGradioSseEvents(completeChunk, eventId);
        if (parsed.playlistUrl) playlistUrl = parsed.playlistUrl;
        if (parsed.failedReason) {
          failedReason = parsed.failedReason;
          break;
        }
        if (parsed.completed) break;
      }
      if (!failedReason && buffer.trim()) {
        const parsed = parseGradioSseEvents(buffer, eventId);
        if (parsed.playlistUrl) playlistUrl = parsed.playlistUrl;
        if (parsed.failedReason) failedReason = parsed.failedReason;
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Ignore stream cancel errors.
      }
    }
  } else {
    const bodyText = await sseRes.text();
    const parsed = parseGradioSseEvents(bodyText, eventId);
    playlistUrl = parsed.playlistUrl;
    failedReason = parsed.failedReason;
  }

  if (failedReason) {
    throw new Error(failedReason);
  }
  if (!playlistUrl) {
    throw new Error('Kokoro returned no audio stream.');
  }

  const manifestRes = await fetchFn(playlistUrl, { signal: options.abortSignal });
  if (!manifestRes.ok) {
    throw new Error(`Kokoro playlist fetch failed (HTTP ${manifestRes.status}).`);
  }
  const manifestText = await manifestRes.text();
  const segmentUrls = manifestText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => new URL(line, playlistUrl as string).toString());

  if (segmentUrls.length === 0) {
    throw new Error('Kokoro returned an empty audio playlist.');
  }

  const segments: Uint8Array[] = [];
  for (const url of segmentUrls) {
    const segRes = await fetchFn(url, { signal: options.abortSignal });
    if (!segRes.ok) {
      throw new Error(`Kokoro audio segment fetch failed (HTTP ${segRes.status}).`);
    }
    segments.push(new Uint8Array(await segRes.arrayBuffer()));
  }

  return segments;
}

// ---------------------------------------------------------------------------
// Microsoft Edge ReadAloud Pure-TypeScript WebSocket Client
// ---------------------------------------------------------------------------

const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_CHROMIUM_FULL_VERSION = '130.0.2849.68';
const EDGE_SEC_MS_GEC_VERSION = `1-${EDGE_CHROMIUM_FULL_VERSION}`;
const EDGE_WSS_BASE =
  'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const WIN_EPOCH_OFFSET_SECONDS = 11644473600;
const EDGE_CHUNK_CHAR_LIMIT = 2800;

/**
 * Compute Microsoft Edge ReadAloud `Sec-MS-GEC` SHA-256 token (5-minute Windows FileTime bucket).
 * Matches `edge-tts` v7+ authentication protocol.
 */
export function generateSecMsGec(unixSeconds: number = Date.now() / 1000): string {
  let ticks = Math.floor(unixSeconds) + WIN_EPOCH_OFFSET_SECONDS;
  ticks -= ticks % 300;
  // Convert seconds to 100-nanosecond Windows FileTime intervals using BigInt to avoid float precision loss.
  const fileTimeTicks = BigInt(ticks) * 10_000_000n;
  const payload = `${fileTimeTicks.toString()}${EDGE_TRUSTED_CLIENT_TOKEN}`;
  const encoded = new TextEncoder().encode(payload);
  return bytesToHex(sha256(encoded)).toUpperCase();
}

export function formatEdgeRate(speed: number): string {
  const delta = Math.round((speed - 1) * 100);
  return `${delta >= 0 ? '+' : ''}${delta}%`;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function splitEdgeText(text: string, maxChars: number = EDGE_CHUNK_CHAR_LIMIT): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;
  while (remaining.length > maxChars) {
    let splitAt = remaining.lastIndexOf('\n', maxChars);
    if (splitAt < maxChars / 3) {
      splitAt = remaining.lastIndexOf('. ', maxChars);
      if (splitAt >= maxChars / 3) splitAt += 1;
    }
    if (splitAt < maxChars / 3) {
      splitAt = remaining.lastIndexOf(' ', maxChars);
    }
    if (splitAt <= 0) {
      splitAt = maxChars;
    }
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks.filter(Boolean);
}

export interface EdgeTtsOptions {
  edgeVoice?: string;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
  WebSocketCtor?: typeof WebSocket;
}

function concatUint8Arrays(arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrays) total += a.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

async function synthesizeEdgeChunk(
  text: string,
  voiceName: string,
  speed: number,
  options: EdgeTtsOptions,
): Promise<Uint8Array> {
  const WsCtor = options.WebSocketCtor ?? globalThis.WebSocket;
  if (!WsCtor) {
    throw new Error('WebSocket is unavailable in this runtime for Edge TTS.');
  }

  const connectionId = randomHex(16);
  const requestId = randomHex(16);
  const secMsGec = generateSecMsGec();
  const url =
    `${EDGE_WSS_BASE}?TrustedClientToken=${EDGE_TRUSTED_CLIENT_TOKEN}` +
    `&Sec-MS-GEC=${secMsGec}` +
    `&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}` +
    `&ConnectionId=${connectionId}`;

  const rate = formatEdgeRate(speed);
  const timestamp = new Date().toUTCString();
  const configPayload =
    `X-Timestamp:${timestamp}\r\n` +
    `Content-Type:application/json; charset=utf-8\r\n` +
    `Path:speech.config\r\n\r\n` +
    `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`;

  const ssmlPayload =
    `X-RequestId:${requestId}\r\n` +
    `Content-Type:application/ssml+xml\r\n` +
    `X-Timestamp:${timestamp}Z\r\n` +
    `Path:ssml\r\n\r\n` +
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
    `<voice name='${escapeXml(voiceName)}'>` +
    `<prosody pitch='+0Hz' rate='${rate}' volume='+0%'>${escapeXml(text)}</prosody>` +
    `</voice></speak>`;

  return await new Promise<Uint8Array>((resolve, reject) => {
    const audioChunks: Uint8Array[] = [];
    let settled = false;
    const timeoutMs = options.timeoutMs ?? 60_000;

    // Pass Edge headers via RN OkHttp WebSocket third argument when available,
    // gracefully falling back to standard 1-arg constructor.
    let ws: WebSocket;
    try {
      const RnWs = WsCtor as unknown as new (
        url: string,
        protocols?: string | string[] | null,
        opts?: { headers?: Record<string, string> },
      ) => WebSocket;
      ws = new RnWs(url, undefined, {
        headers: {
          Pragma: 'no-cache',
          'Cache-Control': 'no-cache',
          Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_CHROMIUM_FULL_VERSION} Safari/537.36 Edg/${EDGE_CHROMIUM_FULL_VERSION}`,
        },
      });
    } catch {
      ws = new WsCtor(url);
    }
    ws.binaryType = 'arraybuffer';

    const cleanup = () => {
      clearTimeout(timer);
      options.abortSignal?.removeEventListener('abort', onAbort);
      try {
        ws.close();
      } catch {
        // Ignore close errors.
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(concatUint8Arrays(audioChunks));
    };

    const onAbort = () => fail(new Error('Edge TTS synthesis aborted.'));
    if (options.abortSignal?.aborted) {
      onAbort();
      return;
    }
    options.abortSignal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      fail(new Error('Edge TTS synthesis timed out.'));
    }, timeoutMs);

    ws.onopen = () => {
      try {
        ws.send(configPayload);
        ws.send(ssmlPayload);
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    };

    ws.onerror = () => {
      fail(new Error('Edge TTS WebSocket connection error.'));
    };

    ws.onclose = (ev) => {
      if (!settled) {
        if (audioChunks.length > 0) {
          succeed();
        } else {
          fail(
            new Error(
              `Edge TTS closed before returning audio (code=${ev.code}${ev.reason ? `, ${ev.reason}` : ''}).`,
            ),
          );
        }
      }
    };

    const decoder = new TextDecoder();
    ws.onmessage = (event) => {
      const data = event.data;
      if (typeof data === 'string') {
        if (data.includes('Path:turn.end')) {
          succeed();
        }
        return;
      }

      let bytes: Uint8Array | null = null;
      if (data instanceof ArrayBuffer) {
        bytes = new Uint8Array(data);
      } else if (ArrayBuffer.isView(data)) {
        bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      }
      if (!bytes || bytes.byteLength < 2) return;

      const headerLen = (bytes[0] << 8) | bytes[1];
      const payloadOffset = 2 + headerLen;
      if (payloadOffset > bytes.byteLength) return;

      const headerText = decoder.decode(bytes.subarray(2, payloadOffset));
      if (headerText.includes('Path:audio') && payloadOffset < bytes.byteLength) {
        audioChunks.push(bytes.slice(payloadOffset));
      }
    };
  });
}

/**
 * Synthesize speech using Microsoft Edge TTS over WebSocket.
 * Returns raw MP3 bytes.
 */
export async function synthesizeEdgeTts(
  text: string,
  speed: number,
  options: EdgeTtsOptions = {},
): Promise<Uint8Array> {
  const voiceName = options.edgeVoice || DEFAULT_EDGE_VOICE;
  const chunks = splitEdgeText(text);
  const outputs: Uint8Array[] = [];
  for (const chunk of chunks) {
    const mp3 = await synthesizeEdgeChunk(chunk, voiceName, speed, options);
    if (mp3.byteLength > 0) {
      outputs.push(mp3);
    }
  }
  const combined = concatUint8Arrays(outputs);
  if (combined.byteLength === 0) {
    throw new Error('Edge TTS returned no audio.');
  }
  return combined;
}
