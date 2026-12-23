import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, tl } from '@mtcute/core';
import type {
  AiChatSettings,
  AiHistoryMessage,
  AiProviderConfig,
  AiStore,
  NekoClient,
} from '../../src/engine/types';
import { fakeMessage, mockContext, parsedOptions } from './helpers/mock';

const mockWebSearch = vi.fn();
vi.mock('../../src/plugins/ai-web/websearch', () => ({
  webSearch: (...args: unknown[]) => mockWebSearch(...args),
}));

import {
  FREE_MESSAGE_LIMIT,
  MAX_AI_MESSAGES,
  MAX_HISTORY,
  PREMIUM_MESSAGE_LIMIT,
  RICH_MESSAGE_LIMIT_BYTES,
  RICH_MESSAGE_TRUNCATION,
  SHOW_MORE_VISIBLE_LIMIT,
  aiPlugin,
  appendTokenUsage,
  buildPaginatedMessages,
  buildProviderHeaders,
  capUtf8Bytes,
  collapseLongAnswer,
  completeChat,
  consumeSseResponse,
  estimatePromptTokens,
  estimateTokens,
  extractCompletionContent,
  fetchRecentContext,
  formatReplyContext,
  formatTokenCount,
  parseSseLine,
  parseSseText,
  prepareRichAnswer,
  renderMarkdownToTelegramHtml,
  resolveProviders,
  splitAiChunks,
  splitHtmlSafe,
  stageInlineResponse,
  streamCompleteChat,
  stripMarkdown,
  takeInlineResponse,
  utf8ByteLength,
  validateContextCount,
  visibleRichTextLength,
} from '../../src/plugins/ai-web/ai';

function createTestAiStore(): AiStore & {
  settings: Map<number, AiChatSettings>;
  history: Map<number, AiHistoryMessage[]>;
} {
  const settings = new Map<number, AiChatSettings>();
  const history = new Map<number, AiHistoryMessage[]>();
  return {
    settings,
    history,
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
      return (history.get(chatId) ?? []).slice(-limit);
    },
    async appendHistory(chatId, role, content, maxMessages = MAX_HISTORY) {
      const list = history.get(chatId) ?? [];
      list.push({ chatId, role, content, createdAt: Date.now() });
      if (list.length > maxMessages) {
        list.splice(0, list.length - maxMessages);
      }
      history.set(chatId, list);
    },
    async clearHistory(chatId) {
      history.delete(chatId);
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(c));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

const PROVIDERS: AiProviderConfig[] = [
  {
    id: 'p1',
    name: 'Primary',
    url: 'https://api.primary.test/v1/',
    apiKey: 'key-primary',
    model: 'model-primary',
  },
  {
    id: 'p2',
    name: 'Fallback',
    url: 'https://api.fallback.test/v1',
    apiKey: '',
    model: 'model-fallback',
  },
];

describe('aiPlugin contract', () => {
  it('exposes required plugin metadata, command flags, and inline query handler', () => {
    expect(aiPlugin.id).toBe('ai');
    expect(aiPlugin.category).toBe('AI & Tools');
    expect(aiPlugin.commands).toHaveLength(1);

    const cmd = aiPlugin.commands[0];
    expect(cmd.trigger).toBe('ai');
    expect(cmd.aliases).toEqual(['ask']);
    expect(cmd.sudo).toBe(true);
    expect(cmd.share).toBe(true);
    expect(cmd.grantable).toBe(true);
    expect(cmd.options?.map((o) => o.name)).toEqual(['context', 'stream']);

    expect(aiPlugin.botInlineQueries).toHaveLength(1);
    expect(aiPlugin.botInlineQueries?.[0].prefix).toBe('ai.');
  });
});

describe('SSE parser', () => {
  it('parses individual SSE lines and ignores comments, blanks, and invalid JSON', () => {
    expect(parseSseLine('')).toBeNull();
    expect(parseSseLine(': keep-alive')).toBeNull();
    expect(parseSseLine('event: message')).toBeNull();
    expect(parseSseLine('data: not-json')).toBeNull();
    expect(parseSseLine('data: [1, 2, 3]')).toBeNull();
    expect(parseSseLine('data: [DONE]')).toEqual({ done: true, delta: null, usage: null });

    const ev = parseSseLine(
      'data: {"choices":[{"delta":{"content":"Hello"}}],"usage":{"prompt_tokens":10,"completion_tokens":2}}\r',
    );
    expect(ev).toEqual({
      done: false,
      delta: 'Hello',
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    });
  });

  it('parses complete SSE text up to [DONE]', () => {
    const raw = [
      ': comment',
      'data: {"choices":[{"delta":{"role":"assistant"}}]}',
      'data: {"choices":[{"delta":{"content":"Nya"}}]}',
      'data: {bad json',
      'data: {"choices":[{"delta":{"content":"~ 🐱"}}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5}}',
      'data: [DONE]',
      'data: {"choices":[{"delta":{"content":"ignored after done"}}]}',
    ].join('\n');

    const parsed = parseSseText(raw);
    expect(parsed.content).toBe('Nya~ 🐱');
    expect(parsed.chunks).toEqual(['Nya', '~ 🐱']);
    expect(parsed.usage).toEqual({ prompt_tokens: 12, completion_tokens: 5 });
    expect(parsed.sawDone).toBe(true);
  });

  it('handles chunk boundaries split mid-line and mid-UTF-8 multibyte character', async () => {
    const full =
      'data: {"choices":[{"delta":{"content":"Hello 🐱"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":" world"}}]}\n' +
      'data: [DONE]\n';
    const bytes = new TextEncoder().encode(full);
    // Deliberately split inside the 4-byte cat emoji UTF-8 sequence.
    const emojiIdx = full.indexOf('🐱');
    const byteSplit = new TextEncoder().encode(full.slice(0, emojiIdx)).length + 2;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, byteSplit));
        controller.enqueue(bytes.slice(byteSplit, byteSplit + 15));
        controller.enqueue(bytes.slice(byteSplit + 15));
        controller.close();
      },
    });
    const res = new Response(stream, { status: 200 });
    const deltas: string[] = [];
    const out = await consumeSseResponse(res, (d) => {
      deltas.push(d);
    });
    expect(out.content).toBe('Hello 🐱 world');
    expect(deltas).toEqual(['Hello 🐱', ' world']);
  });
});

describe('provider resolution, ordered failover, and HTTP 202 polling', () => {
  it('resolves providers with per-chat slot-0 model override without mutating input', () => {
    const resolved = resolveProviders(PROVIDERS, 'custom-model');
    expect(resolved[0].model).toBe('custom-model');
    expect(resolved[1].model).toBe('model-fallback');
    expect(PROVIDERS[0].model).toBe('model-primary');

    expect(buildProviderHeaders('secret')).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer secret',
    });
    expect(buildProviderHeaders('')).toEqual({
      'Content-Type': 'application/json',
    });
  });

  it('fails over in configured order on HTTP error and network error', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        headers: (init?.headers as Record<string, string>) ?? {},
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (url.includes('primary')) {
        return jsonResponse({ error: { message: 'rate limited' } }, 429);
      }
      return jsonResponse({
        choices: [{ message: { content: 'Fallback worked!' } }],
        usage: { prompt_tokens: 15, completion_tokens: 4, total_tokens: 19 },
      });
    });

    const result = await completeChat(
      PROVIDERS,
      [{ role: 'user', content: 'hi' }],
      { fetchFn: fetchMock as unknown as typeof fetch },
    );

    expect(result.error).toBeNull();
    expect(result.content).toBe('Fallback worked!');
    expect(result.provider?.id).toBe('p2');
    expect(result.usage?.total_tokens).toBe(19);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('https://api.primary.test/v1/chat/completions');
    expect(calls[0].headers.Authorization).toBe('Bearer key-primary');
    expect(calls[1].url).toBe('https://api.fallback.test/v1/chat/completions');
    expect(calls[1].headers.Authorization).toBeUndefined();
  });

  it('polls HTTP 202 deferred responses using result_url and retry_after until 200', async () => {
    const sleepCalls: number[] = [];
    let pollCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        return jsonResponse({ id: 'req-42', result_url: '/v1/jobs/req-42', retry_after: 2 }, 202);
      }
      pollCount += 1;
      expect(url).toBe('https://api.primary.test/v1/jobs/req-42');
      if (pollCount === 1) {
        return jsonResponse({ status: 'queued', retry_after: 3 }, 202);
      }
      return jsonResponse({
        choices: [{ message: { content: 'Deferred result ready' } }],
        usage: { prompt_tokens: 8, completion_tokens: 3 },
      });
    });

    const result = await completeChat(
      [PROVIDERS[0]],
      [{ role: 'user', content: 'slow job' }],
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        sleepFn: async (ms) => {
          sleepCalls.push(ms);
        },
      },
    );

    expect(result.error).toBeNull();
    expect(result.content).toBe('Deferred result ready');
    expect(pollCount).toBe(2);
    expect(sleepCalls).toEqual([2000, 3000]);
  });

  it('uses /v1/requests/<id> fallback on 202 and fails over when maxPolls exhausted', async () => {
    const polledUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('primary') && init?.method === 'POST') {
        return jsonResponse({ id: 'abc123', retry_after: 1 }, 202);
      }
      if (url.includes('primary') && init?.method === 'GET') {
        polledUrls.push(url);
        return jsonResponse({ retry_after: 1 }, 202);
      }
      return jsonResponse({ choices: [{ message: { content: 'Recovered on p2' } }] });
    });

    const result = await completeChat(
      PROVIDERS,
      [{ role: 'user', content: 'test' }],
      {
        maxPolls: 3,
        fetchFn: fetchMock as unknown as typeof fetch,
        sleepFn: async () => undefined,
      },
    );

    expect(polledUrls).toEqual([
      'https://api.primary.test/v1/requests/abc123',
      'https://api.primary.test/v1/requests/abc123',
      'https://api.primary.test/v1/requests/abc123',
    ]);
    expect(result.content).toBe('Recovered on p2');
    expect(result.provider?.id).toBe('p2');
  });

  it('streams SSE with failover before output, and preserves partial output on mid-stream error', async () => {
    const fetchFailover = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('primary')) {
        return jsonResponse({ error: 'upstream 503' }, 503);
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"Part 1 "}}]}\n',
        'data: {"choices":[{"delta":{"content":"Part 2"}}]}\n',
        'data: [DONE]\n',
      ]);
    });

    const chunks: string[] = [];
    const res1 = await streamCompleteChat(
      PROVIDERS,
      [{ role: 'user', content: 'stream' }],
      (d) => {
        chunks.push(d);
      },
      { fetchFn: fetchFailover as unknown as typeof fetch },
    );
    expect(res1.error).toBeNull();
    expect(res1.content).toBe('Part 1 Part 2');
    expect(res1.provider?.id).toBe('p2');
    expect(chunks).toEqual(['Part 1 ', 'Part 2']);

    // Mid-stream failure: emit chunk 1 first, then error on second pull (should NOT failover to p2)
    const encoder = new TextEncoder();
    const brokenFetch = vi.fn(async () => {
      let step = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (step === 0) {
            step += 1;
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"Partial"}}]}\n'),
            );
          } else {
            controller.error(new Error('socket dropped'));
          }
        },
      });
      return new Response(stream, { status: 200 });
    });

    const res2 = await streamCompleteChat(
      PROVIDERS,
      [{ role: 'user', content: 'stream' }],
      () => undefined,
      { fetchFn: brokenFetch as unknown as typeof fetch },
    );
    expect(brokenFetch).toHaveBeenCalledTimes(1);
    expect(res2.content).toBe('Partial');
    expect(res2.error).toContain('socket dropped');
  });

  it('handles HTTP 202 inside streamCompleteChat by polling and emitting content', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      if (init?.method === 'POST') {
        return jsonResponse({ id: 's1', retry_after: 1 }, 202);
      }
      return jsonResponse({ choices: [{ message: { content: 'Queued stream answer' } }] });
    });
    const got: string[] = [];
    const res = await streamCompleteChat(
      [PROVIDERS[0]],
      [{ role: 'user', content: 'hi' }],
      (d) => {
        got.push(d);
      },
      {
        fetchFn: fetchMock as unknown as typeof fetch,
        sleepFn: async () => undefined,
      },
    );
    expect(calls).toBe(2);
    expect(res.content).toBe('Queued stream answer');
    expect(got).toEqual(['Queued stream answer']);
  });
});

describe('Markdown renderer, stripper, collapse/cap, token usage, and pagination', () => {
  it('renders Markdown constructs into valid escaped Telegram HTML', () => {
    const md = [
      '# Title <script>',
      '',
      'Use **bold**, *italic*, ~~strike~~, ||secret||, and `a < b && *raw*`.',
      '',
      '- [x] Done task',
      '- Bullet item with [Docs](https://example.com/a_(b)) and [bad](javascript:alert(1))',
      '',
      '> Quoted line 1',
      '> Quoted line 2',
      '',
      '```ts',
      'const ok = x < 10 && y > 0;',
      '```',
      '',
      '| Key | Value |',
      '| --- | --- |',
      '| Lang | TypeScript |',
      '',
      '<tg-button type="url" url="https://nekoub.dev">Open NekoUB</tg-button>',
    ].join('\n');

    const html = renderMarkdownToTelegramHtml(md);
    expect(html).toContain('<b>Title &lt;script&gt;</b>');
    expect(html).toContain('<b>bold</b>');
    expect(html).toContain('<i>italic</i>');
    expect(html).toContain('<s>strike</s>');
    expect(html).toContain('<tg-spoiler>secret</tg-spoiler>');
    expect(html).toContain('<code>a &lt; b &amp;&amp; *raw*</code>');
    expect(html).toContain('☑ Done task');
    expect(html).toContain('<a href="https://example.com/a_(b)">Docs</a>');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('<blockquote>Quoted line 1\nQuoted line 2</blockquote>');
    expect(html).toContain(
      '<pre><code class="language-ts">const ok = x &lt; 10 &amp;&amp; y &gt; 0;</code></pre>',
    );
    expect(html).toContain('• <b>Lang</b>: TypeScript');
    expect(html).toContain('<a href="https://nekoub.dev">Open NekoUB</a>');
  });

  it('converts <details> blocks into expandable blockquotes without nesting blockquotes', () => {
    const md = 'Intro\n\n<details><summary>Show more</summary>\n\n> nested quote\n\nMore **info**\n\n</details>';
    const html = renderMarkdownToTelegramHtml(md);
    expect(html).toContain('<blockquote expandable><b>Show more</b>\n▎ nested quote\n\nMore <b>info</b></blockquote>');
    // Ensure no nested <blockquote> inside <blockquote expandable>
    expect(html.match(/<blockquote/g)).toHaveLength(1);
  });

  it('strips Markdown/HTML/LaTeX into clean plain text', () => {
    const md = '## Header\n**Bold** & `code` [Site](https://a.test) $x \\times y$\n- item\n| A | B |\n| - | - |\n| 1 | 2 |';
    const plain = stripMarkdown(md);
    expect(plain).toContain('Header');
    expect(plain).toContain('Bold & code Site (https://a.test)');
    expect(plain).toContain('×');
    expect(plain).toContain('• item');
    expect(plain).toContain('• 1: 2');
  });

  it('collapses long answers after 3rd heading or 2500 visible chars without breaking fences/tables', () => {
    const threeSections = [
      '## First',
      '```md',
      '## Heading inside fence should not count',
      '```',
      '## Second',
      'Body 2',
      '## Third',
      'Body 3',
    ].join('\n');
    const collapsed = collapseLongAnswer(threeSections);
    expect(collapsed).toContain('## Second\nBody 2\n\n<details><summary>Show more</summary>');
    expect(collapsed).toContain('## Third\nBody 3');

    // Visible threshold collapse avoids splitting a Markdown table
    const longPara = 'a'.repeat(SHOW_MORE_VISIBLE_LIMIT + 50);
    const withTable = `${longPara}\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nAfter table`;
    const collapsedTable = collapseLongAnswer(withTable);
    expect(collapsedTable).toContain('| 1 | 2 |\n\n<details><summary>Show more</summary>\n\nAfter table');
    expect(visibleRichTextLength('**hello** [link](https://very-long-url.example)')).toBe(10);
  });

  it('caps UTF-8 byte length cleanly at 32768 bytes even with 4-byte emoji', () => {
    const huge = ('🐱'.repeat(100) + '\n').repeat(120); // ~48,120 UTF-8 bytes
    expect(utf8ByteLength(huge)).toBeGreaterThan(RICH_MESSAGE_LIMIT_BYTES);

    const capped = capUtf8Bytes(huge, RICH_MESSAGE_LIMIT_BYTES);
    expect(utf8ByteLength(capped)).toBeLessThanOrEqual(RICH_MESSAGE_LIMIT_BYTES);
    expect(capped.endsWith(RICH_MESSAGE_TRUNCATION)).toBe(true);
    expect(capped).not.toContain('\uFFFD');

    expect(() => prepareRichAnswer('   ')).toThrow();
  });

  it('formats token counts, estimates prompt tokens, and appends usage footer', () => {
    expect(formatTokenCount(42)).toBe('42');
    expect(formatTokenCount(1000)).toBe('1,000 (1k)');
    expect(formatTokenCount(1250)).toBe('1,250 (1.3k)');
    expect(formatTokenCount(2_500_000)).toBe('2,500,000 (2.5M)');
    expect(estimateTokens('abcdefgh')).toBe(2);

    const est = estimatePromptTokens([
      { content: 'system' },
      { content: 'hello world' },
    ]);
    expect(est.historyTokens).toBe(estimateTokens('system'));
    expect(est.currentTokens).toBe(estimateTokens('hello world'));

    const footer = appendTokenUsage(
      'Answer',
      {
        prompt_tokens: 1500,
        completion_tokens: 250,
        prompt_tokens_details: { cached_tokens: 500 },
      },
      { elapsedSeconds: 2.34, promptEstimate: est },
    );
    expect(footer).toContain('Input tokens: 1,500 (1.5k) · Output tokens: 250');
    expect(footer).toContain('Cached tokens: 500');
    expect(footer).toContain('Total: 1,750 (1.8k) · Time: 2.3s');
  });

  it('formats blockquote thresholds, pagination cap (max 3), free vs premium limits, and HTML-safe splitting', () => {
    const shortPages = buildPaginatedMessages({ body: 'short', question: 'q' });
    expect(shortPages).toHaveLength(1);
    expect(shortPages[0]).not.toContain('<blockquote');

    const medPages = buildPaginatedMessages({ body: 'x'.repeat(800), question: 'q' });
    expect(medPages[0]).toContain('<blockquote>');
    expect(medPages[0]).not.toContain('<blockquote expandable>');

    const longPages = buildPaginatedMessages({ body: 'x'.repeat(1600), question: 'q' });
    expect(longPages[0]).toContain('<blockquote expandable>');

    // Very long body (> 3 * 3700 chars) capped to MAX_AI_MESSAGES (3) for free user
    const veryLong = Array.from({ length: 200 }, (_, i) => `Line ${i}: ${'w'.repeat(90)}`).join('\n');
    const freePages = buildPaginatedMessages({ body: veryLong, question: 'big', isPremium: false });
    expect(freePages).toHaveLength(MAX_AI_MESSAGES);
    expect(freePages[2]).toContain('stopped here, but got more responses');

    const premiumPages = buildPaginatedMessages({ body: 'a'.repeat(5000), isPremium: true });
    expect(premiumPages).toHaveLength(1);
    expect(FREE_MESSAGE_LIMIT).toBe(3700);
    expect(PREMIUM_MESSAGE_LIMIT).toBe(7700);

    // HTML-safe splitting closes and reopens active tags cleanly
    const longHtml = `<b>${'word '.repeat(60)}</b>`;
    const split = splitHtmlSafe(longHtml, 100);
    expect(split.length).toBeGreaterThan(1);
    for (const part of split) {
      expect(part.startsWith('<b>')).toBe(true);
      expect(part.endsWith('</b>')).toBe(true);
    }

    expect(splitAiChunks('line1\nline2', 100)).toEqual(['line1\nline2']);
    expect(extractCompletionContent({ choices: [{ message: { content: 'ok' } }] })).toBe('ok');
  });

  it('validates context counts and formats reply media hints', () => {
    expect(validateContextCount(undefined)).toBe(0);
    expect(validateContextCount(10)).toBe(10);
    expect(() => validateContextCount(0)).toThrow();
    expect(() => validateContextCount(101)).toThrow();

    expect(formatReplyContext(fakeMessage({ text: 'hello' }))).toBe('hello');
    expect(formatReplyContext(fakeMessage({ media: { type: 'sticker', emoji: '😺' } }))).toBe(
      '[sticker: 😺]',
    );
    expect(formatReplyContext(fakeMessage({ media: { type: 'photo' } }))).toBe('[photo]');
    expect(formatReplyContext(fakeMessage({ media: { type: 'video' } }))).toBe('[video]');
    expect(
      formatReplyContext(fakeMessage({ media: { type: 'document', fileName: 'spec.pdf' } })),
    ).toBe('[document: spec.pdf]');
  });
});

describe('aiPlugin command handler & inline query handler', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockWebSearch.mockReset();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const runAi = aiPlugin.commands[0].handler;

  it('handles help, model, sys, and reset subcommands using AiStore', async () => {
    const aiStore = createTestAiStore();

    // help
    const mHelp = mockContext({
      trigger: 'ai',
      argsText: 'help',
      config: { aiProviders: PROVIDERS },
    });
    mHelp.engine.stores.ai = aiStore;
    await runAi(mHelp.ctx);
    expect(mHelp.responses[0]).toContain('AI chat');
    expect(mHelp.responses[0]).toContain('model-primary');
    expect(mHelp.raw.respond).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ parseMode: 'html' }),
    );

    // model set & get
    const mSetModel = mockContext({
      trigger: 'ai',
      argsText: 'model gpt-5',
      config: { aiProviders: PROVIDERS },
    });
    mSetModel.engine.stores.ai = aiStore;
    await runAi(mSetModel.ctx);
    expect(mSetModel.responses[0]).toContain('gpt-5');

    const mGetModel = mockContext({
      trigger: 'ai',
      argsText: 'model',
      config: { aiProviders: PROVIDERS },
    });
    mGetModel.engine.stores.ai = aiStore;
    await runAi(mGetModel.ctx);
    expect(mGetModel.responses[0]).toContain('gpt-5');

    // sys set & get
    const mSetSys = mockContext({
      trigger: 'ai',
      argsText: 'sys Be a cat.',
      config: { aiProviders: PROVIDERS },
    });
    mSetSys.engine.stores.ai = aiStore;
    await runAi(mSetSys.ctx);
    expect(mSetSys.responses[0]).toContain('Be a cat.');

    const mGetSys = mockContext({
      trigger: 'ai',
      argsText: 'system',
      config: { aiProviders: PROVIDERS },
    });
    mGetSys.engine.stores.ai = aiStore;
    await runAi(mGetSys.ctx);
    expect(mGetSys.responses[0]).toContain('Be a cat.');

    // reset
    await aiStore.appendHistory(mSetSys.ctx.chatId, 'user', 'hi');
    const mReset = mockContext({
      trigger: 'ai',
      argsText: 'reset',
      config: { aiProviders: PROVIDERS },
    });
    mReset.engine.stores.ai = aiStore;
    await runAi(mReset.ctx);
    expect(mReset.responses[0]).toContain('Conversation cleared');
    expect(await aiStore.getHistory(mReset.ctx.chatId)).toHaveLength(0);
  });

  it('completes a prompt with reply context, -c paged history, reaction, and persists history', async () => {
    const aiStore = createTestAiStore();
    let capturedBody: { model: string; messages: Array<{ role: string; content: string }> } | null =
      null;
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body));
      return jsonResponse({
        choices: [{ message: { content: 'Here is **your** answer!' } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      });
    }) as unknown as typeof fetch;

    const m = mockContext({
      trigger: 'ai',
      argsText: 'Explain this',
      options: parsedOptions('Explain this', { context: 2, stream: false }),
      message: fakeMessage({ id: 50, text: '.ai -c 2 Explain this', isOutgoing: true }),
      reply: fakeMessage({ id: 40, media: { type: 'photo' } }),
      config: { aiProviders: PROVIDERS },
    });
    m.engine.stores.ai = aiStore;

    // Paged history: page 1 has 1 text + 1 empty, page 2 has 1 text
    m.client.getHistory
      .mockResolvedValueOnce([
        fakeMessage({ id: 49, text: '', senderFirstName: 'Bob' }),
        fakeMessage({ id: 48, text: 'second msg', senderFirstName: 'Bob' }),
      ])
      .mockResolvedValueOnce([
        fakeMessage({ id: 47, text: 'first msg', senderFirstName: 'Alice' }),
      ]);

    await runAi(m.ctx);

    expect(m.raw.react).toHaveBeenCalledWith('👀');
    expect(m.raw.react).toHaveBeenCalledWith('👨‍💻');
    expect(capturedBody).not.toBeNull();
    const userTurn = capturedBody!.messages[capturedBody!.messages.length - 1].content;
    expect(userTurn).toContain('Supplemental context (replied message):\n[photo]');
    expect(userTurn).toContain('Recent chat messages:\nAlice: first msg\nBob: second msg');
    expect(userTurn).toContain('Explain this');

    expect(m.responses[0]).toContain('Here is <b>your</b> answer!');
    expect(m.responses[0]).toContain('Input tokens: 100');

    const stored = await aiStore.getHistory(m.ctx.chatId);
    expect(stored).toHaveLength(2);
    expect(stored[0].role).toBe('user');
    expect(stored[1].content).toBe('Here is **your** answer!');
  });

  it('streams with -s using throttled live edits and finalizes with rendered HTML', async () => {
    const aiStore = createTestAiStore();
    globalThis.fetch = vi.fn(async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n',
        'data: {"choices":[{"delta":{"content":"**stream**"}}]}\n',
        'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n',
        'data: [DONE]\n',
      ]),
    ) as unknown as typeof fetch;

    const m = mockContext({
      trigger: 'ai',
      argsText: 'hi',
      options: parsedOptions('hi', { stream: true }),
      config: { aiProviders: PROVIDERS },
    });
    m.engine.stores.ai = aiStore;

    await runAi(m.ctx);

    expect(m.raw.respond).toHaveBeenCalledWith(
      '🤖 Thinking…',
      expect.objectContaining({ parseMode: 'html' }),
    );
    expect(m.client.editMessage).toHaveBeenCalled();
    const lastEdit = m.client.editMessage.mock.calls.at(-1)?.[0] as {
      text: string;
      parseMode: string;
    };
    expect(lastEdit.parseMode).toBe('html');
    expect(lastEdit.text).toContain('Hello <b>stream</b>');
    expect(lastEdit.text).toContain('Input tokens: 10');
    expect((await aiStore.getHistory(m.ctx.chatId)).length).toBe(2);
  });

  it('executes .ai search using webSearch and formats sources + Asked question footer', async () => {
    const aiStore = createTestAiStore();
    mockWebSearch.mockResolvedValueOnce([
      {
        title: 'TypeScript 5.9 Release',
        url: 'https://typescriptlang.org/5.9',
        snippet: 'New compiler improvements.',
      },
    ]);
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: '**TypeScript 5.9** adds improvements [1].' } }],
      }),
    ) as unknown as typeof fetch;

    const m = mockContext({
      trigger: 'ai',
      argsText: 'search TypeScript 5.9',
      config: { aiProviders: PROVIDERS },
    });
    m.engine.stores.ai = aiStore;

    await runAi(m.ctx);

    expect(mockWebSearch).toHaveBeenCalledWith(m.ctx.config, 'TypeScript 5.9', 8);
    const lastEdit = m.client.editMessage.mock.calls.at(-1)?.[0] as {
      text: string;
      parseMode: string;
    };
    expect(lastEdit.parseMode).toBe('html');
    expect(lastEdit.text).toContain('🔎 TypeScript 5.9');
    expect(lastEdit.text).toContain('TypeScript 5.9 adds improvements [1].');
    expect(lastEdit.text).toContain('Sources');
    expect(lastEdit.text).toContain('https://typescriptlang.org/5.9');
    expect(lastEdit.text).toContain('Asked question');
  });

  it('supports optional botClient inline delivery + botInlineQueries handler with direct fallback', async () => {
    const aiStore = createTestAiStore();
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: 'Inline **answer**' } }],
      }),
    ) as unknown as typeof fetch;

    const botCall = vi.fn(async () => true);
    const botClient = {
      getMe: vi.fn(async () => ({ username: 'neko_helper_bot' })),
      call: botCall,
    } as unknown as NekoClient;

    // 1. Happy path: inline query delivered via botClient
    const mInline = mockContext({
      trigger: 'ai',
      argsText: 'hello',
      config: { aiProviders: PROVIDERS },
    });
    mInline.engine.stores.ai = aiStore;
    mInline.raw.botClient = botClient as unknown as null;

    let capturedInlineQuery = '';
    (mInline.client as Record<string, unknown>).getInlineBotResults = vi.fn(
      async (p: { query: string }) => {
        capturedInlineQuery = p.query;
        // Simulate bot receiving the inline query
        const inlineHandler = aiPlugin.botInlineQueries![0].handler;
        await inlineHandler({
          botClient,
          userClient: mInline.ctx.client,
          engine: mInline.ctx.engine,
          queryId: 123 as unknown as tl.Long,
          userId: 999,
          query: p.query,
          offset: '',
        });
        return { queryId: 123, results: [{ id: p.query.slice(3) }] };
      },
    );
    const sendInlineSpy = vi.fn(async () => ({}));
    (mInline.client as Record<string, unknown>).sendInlineBotResult = sendInlineSpy;

    await runAi(mInline.ctx);

    expect(capturedInlineQuery.startsWith('ai.')).toBe(true);
    expect(botCall).toHaveBeenCalledWith(
      expect.objectContaining({
        _: 'messages.setInlineBotResults',
        cacheTime: 0,
        private: true,
      }),
    );
    const setResultsArg = (botCall.mock.calls[0] as unknown[])[0] as {
      results: Array<{ sendMessage: { message: string } }>;
    };
    expect(setResultsArg.results).toHaveLength(1);
    expect(setResultsArg.results[0].sendMessage.message).toContain('Inline answer');
    expect(sendInlineSpy).toHaveBeenCalledTimes(1);
    // Direct respond should NOT have been called since inline succeeded
    expect(mInline.responses).toHaveLength(0);

    // 2. Failure fallback: inline query fails -> falls back to direct ctx.respond
    const mFallback = mockContext({
      trigger: 'ai',
      argsText: 'hello again',
      config: { aiProviders: PROVIDERS },
    });
    mFallback.engine.stores.ai = aiStore;
    mFallback.raw.botClient = botClient as unknown as null;
    (mFallback.client as Record<string, unknown>).getInlineBotResults = vi.fn(async () => {
      throw new Error('INLINE_BOT_REQUIRED');
    });

    await runAi(mFallback.ctx);
    expect(mFallback.responses[0]).toContain('Inline <b>answer</b>');

    // Stage/take TTL unit check
    const key = stageInlineResponse('<b>hi</b>', 1000, 5000);
    expect(takeInlineResponse(key, 6500)).toBeNull();
  });

  it('rejects invalid -c count and reports missing providers cleanly', async () => {
    const mBad = mockContext({
      trigger: 'ai',
      argsText: 'hi',
      options: parsedOptions('hi', { context: 150 }),
      config: { aiProviders: PROVIDERS },
    });
    await runAi(mBad.ctx);
    expect(mBad.responses[0]).toContain('between 1 and 100');

    const mNoProv = mockContext({
      trigger: 'ai',
      argsText: 'hi',
      config: { aiProviders: [] },
    });
    await runAi(mNoProv.ctx);
    expect(mNoProv.responses[0]).toContain('No AI provider configured');

    // fetchRecentContext guard when getHistory returns empty
    const empty = await fetchRecentContext(mNoProv.ctx.client, -100, 10, 5);
    expect(empty).toBe('');
  });

  it('handles reply-only prompt, delegated user, per-chat model override in POST body, and search empty/error states', async () => {
    const aiStore = createTestAiStore();
    await aiStore.setChatModel(-1001234567890, 'override-model-x');

    let sentModel = '';
    let sentUserContent = '';
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
      };
      sentModel = body.model;
      sentUserContent = body.messages[body.messages.length - 1].content;
      return jsonResponse({ choices: [{ message: { content: 'Summary done' } }] });
    }) as unknown as typeof fetch;

    const mReplyOnly = mockContext({
      trigger: 'ai',
      argsText: '',
      actorIsOwner: false,
      accessRoute: 'share',
      reply: fakeMessage({ text: 'Original article text' }),
      config: { aiProviders: PROVIDERS },
    });
    mReplyOnly.engine.stores.ai = aiStore;

    await runAi(mReplyOnly.ctx);
    expect(sentModel).toBe('override-model-x');
    expect(sentUserContent).toContain('Original article text');
    expect(sentUserContent).toContain('Summarize or respond to the above.');
    expect(mReplyOnly.raw.respond).toHaveBeenCalledWith(
      expect.stringContaining('Summary done'),
      expect.objectContaining({ parseMode: 'html' }),
    );

    // .ai search with no results -> 😿
    mockWebSearch.mockResolvedValueOnce([]);
    const mEmptySearch = mockContext({
      trigger: 'ai',
      argsText: 'search',
      reply: fakeMessage({ text: 'nonexistent query xyz' }),
      config: { aiProviders: PROVIDERS },
    });
    mEmptySearch.engine.stores.ai = aiStore;
    await runAi(mEmptySearch.ctx);
    expect(mockWebSearch).toHaveBeenCalledWith(mEmptySearch.ctx.config, 'nonexistent query xyz', 8);
    const emptyEdit = mEmptySearch.client.editMessage.mock.calls.at(-1)?.[0] as { text: string };
    expect(emptyEdit.text).toContain('😿 No search results');

    // .ai search throwing error -> ❌ Search failed
    mockWebSearch.mockRejectedValueOnce(new Error('API key missing'));
    const mErrSearch = mockContext({
      trigger: 'ai',
      argsText: 'search broken',
      config: { aiProviders: PROVIDERS },
    });
    mErrSearch.engine.stores.ai = aiStore;
    await runAi(mErrSearch.ctx);
    const errEdit = mErrSearch.client.editMessage.mock.calls.at(-1)?.[0] as { text: string };
    expect(errEdit.text).toContain('Search failed');
    expect(errEdit.text).toContain('API key missing');
  });
});
