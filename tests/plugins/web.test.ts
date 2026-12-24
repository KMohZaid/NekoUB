import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NEKO_CONFIG, type MessageEventContext } from '../../src/engine/types';
import {
  HttpStatusError,
  USER_AGENT,
  buildSearchHeaders,
  decodeHtmlEntities,
  extractHtmlText,
  fetchPageText,
  normalizeSearchResults,
  webSearch,
  type WebSearchResult,
} from '../../src/plugins/ai-web/websearch';
import {
  FREE_MESSAGE_LIMIT,
  MAX_OFFSET,
  MAX_PAGE_MESSAGES,
  PAGE_DELAY_MS,
  PAGE_SIZE,
  PREMIUM_MESSAGE_LIMIT,
  SNIPPET_LEN,
  renderSearchResults,
  resetWebState,
  webPlugin,
} from '../../src/plugins/ai-web/web';
import { fakeMessage, mockContext } from './helpers/mock';

function getCommand(trigger: string) {
  const cmd = webPlugin.commands.find((c) => c.trigger === trigger);
  if (!cmd) throw new Error(`Missing command: ${trigger}`);
  return cmd;
}

function makeResults(count: number, offset = 0): WebSearchResult[] {
  return Array.from({ length: count }, (_, i) => {
    const n = offset * PAGE_SIZE + i + 1;
    return {
      title: `Result ${n}`,
      url: `https://example.com/item/${n}`,
      snippet: `Snippet for result ${n}`,
    };
  });
}

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  });
}

function textResponse(body: string, contentType = 'text/html; charset=utf-8', status = 200): Response {
  return new Response(body, {
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { 'content-type': contentType },
  });
}

describe('websearch.ts', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('extractHtmlText & decodeHtmlEntities', () => {
    it('strips script, style, noscript, svg, head, template, and comments', () => {
      const html = `
        <!DOCTYPE html>
        <html>
          <head>
            <title>Ignored Head Title</title>
            <style>body { color: red; }</style>
          </head>
          <body>
            <!-- hidden comment -->
            <script>if (a < b && c > d) { alert("nope"); }</script>
            <noscript>Enable JS</noscript>
            <svg width="10" height="10"><path d="M0 0"/><text>SVG text</text></svg>
            <svg />
            <template><p>Template content</p></template>
            <h1>Main Heading</h1>
            <p>Hello <b>world</b> &amp; friends!</p>
            <div>Second&nbsp;line &mdash; &#x27;quoted&#x27; &#38; &#128049;</div>
          </body>
        </html>
      `;
      const text = extractHtmlText(html);
      expect(text).not.toContain('Ignored Head Title');
      expect(text).not.toContain('color: red');
      expect(text).not.toContain('alert');
      expect(text).not.toContain('Enable JS');
      expect(text).not.toContain('SVG text');
      expect(text).not.toContain('Template content');
      expect(text).not.toContain('hidden comment');
      expect(text).toBe(
        "Main Heading\n\nHello world & friends!\n\nSecond line \u2014 'quoted' & \u{1F431}",
      );
    });

    it('inserts newlines on block tags and collapses excessive whitespace', () => {
      const html = `
        <article>
          <h2>Section</h2>
          <ul>
            <li>  First   item  </li>
            <li>Second<br/>line</li>
          </ul>
          <blockquote>Quoted   text</blockquote>
        </article>
      `;
      expect(extractHtmlText(html)).toBe(
        'Section\n\nFirst item\n\nSecond\nline\n\nQuoted text',
      );
    });

    it('preserves bare < in text and leaves unknown entities intact', () => {
      expect(extractHtmlText('<p>1 < 2 &unknown; &lt;tag&gt;</p>')).toBe(
        '1 < 2 &unknown; <tag>',
      );
      expect(decodeHtmlEntities('&hellip;&copy;&raquo;')).toBe('\u2026\u00a9\u00bb');
    });
  });

  describe('normalizeSearchResults', () => {
    it('normalizes results.web with description and snippets[] fallback', () => {
      const res = normalizeSearchResults({
        results: {
          web: [
            { title: '  A  ', url: 'https://a.test', description: ' Desc A ' },
            { name: 'B', link: 'https://b.test', snippets: ['First snippet', 'Second'] },
            { url: 'https://c.test', snippet: 'Snap C' },
            'not-an-object',
            null,
          ],
        },
      });
      expect(res).toEqual([
        { title: 'A', url: 'https://a.test', snippet: 'Desc A' },
        { title: 'B', url: 'https://b.test', snippet: 'First snippet' },
        { title: 'https://c.test', url: 'https://c.test', snippet: 'Snap C' },
      ]);
    });

    it('falls back to results.news when results.web is missing or empty', () => {
      const res = normalizeSearchResults({
        results: {
          web: [],
          news: [{ title: 'Breaking', url: 'https://news.test', snippet: 'News item' }],
        },
      });
      expect(res).toEqual([
        { title: 'Breaking', url: 'https://news.test', snippet: 'News item' },
      ]);
    });

    it('supports results array and top-level array payloads', () => {
      expect(
        normalizeSearchResults({
          results: [{ title: 'ListItem', url: 'https://list.test', description: 'D' }],
        }),
      ).toEqual([{ title: 'ListItem', url: 'https://list.test', snippet: 'D' }]);

      expect(
        normalizeSearchResults([
          { name: 'Top', link: 'https://top.test', snippet: 'Top snip' },
        ]),
      ).toEqual([{ title: 'Top', url: 'https://top.test', snippet: 'Top snip' }]);
    });

    it('returns empty array for non-objects or invalid containers', () => {
      expect(normalizeSearchResults(null)).toEqual([]);
      expect(normalizeSearchResults('str')).toEqual([]);
      expect(normalizeSearchResults({ results: null })).toEqual([]);
    });
  });

  describe('webSearch & fetchPageText', () => {
    it('POSTs You.com-compatible JSON with custom API key header', async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({
          results: {
            web: [{ title: 'TypeScript', url: 'https://ts.org', description: 'Typed JS' }],
          },
        }),
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const results = await webSearch(
        {
          browserApiUrl: 'https://search.example/v1/search',
          browserApiKey: 'secret-123',
          browserApiKeyHeader: 'X-Custom-Key',
        },
        'typescript',
        5,
        2,
      );

      expect(results).toEqual([
        { title: 'TypeScript', url: 'https://ts.org', snippet: 'Typed JS' },
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://search.example/v1/search');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Custom-Key': 'secret-123',
      });
      expect(JSON.parse(String(init.body))).toEqual({
        query: 'typescript',
        count: 5,
        offset: 2,
      });
    });

    it('omits auth header when browserApiKey is empty and throws HttpStatusError on failure', async () => {
      expect(
        buildSearchHeaders({ browserApiKey: '   ', browserApiKeyHeader: 'X-API-Key' }),
      ).toEqual({
        Accept: 'application/json',
        'Content-Type': 'application/json',
      });

      globalThis.fetch = vi.fn(async () =>
        new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' }),
      ) as unknown as typeof fetch;

      await expect(
        webSearch(
          {
            browserApiUrl: 'https://ydc-index.io/v1/search',
            browserApiKey: 'bad',
            browserApiKeyHeader: 'X-API-Key',
          },
          'test',
        ),
      ).rejects.toBeInstanceOf(HttpStatusError);
    });

    it('fetches and strips HTML pages, and returns raw plain text for text/plain', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          textResponse('<html><body><p>Hello &amp; Bye</p><script>x()</script></body></html>'),
        )
        .mockResolvedValueOnce(textResponse('  plain <not-html> text  ', 'text/plain'));
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const htmlText = await fetchPageText('https://example.com/page');
      expect(htmlText).toBe('Hello & Bye');
      const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect((init.headers as Record<string, string>)['User-Agent']).toBe(USER_AGENT);

      const plainText = await fetchPageText('https://example.com/raw.txt');
      expect(plainText).toBe('plain <not-html> text');
    });
  });
});

describe('webPlugin', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetWebState();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('matches frozen plugin metadata and marks all commands ownerOnly with browserApiKey disabledReason', () => {
    expect(webPlugin.id).toBe('web');
    expect(webPlugin.category).toBe('AI & Tools');
    expect(webPlugin.defaultEnabled).toBe(false);
    expect(webPlugin.disabledReason?.(DEFAULT_NEKO_CONFIG)).toBeTruthy();
    expect(
      webPlugin.disabledReason?.({ ...DEFAULT_NEKO_CONFIG, browserApiKey: 'test-key' }),
    ).toBeNull();

    const triggers = webPlugin.commands.map((c) => c.trigger);
    expect(triggers).toEqual(['web', 'next', 'prev', 'open', 'read']);
    for (const cmd of webPlugin.commands) {
      expect(cmd.ownerOnly).toBe(true);
    }
    expect(getCommand('web').aliases).toEqual(['search']);
    expect(getCommand('read').aliases).toEqual(['browse', 'url']);
  });

  it('shows usage on empty .web and reports missing browserApiKey at command time', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const empty = mockContext({ trigger: 'web', argsText: '' });
    await getCommand('web').handler(empty.ctx);
    expect(empty.responses[0]).toContain('🌐 <b>Web search</b>');
    expect(empty.raw.edit).toHaveBeenCalledWith(expect.any(String), { parseMode: 'html' });

    const noKey = mockContext({
      trigger: 'web',
      argsText: 'nekoub',
      config: { browserApiKey: '' },
    });
    await getCommand('web').handler(noKey.ctx);
    expect(noKey.responses[0]).toContain('browserApiKey');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('searches, paginates with next/more/prev/back/.next/.prev, clamps offset, and isolates chats', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { query: string; count: number; offset: number };
      return jsonResponse({ results: { web: makeResults(PAGE_SIZE, body.offset) } });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // .next before any search
    const noStateNext = mockContext({ trigger: 'next', argsText: '', config: { browserApiKey: 'k' } });
    await getCommand('next').handler(noStateNext.ctx);
    expect(noStateNext.responses[0]).toContain('😿 No search to page through.');

    // Chat A searches page 0
    const chatA = -1001;
    const m0 = mockContext({
      trigger: 'web',
      argsText: 'vitest',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 50, chatId: chatA, isOutgoing: true }),
    });
    await getCommand('web').handler(m0.ctx);
    const page0Html = m0.responses.at(-1)!;
    expect(page0Html).toContain('🌐 <b>vitest</b>');
    expect(page0Html).toContain('<i>page 1</i>');
    expect(page0Html).toContain('<b>1. Result 1</b>');
    expect(page0Html).toContain('<b>10. Result 10</b>');

    // Chat B has no state
    const chatB = -2002;
    const prevB = mockContext({
      trigger: 'prev',
      argsText: '',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 60, chatId: chatB, isOutgoing: true }),
    });
    await getCommand('prev').handler(prevB.ctx);
    expect(prevB.responses[0]).toContain('😿 No search to page through.');

    // Chat A: .web next -> offset 1 (page 2, results 11..20)
    const m1 = mockContext({
      trigger: 'web',
      argsText: 'next',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 51, chatId: chatA, isOutgoing: true }),
    });
    await getCommand('web').handler(m1.ctx);
    expect(m1.responses.at(-1)).toContain('<i>page 2</i>');
    expect(m1.responses.at(-1)).toContain('<b>11. Result 11</b>');

    // Chat A: .web more -> offset 2 (page 3)
    const m2 = mockContext({
      trigger: 'web',
      argsText: 'more',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 52, chatId: chatA, isOutgoing: true }),
    });
    await getCommand('web').handler(m2.ctx);
    expect(m2.responses.at(-1)).toContain('<i>page 3</i>');

    // Chat A: .web back -> offset 1 (page 2)
    const mBack = mockContext({
      trigger: 'web',
      argsText: 'back',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 53, chatId: chatA, isOutgoing: true }),
    });
    await getCommand('web').handler(mBack.ctx);
    expect(mBack.responses.at(-1)).toContain('<i>page 2</i>');

    // Chat A: .prev -> offset 0, another .prev clamps to 0
    const mPrev0 = mockContext({
      trigger: 'prev',
      argsText: '',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 54, chatId: chatA, isOutgoing: true }),
    });
    await getCommand('prev').handler(mPrev0.ctx);
    expect(mPrev0.responses.at(-1)).toContain('<i>page 1</i>');

    const mPrevClamp = mockContext({
      trigger: 'prev',
      argsText: '',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 55, chatId: chatA, isOutgoing: true }),
    });
    await getCommand('prev').handler(mPrevClamp.ctx);
    expect(mPrevClamp.responses.at(-1)).toContain('<i>page 1</i>');

    // Advance past MAX_OFFSET and confirm clamping at page MAX_OFFSET + 1
    for (let i = 0; i < MAX_OFFSET + 2; i++) {
      const step = mockContext({
        trigger: 'next',
        argsText: '',
        config: { browserApiKey: 'k' },
        message: fakeMessage({ id: 100 + i, chatId: chatA, isOutgoing: true }),
      });
      await getCommand('next').handler(step.ctx);
    }
    const lastCallBody = JSON.parse(
      String((fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit])[1].body),
    ) as { offset: number };
    expect(lastCallBody.offset).toBe(MAX_OFFSET);
  });

  it('truncates long snippets to SNIPPET_LEN with ellipsis and escapes HTML', () => {
    const longSnippet = 'x'.repeat(SNIPPET_LEN + 40);
    const rendered = renderSearchResults(
      '<query>',
      0,
      [{ title: '<b>Title</b>', url: 'https://a.test/?x=1&y=2', snippet: longSnippet }],
      '.',
    );
    expect(rendered).toContain('🌐 <b>&lt;query&gt;</b>');
    expect(rendered).toContain('<b>1. &lt;b&gt;Title&lt;/b&gt;</b>');
    expect(rendered).toContain('https://a.test/?x=1&amp;y=2');
    expect(rendered).toContain(`${'x'.repeat(SNIPPET_LEN)}…`);
    expect(rendered).not.toContain('x'.repeat(SNIPPET_LEN + 1));
  });

  it('handles empty search results with 😿 state', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ results: { web: [] } }),
    ) as unknown as typeof fetch;

    const m = mockContext({
      trigger: 'web',
      argsText: 'zzznomatch',
      config: { browserApiKey: 'k' },
    });
    await getCommand('web').handler(m.ctx);
    expect(m.responses.at(-1)).toBe('😿 No results for <b>zzznomatch</b>.');
  });

  it('opens a result with expandable blockquote paging (3 max, 3700 free vs 7700 premium, 1.5s delay)', async () => {
    vi.useFakeTimers();

    const longBody = Array.from({ length: 4 }, (_, i) =>
      `${`word${i} `.repeat(600)}`.trim(),
    ).join('\n');
    expect(longBody.length).toBeGreaterThan(FREE_MESSAGE_LIMIT * 3);

    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          results: {
            web: [{ title: 'Long Doc', url: 'https://docs.test/long', snippet: 'Short snip' }],
          },
        }),
      )
      .mockResolvedValueOnce(textResponse(`<html><body><p>${longBody}</p></body></html>`))
      .mockResolvedValueOnce(
        textResponse(`<html><body><p>${'a'.repeat(5000)}</p></body></html>`),
      ) as unknown as typeof fetch;

    const chatId = -9001;
    const searchCtx = mockContext({
      trigger: 'web',
      argsText: 'docs',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 200, chatId, isOutgoing: true }),
    });
    await getCommand('web').handler(searchCtx.ctx);

    // Free user open -> splits at 3700, caps at 3 messages with 1.5s delay between parts
    const openFree = mockContext({
      trigger: 'open',
      argsText: '1',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 201, chatId, isOutgoing: true }),
    });
    const openPromise = getCommand('open').handler(openFree.ctx);
    await vi.advanceTimersByTimeAsync(PAGE_DELAY_MS * 4);
    await openPromise;

    // edit called for "Opening..." + part 1; send called for parts 2 and 3 (total 3 page msgs)
    expect(openFree.raw.send).toHaveBeenCalledTimes(MAX_PAGE_MESSAGES - 1);
    const page1 = openFree.responses[1];
    const page2 = openFree.responses[2];
    const page3 = openFree.responses[3];
    expect(page1).toContain('<blockquote expandable>');
    expect(page1).toContain('(1/');
    expect(page2).toContain('(2/');
    expect(page3).toContain(`(3/`);
    expect(page3).toContain('stopped here, but got more responses');

    // Premium user open -> 5000 chars fits in 1 single message (<= 7700 limit)
    const openPrem = mockContext({
      trigger: 'open',
      argsText: '1',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 202, chatId, isOutgoing: true }),
    });
    openPrem.client.getMe.mockResolvedValueOnce({
      id: 999,
      firstName: 'Owner',
      lastName: null,
      displayName: 'Owner',
      username: 'owner',
      phoneNumber: null,
      isBot: false,
      isPremium: true,
      isVerified: false,
      dcId: 2,
      hasPhoto: false,
    } as never);
    expect(5000).toBeLessThan(PREMIUM_MESSAGE_LIMIT);
    await getCommand('open').handler(openPrem.ctx);
    expect(openPrem.raw.send).not.toHaveBeenCalled();
    expect(openPrem.responses.at(-1)).toContain('<blockquote expandable>');
    expect(openPrem.responses.at(-1)).not.toContain('(1/');
  });

  it('falls back to search snippet when opening page fails, and supports .read without API key', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          results: {
            web: [{ title: 'Blocked Site', url: 'https://blocked.test', snippet: 'Cached preview' }],
          },
        }),
      )
      .mockResolvedValueOnce(textResponse('Forbidden', 'text/html', 403))
      .mockResolvedValueOnce(textResponse('<html><body><p>Direct read OK</p></body></html>')) as unknown as typeof fetch;

    const chatId = -7007;
    const s = mockContext({
      trigger: 'web',
      argsText: 'blocked',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 300, chatId, isOutgoing: true }),
    });
    await getCommand('web').handler(s.ctx);

    const o = mockContext({
      trigger: 'open',
      argsText: '1',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: 301, chatId, isOutgoing: true }),
    });
    await getCommand('open').handler(o.ctx);
    const fallbackMsg = o.responses.at(-1)!;
    expect(fallbackMsg).toContain('⚠️ Could not fetch the full page');
    expect(fallbackMsg).toContain('Cached preview');
    expect(fallbackMsg).toContain('<blockquote expandable>');

    // .read works with empty browserApiKey and auto-prepends https://
    const r = mockContext({
      trigger: 'read',
      argsText: 'example.com/article',
      config: { browserApiKey: '' },
    });
    await getCommand('read').handler(r.ctx);
    expect(r.responses.at(-1)).toContain('https://example.com/article');
    expect(r.responses.at(-1)).toContain('Direct read OK');
  });

  it('handles outgoing numeric reply to a results message (valid & out-of-range)', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ results: { web: makeResults(3, 0) } }),
      )
      .mockResolvedValueOnce(
        textResponse('<html><body><p>Opened via numeric reply</p></body></html>'),
      ) as unknown as typeof fetch;

    const chatId = -8080;
    const resultsMsgId = 400;
    const search = mockContext({
      trigger: 'web',
      argsText: 'reply-test',
      config: { browserApiKey: 'k' },
      message: fakeMessage({ id: resultsMsgId, chatId, isOutgoing: true }),
    });
    await getCommand('web').handler(search.ctx);

    const listener = webPlugin.messageListeners![0];
    expect(listener.outgoing).toBe(true);

    const nonNumMsg = fakeMessage({ id: 401, chatId, text: 'hello', isOutgoing: true, replyToId: resultsMsgId });
    expect(listener.filter!(nonNumMsg, search.engine as never)).toBe(false);

    const validReplyMsg = fakeMessage({ id: 402, chatId, text: '  2  ', isOutgoing: true, replyToId: resultsMsgId });
    expect(listener.filter!(validReplyMsg, search.engine as never)).toBe(true);

    const evCtx: MessageEventContext = {
      client: search.client as never,
      botClient: null,
      engine: search.engine as never,
      message: validReplyMsg,
      chatId,
      senderId: 999,
      isOwner: true,
      config: search.raw.config,
      native: search.raw.native,
      send: vi.fn(async () => []),
      getReply: vi.fn(async () => search.raw.message),
      log: vi.fn(),
    };
    await listener.handler(evCtx);
    const editCalls = search.client.editMessage.mock.calls.map((c) => c[0].text);
    expect(editCalls.at(-1)).toContain('📄 <b>Result 2</b>');
    expect(editCalls.at(-1)).toContain('Opened via numeric reply');

    // Out-of-range numeric reply (99 on a page with 1..3)
    const badReplyMsg = fakeMessage({ id: 403, chatId, text: '99', isOutgoing: true, replyToId: resultsMsgId });
    await listener.handler({ ...evCtx, message: badReplyMsg });
    expect(search.client.editMessage.mock.calls.at(-1)![0].text).toBe(
      '❌ This page has results 1–3.',
    );
  });
});
