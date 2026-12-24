/**
 * NekoUB `.ai` / `.ask` plugin — OpenAI-compatible multi-provider chat with
 * ordered failover, HTTP 202 deferred polling, SSE streaming, per-chat persistent
 * model/system/history via `AiStore`, `-c N` recent chat context, web search
 * summarization (`.ai search`), direct Telegram HTML delivery, and optional
 * Assistant Bot inline delivery.
 *
 * ZERO imports from `react`, `react-native`, or `expo-*`.
 */
import type { Message, tl } from '@mtcute/core';
import { thtml } from '@mtcute/html-parser';
import type {
  AiChatSettings,
  AiHistoryMessage,
  AiProviderConfig,
  AiStore,
  NekoClient,
  Plugin,
  PluginContext,
} from '../../engine/types';
import {
  actorPrefix,
  errorMessage,
  escapeHtml,
  fullName,
  messageText,
  sleep,
  truncate,
} from '../core/helpers';
import { webSearch, type WebSearchResult } from './websearch';
import {
  type AiChatMessage,
  type AiTokenUsage,
  FREE_MESSAGE_LIMIT,
  MAX_AI_MESSAGES,
  MAX_CONTEXT_MESSAGES,
  MAX_REPLY_CONTEXT,
  PREMIUM_MESSAGE_LIMIT,
  RICH_MESSAGE_LIMIT_BYTES,
  RICH_MESSAGE_TRUNCATION,
  SHOW_MORE_VISIBLE_LIMIT,
  appendTokenUsage,
  buildPaginatedMessages,
  capUtf8Bytes,
  collapseLongAnswer,
  estimatePromptTokens,
  estimateTokens,
  formatReplyContext,
  formatTokenCount,
  prepareRichAnswer,
  renderMarkdownToTelegramHtml,
  splitAiChunks,
  splitHtmlSafe,
  stripMarkdown,
  utf8ByteLength,
  validateContextCount,
  visibleRichTextLength,
} from './ai-format';

export {
  type AiChatMessage,
  type AiTokenUsage,
  FREE_MESSAGE_LIMIT,
  MAX_AI_MESSAGES,
  MAX_CONTEXT_MESSAGES,
  MAX_REPLY_CONTEXT,
  PREMIUM_MESSAGE_LIMIT,
  RICH_MESSAGE_LIMIT_BYTES,
  RICH_MESSAGE_TRUNCATION,
  SHOW_MORE_VISIBLE_LIMIT,
  appendTokenUsage,
  buildPaginatedMessages,
  capUtf8Bytes,
  collapseLongAnswer,
  estimatePromptTokens,
  estimateTokens,
  formatReplyContext,
  formatTokenCount,
  prepareRichAnswer,
  renderMarkdownToTelegramHtml,
  splitAiChunks,
  splitHtmlSafe,
  stripMarkdown,
  utf8ByteLength,
  validateContextCount,
  visibleRichTextLength,
};

export const REQUEST_TIMEOUT_MS = 120_000;
export const MAX_HISTORY = 16; // 8 user/assistant exchanges
export const MAX_POLLS = 30;
export const SEARCH_RESULTS = 8;
export const INLINE_RESPONSE_TTL_MS = 300_000;
export const CONTEXT_PAGE_SIZE = 100;
export const STREAM_EDIT_INTERVAL_MS = 1000;
export const PAGINATION_DELAY_MS = 1500;
export const INLINE_MESSAGE_MAX_CHARS = 4096;

export const RICH_MARKDOWN_DIRECTIVE =
  'Write clear, well-structured Markdown answers using **bold**, *italic*, ~~strike~~, ' +
  '`inline code`, fenced code blocks with a language tag, headings, lists, blockquotes, ' +
  'and compact tables when comparing items. Keep simple answers concise and add depth when ' +
  'helpful. For long answers, organize sections cleanly.';

// ---------------------------------------------------------------------------
// Provider Resolution & Headers
// ---------------------------------------------------------------------------

/** Resolve ordered AI providers, applying an optional per-chat model override to slot 0. */
export function resolveProviders(
  providers: readonly AiProviderConfig[],
  modelOverride?: string | null,
): AiProviderConfig[] {
  const valid = providers
    .map((p) => ({
      id: p.id,
      name: p.name,
      url: (p.url ?? '').trim(),
      apiKey: (p.apiKey ?? '').trim(),
      model: (p.model ?? '').trim(),
    }))
    .filter((p) => p.url.length > 0);

  const override = (modelOverride ?? '').trim();
  if (valid.length > 0 && override) {
    valid[0] = { ...valid[0], model: override };
  }
  return valid;
}

export function buildProviderHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

export function extractCompletionContent(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0] as { message?: { content?: unknown } } | undefined;
  const content = first?.message?.content;
  return typeof content === 'string' && content.length > 0 ? content : null;
}

export async function extractHttpErrorMessage(response: Response): Promise<string> {
  let rawText = '';
  try {
    rawText = await response.text();
  } catch {
    return `HTTP ${response.status}`;
  }
  if (rawText) {
    try {
      const data = JSON.parse(rawText) as Record<string, unknown>;
      if (data && typeof data === 'object') {
        const err = data.error;
        if (err && typeof err === 'object') {
          const msg = (err as { message?: unknown }).message;
          if (typeof msg === 'string' && msg.trim()) return msg.trim();
          return JSON.stringify(err);
        }
        if (typeof err === 'string' && err.trim()) return err.trim();
        if (typeof data.message === 'string' && data.message.trim()) {
          return data.message.trim();
        }
      }
    } catch {
      // Fall through to plain response text snippet.
    }
    return rawText.slice(0, 500);
  }
  return `HTTP ${response.status}`;
}

// ---------------------------------------------------------------------------
// SSE Parsing (Pure Functions)
// ---------------------------------------------------------------------------

export interface SseDataEvent {
  done: boolean;
  delta: string | null;
  usage: AiTokenUsage | null;
}

/** Parse a single SSE line (`data: ...`). Returns null for comments, non-data lines, or malformed JSON. */
export function parseSseLine(line: string): SseDataEvent | null {
  const trimmed = line.replace(/\r$/, '');
  if (!trimmed.startsWith('data:')) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload) return null;
  if (payload === '[DONE]') {
    return { done: true, delta: null, usage: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  const usage =
    obj.usage && typeof obj.usage === 'object' && !Array.isArray(obj.usage)
      ? (obj.usage as AiTokenUsage)
      : null;

  let delta: string | null = null;
  const choices = obj.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const c0 = choices[0] as { delta?: { content?: unknown } } | undefined;
    const chunk = c0?.delta?.content;
    if (typeof chunk === 'string' && chunk.length > 0) {
      delta = chunk;
    }
  }
  return { done: false, delta, usage };
}

/** Parse an entire SSE text payload into delta chunks and final usage. */
export function parseSseText(sseText: string): {
  content: string;
  chunks: string[];
  usage: AiTokenUsage | null;
  sawDone: boolean;
} {
  const chunks: string[] = [];
  let usage: AiTokenUsage | null = null;
  let sawDone = false;

  for (const line of sseText.split('\n')) {
    const event = parseSseLine(line);
    if (!event) continue;
    if (event.done) {
      sawDone = true;
      break;
    }
    if (event.usage) usage = event.usage;
    if (event.delta) chunks.push(event.delta);
  }

  return {
    content: chunks.join(''),
    chunks,
    usage,
    sawDone,
  };
}

/** Stream-parse a Fetch Response SSE body (ReadableStream or fallback text). */
export async function consumeSseResponse(
  response: Response,
  onDelta: (delta: string, accumulated: string) => Promise<void> | void,
): Promise<{ content: string; usage: AiTokenUsage | null }> {
  const parts: string[] = [];
  let usage: AiTokenUsage | null = null;

  const processLine = async (line: string): Promise<boolean> => {
    const event = parseSseLine(line);
    if (!event) return false;
    if (event.done) return true;
    if (event.usage) usage = event.usage;
    if (event.delta) {
      parts.push(event.delta);
      await onDelta(event.delta, parts.join(''));
    }
    return false;
  };

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finished = false;
    try {
      while (!finished) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          if (await processLine(line)) {
            finished = true;
            break;
          }
          newlineIdx = buffer.indexOf('\n');
        }
      }
      if (!finished) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          await processLine(buffer);
        }
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    const fullText = await response.text();
    for (const line of fullText.split('\n')) {
      if (await processLine(line)) break;
    }
  }

  return { content: parts.join(''), usage };
}

// ---------------------------------------------------------------------------
// Completion & Ordered Failover with HTTP 202 Deferred Polling
// ---------------------------------------------------------------------------

export interface CompletionResult {
  content: string | null;
  error: string | null;
  usage: AiTokenUsage | null;
  provider: AiProviderConfig | null;
}

export interface CompletionOptions {
  timeoutMs?: number;
  maxPolls?: number;
  signal?: AbortSignal;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  fetchFn?: typeof fetch;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

function resolveDeferredUrl(apiUrl: string, resultUrl: string): string {
  if (/^https?:\/\//i.test(resultUrl)) return resultUrl;
  const origin = new URL(apiUrl).origin;
  const path = resultUrl.startsWith('/') ? resultUrl : `/${resultUrl}`;
  return `${origin}${path}`;
}

async function pollDeferredResponse(
  initialResponse: Response,
  provider: AiProviderConfig,
  opts: Required<Pick<CompletionOptions, 'timeoutMs' | 'maxPolls' | 'sleepFn' | 'fetchFn'>> & {
    signal?: AbortSignal;
  },
): Promise<{ response: Response | null; error: string | null }> {
  let info: Record<string, unknown> = {};
  try {
    const parsed = await initialResponse.json();
    if (parsed && typeof parsed === 'object') {
      info = parsed as Record<string, unknown>;
    }
  } catch {
    info = {};
  }

  const rawResultUrl =
    typeof info.result_url === 'string' && info.result_url.trim()
      ? info.result_url.trim()
      : `/v1/requests/${String(info.id ?? '')}`;
  const pollUrl = resolveDeferredUrl(provider.url, rawResultUrl);
  let delaySeconds = Number(info.retry_after);
  if (!Number.isFinite(delaySeconds) || delaySeconds <= 0) delaySeconds = 5;

  for (let attempt = 0; attempt < opts.maxPolls; attempt++) {
    await opts.sleepFn(Math.max(1, delaySeconds) * 1000, opts.signal);
    const pollRes = await fetchWithTimeout(
      pollUrl,
      { method: 'GET', headers: buildProviderHeaders(provider.apiKey) },
      opts.timeoutMs,
      opts.signal,
      opts.fetchFn,
    );
    if (pollRes.status === 202) {
      try {
        const pollInfo = (await pollRes.json()) as Record<string, unknown>;
        const nextDelay = Number(pollInfo?.retry_after);
        if (Number.isFinite(nextDelay) && nextDelay > 0) {
          delaySeconds = nextDelay;
        }
      } catch {
        // Keep previous retry_after.
      }
      continue;
    }
    return { response: pollRes, error: null };
  }

  return { response: null, error: 'Timed out waiting for the deferred response.' };
}

async function parseCompletionResponse(
  response: Response,
  provider: AiProviderConfig,
): Promise<{ ok: true; result: CompletionResult } | { ok: false; error: string }> {
  if (response.status !== 200) {
    return { ok: false, error: await extractHttpErrorMessage(response) };
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return { ok: false, error: 'The endpoint returned a non-JSON response.' };
  }

  const content = extractCompletionContent(data);
  if (!content) {
    if (data && typeof data === 'object' && 'error' in data) {
      const errField = (data as { error: unknown }).error;
      const errMsg =
        errField && typeof errField === 'object' && 'message' in errField
          ? String((errField as { message: unknown }).message)
          : String(errField);
      return { ok: false, error: errMsg || 'The model returned an empty response.' };
    }
    return { ok: false, error: 'The model returned an empty response.' };
  }

  const rawUsage = (data as { usage?: unknown }).usage;
  const usage =
    rawUsage && typeof rawUsage === 'object' && !Array.isArray(rawUsage)
      ? (rawUsage as AiTokenUsage)
      : null;

  return {
    ok: true,
    result: { content, error: null, usage, provider },
  };
}

/**
 * Send a chat completion request with ordered failover across `providers` and
 * automatic HTTP 202 deferred polling.
 */
export async function completeChat(
  providers: readonly AiProviderConfig[],
  messages: readonly AiChatMessage[],
  options: CompletionOptions = {},
): Promise<CompletionResult> {
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxPolls = options.maxPolls ?? MAX_POLLS;
  const sleepFn = options.sleepFn ?? sleep;
  const fetchFn = options.fetchFn ?? fetch;

  let lastError: string | null = null;

  for (const provider of providers) {
    try {
      const endpoint = `${provider.url.replace(/\/+$/, '')}/chat/completions`;
      let response = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: buildProviderHeaders(provider.apiKey),
          body: JSON.stringify({ model: provider.model, messages }),
        },
        timeoutMs,
        options.signal,
        fetchFn,
      );

      if (response.status === 202) {
        const polled = await pollDeferredResponse(response, provider, {
          timeoutMs,
          maxPolls,
          sleepFn,
          fetchFn,
          signal: options.signal,
        });
        if (!polled.response) {
          lastError = polled.error ?? 'Timed out waiting for the deferred response.';
          continue;
        }
        response = polled.response;
      }

      const parsed = await parseCompletionResponse(response, provider);
      if (parsed.ok) return parsed.result;
      lastError = parsed.error;
    } catch (err) {
      lastError = `Request failed: ${errorMessage(err)}`;
    }
  }

  return {
    content: null,
    error: lastError ?? 'The AI request failed.',
    usage: null,
    provider: null,
  };
}

/**
 * Stream an OpenAI-compatible SSE chat completion with ordered failover before
 * the first chunk is emitted, and HTTP 202 deferred polling fallback.
 */
export async function streamCompleteChat(
  providers: readonly AiProviderConfig[],
  messages: readonly AiChatMessage[],
  onDelta: (delta: string, accumulated: string) => Promise<void> | void,
  options: CompletionOptions = {},
): Promise<CompletionResult> {
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxPolls = options.maxPolls ?? MAX_POLLS;
  const sleepFn = options.sleepFn ?? sleep;
  const fetchFn = options.fetchFn ?? fetch;

  let lastError: string | null = null;

  for (const provider of providers) {
    let accumulated = '';
    let latestUsage: AiTokenUsage | null = null;
    try {
      const endpoint = `${provider.url.replace(/\/+$/, '')}/chat/completions`;
      const response = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: buildProviderHeaders(provider.apiKey),
          body: JSON.stringify({ model: provider.model, messages, stream: true }),
        },
        timeoutMs,
        options.signal,
        fetchFn,
      );

      if (response.status === 202) {
        const polled = await pollDeferredResponse(response, provider, {
          timeoutMs,
          maxPolls,
          sleepFn,
          fetchFn,
          signal: options.signal,
        });
        if (!polled.response) {
          lastError = polled.error ?? 'Timed out waiting for the deferred response.';
          continue;
        }
        const parsed = await parseCompletionResponse(polled.response, provider);
        if (parsed.ok && parsed.result.content) {
          await onDelta(parsed.result.content, parsed.result.content);
          return parsed.result;
        }
        lastError = parsed.ok ? 'The model returned an empty response.' : parsed.error;
        continue;
      }

      if (response.status !== 200) {
        lastError = await extractHttpErrorMessage(response);
        continue;
      }

      const streamed = await consumeSseResponse(response, async (delta, acc) => {
        accumulated = acc;
        await onDelta(delta, acc);
      });
      latestUsage = streamed.usage;

      if (streamed.content) {
        return {
          content: streamed.content,
          error: null,
          usage: streamed.usage,
          provider,
        };
      }
      lastError = 'The model returned an empty response.';
    } catch (err) {
      const errText = `Request failed: ${errorMessage(err)}`;
      if (accumulated.length > 0) {
        // Mid-stream failure: return partial output rather than starting over on another provider.
        return {
          content: accumulated,
          error: errText,
          usage: latestUsage,
          provider,
        };
      }
      lastError = errText;
    }
  }

  return {
    content: null,
    error: lastError ?? 'The AI request failed.',
    usage: null,
    provider: null,
  };
}

// ---------------------------------------------------------------------------
// Inline Response Staging (Optional Assistant Bot Path)
// ---------------------------------------------------------------------------

interface StagedInlineResponse {
  expiresAt: number;
  html: string;
}

const inlineResponses = new Map<string, StagedInlineResponse>();

function randomUrlSafeToken(byteLen = 24): string {
  const bytes = new Uint8Array(byteLen);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLen; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let s = '';
  for (const b of bytes) {
    s += b.toString(16).padStart(2, '0');
  }
  return s;
}

export function stageInlineResponse(
  html: string,
  ttlMs: number = INLINE_RESPONSE_TTL_MS,
  nowMs: number = Date.now(),
): string {
  for (const [k, v] of inlineResponses.entries()) {
    if (v.expiresAt <= nowMs) inlineResponses.delete(k);
  }
  const key = randomUrlSafeToken(16);
  inlineResponses.set(key, { expiresAt: nowMs + ttlMs, html });
  return key;
}

export function takeInlineResponse(key: string, nowMs: number = Date.now()): string | null {
  const entry = inlineResponses.get(key);
  if (!entry) return null;
  inlineResponses.delete(key);
  if (entry.expiresAt <= nowMs) return null;
  return entry.html;
}

// ---------------------------------------------------------------------------
// Per-Chat Fallback Store (when engine.stores.ai is absent in minimal tests)
// ---------------------------------------------------------------------------

function createMemoryAiStore(): AiStore {
  const settings = new Map<number, AiChatSettings>();
  const history = new Map<number, AiHistoryMessage[]>();
  return {
    async getChatSettings(chatId) {
      return settings.get(chatId) ?? null;
    },
    async setChatModel(chatId, model) {
      const prev = settings.get(chatId);
      settings.set(chatId, {
        chatId,
        model,
        systemPrompt: prev?.systemPrompt ?? null,
        updatedAt: Date.now(),
      });
    },
    async setChatSystemPrompt(chatId, systemPrompt) {
      const prev = settings.get(chatId);
      settings.set(chatId, {
        chatId,
        model: prev?.model ?? null,
        systemPrompt,
        updatedAt: Date.now(),
      });
    },
    async getHistory(chatId, limit = MAX_HISTORY) {
      const items = history.get(chatId) ?? [];
      return items.slice(-limit);
    },
    async appendHistory(chatId, role, content, maxMessages = MAX_HISTORY) {
      const items = history.get(chatId) ?? [];
      items.push({ chatId, role, content, createdAt: Date.now() });
      if (items.length > maxMessages) {
        items.splice(0, items.length - maxMessages);
      }
      history.set(chatId, items);
    },
    async clearHistory(chatId) {
      history.delete(chatId);
    },
  };
}

const fallbackStore = createMemoryAiStore();

function getAiStore(ctx: PluginContext): AiStore {
  return ctx.engine?.stores?.ai ?? fallbackStore;
}

// ---------------------------------------------------------------------------
// Chat Helpers (Premium Detection, Recent Context, Paginated Delivery)
// ---------------------------------------------------------------------------

async function isAccountPremium(client: NekoClient): Promise<boolean> {
  try {
    const me = await client.getMe();
    return Boolean(me?.isPremium);
  } catch {
    return false;
  }
}

function senderDisplayName(msg: Message): string {
  const sender = (msg as unknown as {
    sender?: {
      firstName?: string | null;
      lastName?: string | null;
      displayName?: string | null;
      title?: string | null;
    } | null;
  }).sender;
  if (!sender) return 'Unknown';
  const combined = fullName(sender.firstName, sender.lastName);
  return combined || sender.displayName || sender.title || 'Unknown';
}

/** Paged history scan collecting the last `count` non-empty text/caption messages before the command. */
export async function fetchRecentContext(
  client: NekoClient,
  chatId: number,
  beforeMessageId: number,
  count: number,
): Promise<string> {
  const target = Math.min(Math.max(0, count), MAX_CONTEXT_MESSAGES);
  if (target === 0) return '';

  const collected: string[] = [];
  let offsetId = beforeMessageId;

  while (collected.length < target) {
    const batch = await client.getHistory(chatId, {
      limit: CONTEXT_PAGE_SIZE,
      offsetId,
    });
    if (!batch || batch.length === 0) break;

    let oldestId = Infinity;
    for (const item of batch) {
      if (item.id < oldestId) oldestId = item.id;
    }
    if (!Number.isFinite(oldestId) || oldestId >= offsetId) break;
    offsetId = oldestId;

    for (const item of batch) {
      if (item.id === beforeMessageId) continue;
      const text = messageText(item).trim();
      if (!text) continue;
      collected.push(`${senderDisplayName(item)}: ${text}`);
      if (collected.length >= target) break;
    }
  }

  return collected.reverse().join('\n');
}

async function editOrRespond(
  ctx: PluginContext,
  target: Message | null,
  html: string,
): Promise<Message | null> {
  if (target) {
    try {
      return await ctx.client.editMessage({
        chatId: ctx.chatId,
        message: target.id,
        text: html,
        parseMode: 'html',
        disableWebPreview: true,
      });
    } catch {
      // Fallback to responding with a new message if edit failed.
    }
  }
  const sent = await ctx.respond(html, {
    parseMode: 'html',
    disableWebPreview: true,
    split: false,
  });
  return sent[0] ?? null;
}

async function deliverPaginatedDirect(
  ctx: PluginContext,
  opts: {
    body: string;
    question?: string;
    isHtml: boolean;
    robotPrefix?: boolean;
    editTarget?: Message | null;
    paginationDelayMs?: number;
  },
): Promise<void> {
  const isPremium = await isAccountPremium(ctx.client);
  const pages = buildPaginatedMessages({
    body: opts.body,
    question: opts.question,
    isPremium,
    isHtml: opts.isHtml,
    robotPrefix: opts.robotPrefix,
    useBlockquote: true,
  });

  const delayMs = opts.paginationDelayMs ?? PAGINATION_DELAY_MS;
  for (let i = 0; i < pages.length; i++) {
    const pageHtml = pages[i];
    if (i === 0) {
      await editOrRespond(ctx, opts.editTarget ?? null, pageHtml);
    } else {
      if (delayMs > 0) await sleep(delayMs);
      await ctx.send(pageHtml, {
        replyTo: ctx.message.id,
        parseMode: 'html',
        disableWebPreview: true,
        split: false,
      });
    }
  }
}

async function tryDeliverViaInlineBot(
  ctx: PluginContext,
  renderedHtml: string,
): Promise<boolean> {
  if (!ctx.botClient) return false;
  // Inline bot text messages are limited to 4096 chars.
  const plainLen = renderedHtml.replace(/<[^>]+>/g, '').length;
  if (plainLen > INLINE_MESSAGE_MAX_CHARS) return false;

  const key = stageInlineResponse(renderedHtml);
  try {
    const botInfo = await ctx.botClient.getMe();
    if (!botInfo?.username) {
      takeInlineResponse(key);
      return false;
    }
    const results = await ctx.client.getInlineBotResults({
      bot: botInfo.username,
      peer: ctx.chatId,
      query: `ai.${key}`,
    });
    if (!results?.results?.length) {
      takeInlineResponse(key);
      return false;
    }
    await ctx.client.sendInlineBotResult({
      peer: ctx.chatId,
      queryId: results.queryId,
      resultId: results.results[0].id,
      replyTo: ctx.message.id,
    });
    return true;
  } catch (err) {
    takeInlineResponse(key);
    ctx.log('WARNING', `[AI] inline delivery failed, falling back to direct: ${errorMessage(err)}`);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Subcommand: `.ai search <query>`
// ---------------------------------------------------------------------------

async function handleAiSearch(
  ctx: PluginContext,
  query: string,
  providers: readonly AiProviderConfig[],
): Promise<void> {
  const [statusMsg] = await ctx.respond(
    `🔎 Searching the web for <b>${escapeHtml(query)}</b>…`,
    { parseMode: 'html', disableWebPreview: true },
  );

  let results: WebSearchResult[];
  try {
    results = await webSearch(ctx.config, query, SEARCH_RESULTS);
  } catch (err) {
    const name = err instanceof Error ? err.name : 'Error';
    await editOrRespond(
      ctx,
      statusMsg ?? null,
      `❌ Search failed: <code>${escapeHtml(name)}</code>\n${escapeHtml(errorMessage(err))}`,
    );
    return;
  }

  if (!results || results.length === 0) {
    await editOrRespond(
      ctx,
      statusMsg ?? null,
      `😿 No search results for <b>${escapeHtml(query)}</b>.`,
    );
    return;
  }

  if (providers.length === 0) {
    await editOrRespond(
      ctx,
      statusMsg ?? null,
      '❌ No AI provider configured. Add one in NekoUB Settings → AI.',
    );
    return;
  }

  const blocks = results.map(
    (r, idx) => `[${idx + 1}] ${r.title}\nURL: ${r.url}\n${r.snippet}`,
  );
  const searchMessages: AiChatMessage[] = [
    {
      role: 'system',
      content:
        'You are a research assistant. Using ONLY the numbered search results provided, ' +
        "write a concise, well-structured answer to the user's query. Cite sources inline " +
        'with their [n] markers. Never invent facts or sources. ' +
        RICH_MARKDOWN_DIRECTIVE,
    },
    {
      role: 'user',
      content:
        `Query: ${query}\n\n` +
        `Search results:\n${blocks.join('\n\n')}\n\n` +
        'Summarize the answer and cite sources as [n].',
    },
  ];

  await editOrRespond(ctx, statusMsg ?? null, '🤖 Summarizing…');

  const completion = await completeChat(providers, searchMessages);
  if (completion.error || !completion.content) {
    await editOrRespond(
      ctx,
      statusMsg ?? null,
      `❌ ${escapeHtml(completion.error ?? 'The AI request failed.')}`,
    );
    return;
  }

  const body = stripMarkdown(completion.content);
  const sources = results
    .map((r, idx) => `${idx + 1}. ${r.title}\n   ${r.url}`)
    .join('\n');
  const fullText = `🔎 ${query}\n\n${body}\n\nSources\n${sources}`;

  await deliverPaginatedDirect(ctx, {
    body: fullText,
    question: query,
    isHtml: false,
    robotPrefix: true,
    editTarget: statusMsg ?? null,
  });
}

// ---------------------------------------------------------------------------
// Streaming Delivery (`-s` / `--stream`)
// ---------------------------------------------------------------------------

async function handleStreamPrompt(
  ctx: PluginContext,
  store: AiStore,
  providers: readonly AiProviderConfig[],
  messages: readonly AiChatMessage[],
  rawPrompt: string,
): Promise<void> {
  const [statusMsg] = await ctx.respond('🤖 Thinking…', {
    parseMode: 'html',
    disableWebPreview: true,
  });

  const isPremium = await isAccountPremium(ctx.client);
  const previewLimit = (isPremium ? PREMIUM_MESSAGE_LIMIT : FREE_MESSAGE_LIMIT) - 120;

  let lastEditAt = 0;
  let lastPreviewText = '';
  const startedAt = Date.now();

  const onDelta = async (_delta: string, accumulated: string): Promise<void> => {
    const now = Date.now();
    if (!statusMsg || now - lastEditAt < STREAM_EDIT_INTERVAL_MS) return;
    lastEditAt = now;
    const previewHtml =
      renderMarkdownToTelegramHtml(truncate(accumulated, previewLimit, '…')) + ' ▍';
    if (previewHtml === lastPreviewText) return;
    lastPreviewText = previewHtml;
    try {
      await ctx.client.editMessage({
        chatId: ctx.chatId,
        message: statusMsg.id,
        text: previewHtml,
        parseMode: 'html',
        disableWebPreview: true,
      });
    } catch {
      // Ignore transient edit/rate-limit errors during live streaming.
    }
  };

  const result = await streamCompleteChat(providers, messages, onDelta);
  const elapsedSeconds = (Date.now() - startedAt) / 1000;

  if (!result.content && result.error) {
    await editOrRespond(
      ctx,
      statusMsg ?? null,
      `❌ ${escapeHtml(result.error)}`,
    );
    return;
  }

  const baseContent = result.content ?? '';
  await store.appendHistory(ctx.chatId, 'user', rawPrompt, MAX_HISTORY);
  await store.appendHistory(ctx.chatId, 'assistant', baseContent, MAX_HISTORY);

  let finalMarkdown = appendTokenUsage(baseContent, result.usage, {
    elapsedSeconds,
    promptEstimate: estimatePromptTokens(messages),
  });
  if (result.error) {
    finalMarkdown =
      (finalMarkdown ? `${finalMarkdown}\n\n` : '') +
      `<details><summary>❌ Error occurred</summary>${result.error}</details>`;
  }

  const prepared = prepareRichAnswer(finalMarkdown);
  const renderedHtml = renderMarkdownToTelegramHtml(prepared);

  await deliverPaginatedDirect(ctx, {
    body: renderedHtml,
    isHtml: true,
    editTarget: statusMsg ?? null,
  });
}

// ---------------------------------------------------------------------------
// Main Command Handler
// ---------------------------------------------------------------------------

async function aiCommandHandler(ctx: PluginContext): Promise<void> {
  const prefix = actorPrefix(ctx);
  const store = getAiStore(ctx);

  let contextCount = 0;
  let streamRequested = false;
  try {
    const rawContext = ctx.options.getNumber('context');
    contextCount = validateContextCount(rawContext);
    streamRequested = ctx.options.getBoolean('stream', false);
  } catch (err) {
    await ctx.respond(`❌ ${escapeHtml(errorMessage(err))}`, { parseMode: 'html' });
    return;
  }

  const arg = ctx.options.positional.join(' ').trim();
  const lowered = arg.toLowerCase();

  const chatSettings = await store.getChatSettings(ctx.chatId);
  const providers = resolveProviders(ctx.config.aiProviders, chatSettings?.model);
  const activeModel =
    chatSettings?.model || providers[0]?.model || '(not configured)';
  const activeSystem = (
    chatSettings?.systemPrompt ||
    ctx.config.aiSystemPrompt ||
    ''
  ).trim();

  // --- Subcommand: help ---
  if (lowered === 'help' || lowered === '?' || lowered === '-h' || lowered === '--help') {
    const p = escapeHtml(prefix);
    await ctx.respond(
      `🤖 <b>AI chat</b>\n\n` +
        `<code>${p}ai &lt;prompt&gt;</code> - ask the model\n` +
        `<code>${p}ai -c &lt;N&gt; &lt;prompt&gt;</code> - include the last N text messages\n` +
        `<code>${p}ai -s &lt;prompt&gt;</code> - stream the response\n` +
        `<code>${p}ai</code> (reply) - use the replied message\n` +
        `<code>${p}ai &lt;prompt&gt;</code> (reply) - add reply as context\n` +
        `<code>${p}ai reset</code> - clear conversation\n` +
        `<code>${p}ai search &lt;query&gt;</code> - web results + summary\n` +
        `<code>${p}ai model [name]</code> - show/set model\n` +
        `<code>${p}ai sys [text]</code> - show/set system prompt\n\n` +
        `Model: <code>${escapeHtml(activeModel)}</code>`,
      { parseMode: 'html', disableWebPreview: true },
    );
    return;
  }

  // --- Subcommand: reset / clear / forget ---
  if (lowered === 'reset' || lowered === 'clear' || lowered === 'forget') {
    await store.clearHistory(ctx.chatId);
    await ctx.respond('🧹 Conversation cleared.', { parseMode: 'html' });
    return;
  }

  // --- Subcommand: model [name] ---
  if (lowered === 'model' || lowered.startsWith('model ')) {
    const newModel = arg.slice(5).trim();
    if (newModel) {
      await store.setChatModel(ctx.chatId, newModel);
      await ctx.respond(`✅ Model set to <code>${escapeHtml(newModel)}</code>`, {
        parseMode: 'html',
      });
    } else {
      await ctx.respond(`Model: <code>${escapeHtml(activeModel)}</code>`, {
        parseMode: 'html',
      });
    }
    return;
  }

  // --- Subcommand: sys / system [text] ---
  if (
    lowered === 'sys' ||
    lowered.startsWith('sys ') ||
    lowered === 'system' ||
    lowered.startsWith('system ')
  ) {
    const newSys = lowered.startsWith('system')
      ? arg.slice(6).trim()
      : arg.slice(3).trim();
    if (newSys) {
      await store.setChatSystemPrompt(ctx.chatId, newSys);
      await ctx.respond(`✅ System prompt set to:\n<i>${escapeHtml(newSys)}</i>`, {
        parseMode: 'html',
      });
    } else {
      await ctx.respond(`System prompt:\n<i>${escapeHtml(activeSystem)}</i>`, {
        parseMode: 'html',
      });
    }
    return;
  }

  // --- Subcommand: search [query] ---
  if (lowered === 'search' || lowered.startsWith('search ')) {
    let query = arg.slice(6).trim();
    if (!query) {
      const reply = await ctx.getReply();
      query = formatReplyContext(reply);
    }
    if (!query) {
      await ctx.respond(
        `🔎 Usage: <code>${escapeHtml(prefix)}ai search &lt;query&gt;</code>`,
        { parseMode: 'html' },
      );
      return;
    }
    await handleAiSearch(ctx, query, providers);
    return;
  }

  // --- Standard prompt flow ---
  const reply = await ctx.getReply();
  const replyText = formatReplyContext(reply);
  if (!arg && !replyText) {
    const p = escapeHtml(prefix);
    await ctx.respond(
      `🤖 Usage: <code>${p}ai &lt;prompt&gt;</code> (or reply to a message) · <code>${p}ai help</code>`,
      { parseMode: 'html' },
    );
    return;
  }

  let prompt = arg;
  if (contextCount > 0) {
    await ctx.react('👀');
    try {
      const recent = await fetchRecentContext(
        ctx.client,
        ctx.chatId,
        ctx.message.id,
        contextCount,
      );
      if (recent) {
        prompt = `Recent chat messages:\n${recent}\n\n${prompt}`.trim();
      }
    } catch (err) {
      ctx.log('WARNING', `[AI] failed to fetch recent context: ${errorMessage(err)}`);
    }
  }

  if (replyText) {
    prompt =
      `Supplemental context (replied message):\n${replyText}\n\n` +
      (prompt || 'Summarize or respond to the above.');
  }

  if (providers.length === 0) {
    await ctx.respond(
      '❌ No AI provider configured. Add one in NekoUB Settings → AI.',
      { parseMode: 'html' },
    );
    return;
  }

  const history = await store.getHistory(ctx.chatId, MAX_HISTORY);
  const systemContent = activeSystem
    ? `${activeSystem}\n\n${RICH_MARKDOWN_DIRECTIVE}`
    : RICH_MARKDOWN_DIRECTIVE;

  const messages: AiChatMessage[] = [
    { role: 'system', content: systemContent },
    ...history.map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: prompt },
  ];

  await ctx.react('👨‍💻');

  if (streamRequested) {
    await handleStreamPrompt(ctx, store, providers, messages, prompt);
    return;
  }

  const startedAt = Date.now();
  const result = await completeChat(providers, messages);
  const elapsedSeconds = (Date.now() - startedAt) / 1000;

  if (result.error || !result.content) {
    await ctx.respond(`❌ ${escapeHtml(result.error ?? 'The AI request failed.')}`, {
      parseMode: 'html',
    });
    return;
  }

  await store.appendHistory(ctx.chatId, 'user', prompt, MAX_HISTORY);
  await store.appendHistory(ctx.chatId, 'assistant', result.content, MAX_HISTORY);

  const withUsage = appendTokenUsage(result.content, result.usage, {
    elapsedSeconds,
    promptEstimate: estimatePromptTokens(messages),
  });
  const prepared = prepareRichAnswer(withUsage);
  const renderedHtml = renderMarkdownToTelegramHtml(prepared);

  if (ctx.botClient) {
    const deliveredInline = await tryDeliverViaInlineBot(ctx, renderedHtml);
    if (deliveredInline) return;
  }

  await deliverPaginatedDirect(ctx, {
    body: renderedHtml,
    isHtml: true,
  });
}

// ---------------------------------------------------------------------------
// Plugin Definition
// ---------------------------------------------------------------------------

export const aiPlugin: Plugin = {
  id: 'ai',
  displayName: 'AI Chat',
  category: 'AI & Tools',
  description: 'Chat with the configured AI model and search the web.',
  disabledReason(config) {
    return config.aiProviders.length > 0
      ? null
      : 'Add at least one AI provider in Plugin Configuration';
  },
  commands: [
    {
      trigger: 'ai',
      aliases: ['ask'],
      description:
        'Send a prompt to the configured AI model. Reply to a message to include it as context, ' +
        'or use subcommands search, reset, model, and sys.',
      usage: '.ai [-c N] [-s] <prompt> | search <query> | reset | model [name] | sys [text] | help',
      sudo: true,
      share: true,
      grantable: true,
      options: [
        {
          name: 'context',
          short: 'c',
          long: 'context',
          type: 'int',
          metavar: 'N',
          description: 'Include the last N text messages as context (1..100).',
        },
        {
          name: 'stream',
          short: 's',
          long: 'stream',
          action: 'store_true',
          description: 'Stream the response live.',
        },
      ],
      examples: [
        { command: '{cmd} Explain this error', description: 'Ask the configured model a direct question.' },
        { command: '{cmd} -c 10 Explain this error', description: 'Include the last 10 text messages as context.' },
        { command: '{cmd} -s Explain this error', description: 'Stream the answer live.' },
        { command: '{cmd} search latest TypeScript release', description: 'Search the web and summarize with sources.' },
        { command: '{cmd} reset', description: 'Clear the saved conversation for this chat.' },
      ],
      handler: aiCommandHandler,
    },
  ],
  botInlineQueries: [
    {
      id: 'ai-inline',
      prefix: 'ai.',
      public: true,
      handler: async (qCtx) => {
        const key = qCtx.query.slice('ai.'.length);
        const stagedHtml = takeInlineResponse(key);
        const results: tl.TypeInputBotInlineResult[] = [];
        if (stagedHtml !== null) {
          const parsed = thtml(stagedHtml);
          results.push({
            _: 'inputBotInlineResult',
            id: key.slice(0, 64),
            type: 'article',
            title: 'AI response',
            sendMessage: {
              _: 'inputBotInlineMessageText',
              message: parsed.text,
              entities: parsed.entities,
              noWebpage: true,
            },
          });
        }
        await qCtx.botClient.call({
          _: 'messages.setInlineBotResults',
          queryId: qCtx.queryId,
          results,
          cacheTime: 0,
          private: true,
        });
      },
    },
  ],
};
