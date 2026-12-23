/**
 * Shared You.com-compatible web search and lightweight HTML-to-text fetcher.
 * Pure TypeScript — ZERO react / react-native / node-only imports.
 */
import type { NekoConfig } from '../../engine/types';

export const REQUEST_TIMEOUT_MS = 25_000;
export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const DEFAULT_BROWSER_API_URL = 'https://ydc-index.io/v1/search';
const DEFAULT_API_KEY_HEADER = 'X-API-Key';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export class HttpStatusError extends Error {
  readonly status: number;
  readonly statusText: string;

  constructor(status: number, statusText: string, detail?: string) {
    const suffix = detail ? `: ${detail}` : '';
    super(`HTTP ${status}${statusText ? ` ${statusText}` : ''}${suffix}`);
    this.name = 'HttpStatusError';
    this.status = status;
    this.statusText = statusText;
  }
}

export function buildSearchHeaders(
  config: Pick<NekoConfig, 'browserApiKey' | 'browserApiKeyHeader'>,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const apiKey = config.browserApiKey?.trim();
  if (apiKey) {
    const headerName = config.browserApiKeyHeader?.trim() || DEFAULT_API_KEY_HEADER;
    headers[headerName] = apiKey;
  }
  return headers;
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
  }
  return '';
}

/**
 * Pull a normalized list of `{ title, url, snippet }` out of an arbitrary search API payload.
 * Supports You.com-style `{ results: { web, news } }`, `{ results: [...] }`, `{ web }`, `{ news }`, or top-level lists.
 */
export function normalizeSearchResults(payload: unknown): WebSearchResult[] {
  if (!payload || typeof payload !== 'object') {
    return [];
  }

  let items: unknown[] = [];
  if (Array.isArray(payload)) {
    items = payload;
  } else {
    const root = payload as Record<string, unknown>;
    const container =
      'results' in root && root.results !== undefined ? root.results : root;

    if (Array.isArray(container)) {
      items = container;
    } else if (container && typeof container === 'object') {
      const obj = container as Record<string, unknown>;
      if (Array.isArray(obj.web) && obj.web.length > 0) {
        items = obj.web;
      } else if (Array.isArray(obj.news) && obj.news.length > 0) {
        items = obj.news;
      }
    }
  }

  const results: WebSearchResult[] = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const url = firstNonEmptyString(item.url, item.link);
    const title = firstNonEmptyString(item.title, item.name, url);
    let snippet = firstNonEmptyString(item.description, item.snippet);
    if (!snippet && Array.isArray(item.snippets) && item.snippets.length > 0) {
      snippet = firstNonEmptyString(item.snippets[0]);
    }
    results.push({
      title: title.trim(),
      url: url.trim(),
      snippet: snippet.trim(),
    });
  }
  return results;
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
 * Run a You.com-compatible web search and return normalized results.
 */
export async function webSearch(
  config: Pick<NekoConfig, 'browserApiUrl' | 'browserApiKey' | 'browserApiKeyHeader'>,
  query: string,
  count = 10,
  offset = 0,
  signal?: AbortSignal,
): Promise<WebSearchResult[]> {
  const endpoint = config.browserApiUrl?.trim() || DEFAULT_BROWSER_API_URL;
  const { signal: reqSignal, cleanup } = createTimeoutSignal(REQUEST_TIMEOUT_MS, signal);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: buildSearchHeaders(config),
      body: JSON.stringify({ query, count, offset }),
      signal: reqSignal,
    });
    if (!response.ok) {
      let detail = '';
      try {
        detail = (await response.text()).trim().slice(0, 200);
      } catch {
        detail = '';
      }
      throw new HttpStatusError(response.status, response.statusText, detail);
    }
    const payload: unknown = await response.json();
    return normalizeSearchResults(payload);
  } finally {
    cleanup();
  }
}

const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'head',
  'template',
]);

const RAW_TEXT_SKIP_TAGS = new Set(['script', 'style']);

const BLOCK_TAGS = new Set([
  'p',
  'br',
  'div',
  'li',
  'ul',
  'ol',
  'tr',
  'section',
  'article',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'hr',
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  hellip: '\u2026',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  bull: '\u2022',
  middot: '\u00b7',
  times: '\u00d7',
  divide: '\u00f7',
  plusmn: '\u00b1',
  laquo: '\u00ab',
  raquo: '\u00bb',
  euro: '\u20ac',
  pound: '\u00a3',
  yen: '\u00a5',
  cent: '\u00a2',
  sect: '\u00a7',
  para: '\u00b6',
  deg: '\u00b0',
  frac12: '\u00bd',
  frac14: '\u00bc',
  frac34: '\u00be',
  larr: '\u2190',
  uarr: '\u2191',
  rarr: '\u2192',
  darr: '\u2193',
  harr: '\u2194',
  shy: '',
  zwnj: '',
  zwj: '',
};

/** Decode common named and numeric HTML character references. */
export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return full;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return full;
        }
      }
      return full;
    }
    const named = NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()];
    return named !== undefined ? named : full;
  });
}

function findTagClose(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * Pure HTML -> readable plain text extractor (zero external deps).
 * Strips script/style/noscript/svg/head/template, inserts newlines on block tags,
 * decodes HTML entities, and collapses whitespace.
 */
export function extractHtmlText(html: string): string {
  if (!html) return '';

  const parts: string[] = [];
  let textBuf = '';
  let skipDepth = 0;
  let rawSkipTag: string | null = null;
  const len = html.length;
  let i = 0;

  const flushText = () => {
    if (!textBuf) return;
    const text = decodeHtmlEntities(textBuf).trim();
    textBuf = '';
    if (text) parts.push(text + ' ');
  };

  while (i < len) {
    if (rawSkipTag !== null) {
      // Inside <script> or <style>: scan directly for matching </tag>
      const closeRe = new RegExp(`</${rawSkipTag}\\b[^>]*>`, 'gi');
      closeRe.lastIndex = i;
      const match = closeRe.exec(html);
      if (!match) {
        break;
      }
      i = match.index + match[0].length;
      rawSkipTag = null;
      skipDepth = Math.max(0, skipDepth - 1);
      continue;
    }

    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (skipDepth === 0) {
        textBuf += html.slice(i);
        flushText();
      }
      break;
    }

    if (lt > i && skipDepth === 0) {
      textBuf += html.slice(i, lt);
    }

    // Comment <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      flushText();
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (html.startsWith('<![CDATA[', lt)) {
      flushText();
      const end = html.indexOf(']]>', lt + 9);
      const inner = end === -1 ? html.slice(lt + 9) : html.slice(lt + 9, end);
      if (skipDepth === 0 && inner.trim()) {
        parts.push(inner.trim() + ' ');
      }
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Declaration <!...> or processing instruction <?...>
    const nextChar = html[lt + 1];
    if (nextChar === '!' || nextChar === '?') {
      flushText();
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Check if this is a tag (<tag or </tag)
    const isEnd = nextChar === '/';
    const nameStart = isEnd ? lt + 2 : lt + 1;
    let nameEnd = nameStart;
    while (nameEnd < len && /[a-zA-Z0-9:-]/.test(html[nameEnd])) {
      nameEnd++;
    }

    if (nameEnd === nameStart) {
      // Bare '<' in text (e.g., "a < b")
      if (skipDepth === 0) {
        textBuf += '<';
      }
      i = lt + 1;
      continue;
    }

    const tagClose = findTagClose(html, nameEnd);
    if (tagClose === -1) {
      // Unclosed tag at EOF
      flushText();
      break;
    }

    flushText();
    const tagName = html.slice(nameStart, nameEnd).toLowerCase();
    const rawInside = html.slice(nameEnd, tagClose);
    const selfClosing = !isEnd && /\/\s*$/.test(rawInside);

    if (isEnd) {
      if (SKIP_TAGS.has(tagName) && skipDepth > 0) {
        skipDepth--;
      } else if (skipDepth === 0 && BLOCK_TAGS.has(tagName)) {
        parts.push('\n');
      }
    } else {
      if (SKIP_TAGS.has(tagName)) {
        if (!selfClosing) {
          skipDepth++;
          if (skipDepth === 1 && RAW_TEXT_SKIP_TAGS.has(tagName)) {
            rawSkipTag = tagName;
          }
        }
      } else if (skipDepth === 0 && BLOCK_TAGS.has(tagName)) {
        parts.push('\n');
      }
    }

    i = tagClose + 1;
  }

  flushText();

  return parts
    .join('')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Fetch a URL and return readable text (HTML stripped when HTML is detected).
 */
export async function fetchPageText(
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  const { signal: reqSignal, cleanup } = createTimeoutSignal(REQUEST_TIMEOUT_MS, signal);
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,*/*',
      },
      signal: reqSignal,
    });
    if (!response.ok) {
      throw new HttpStatusError(response.status, response.statusText);
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const body = await response.text();
    const head = body.slice(0, 1000).toLowerCase();
    if (
      contentType.includes('html') ||
      head.includes('<html') ||
      head.includes('<!doctype html')
    ) {
      return extractHtmlText(body);
    }
    return body.trim();
  } finally {
    cleanup();
  }
}
