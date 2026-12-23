import type { NekoConfig } from '../engine/types';
import { decodeHtmlEntities } from './html';

export const WEB_REQUEST_TIMEOUT_MS = 25_000;

export const WEB_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchOptions {
  apiUrl: string;
  apiKey?: string;
  apiKeyHeader?: string;
  count?: number;
  offset?: number;
  signal?: AbortSignal;
}

/** Normalize arbitrary search API JSON responses into `{ title, url, snippet }[]`. */
export function normalizeSearchResults(payload: unknown): WebSearchResult[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as Record<string, unknown>;
  const container = root.results ?? root;

  let items: unknown[] = [];
  if (Array.isArray(container)) {
    items = container;
  } else if (container && typeof container === 'object') {
    const obj = container as Record<string, unknown>;
    if (Array.isArray(obj.web)) items = obj.web;
    else if (Array.isArray(obj.news)) items = obj.news;
  }

  const out: WebSearchResult[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const url = String(item.url ?? item.link ?? '').trim();
    const title = String(item.title ?? item.name ?? url).trim();
    let snippet = String(item.description ?? item.snippet ?? '').trim();
    if (!snippet && Array.isArray(item.snippets) && item.snippets.length > 0) {
      snippet = String(item.snippets[0] ?? '').trim();
    }
    out.push({ title, url, snippet });
  }
  return out;
}

/** Run a web search against the configured You.com-compatible search endpoint. */
export async function webSearch(
  query: string,
  options: WebSearchOptions | Pick<NekoConfig, 'browserApiUrl' | 'browserApiKey' | 'browserApiKeyHeader'>,
  extra?: { count?: number; offset?: number; signal?: AbortSignal },
): Promise<WebSearchResult[]> {
  const isOpts = 'apiUrl' in options;
  const apiUrl = isOpts ? options.apiUrl : options.browserApiUrl;
  const apiKey = isOpts ? options.apiKey : options.browserApiKey;
  const apiKeyHeader = (isOpts ? options.apiKeyHeader : options.browserApiKeyHeader) || 'X-API-Key';
  const count = extra?.count ?? (isOpts ? options.count : undefined) ?? 10;
  const offset = extra?.offset ?? (isOpts ? options.offset : undefined) ?? 0;

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers[apiKeyHeader] = apiKey;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), WEB_REQUEST_TIMEOUT_MS);
  const parentSignal = extra?.signal ?? ('signal' in options ? options.signal : undefined);
  const onParentAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, count, offset }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Search HTTP ${response.status}: ${response.statusText}`);
    }
    const data: unknown = await response.json();
    return normalizeSearchResults(data);
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'head', 'template']);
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
]);

/** Lightweight dependency-free HTML -> readable plain text extractor. */
export function extractTextFromHtml(html: string): string {
  const parts: string[] = [];
  let skipDepth = 0;

  const tokenRegex = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*?)?\/?>|[^<]+|</g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(html)) !== null) {
    const token = match[0];

    if (token.startsWith('<!--')) continue;

    if (token.startsWith('</')) {
      const tag = (match[1] ?? '').toLowerCase();
      if (SKIP_TAGS.has(tag)) {
        if (skipDepth > 0) skipDepth -= 1;
      } else if (BLOCK_TAGS.has(tag)) {
        parts.push('\n');
      }
      continue;
    }

    if (token.startsWith('<') && match[1]) {
      const tag = match[1].toLowerCase();
      const selfClosing = token.endsWith('/>');
      if (SKIP_TAGS.has(tag) && !selfClosing) {
        skipDepth += 1;
      } else if (BLOCK_TAGS.has(tag)) {
        parts.push('\n');
      }
      continue;
    }

    if (skipDepth === 0) {
      const decoded = decodeHtmlEntities(token).trim();
      if (decoded) {
        parts.push(`${decoded} `);
      }
    }
  }

  return parts
    .join('')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Fetch a URL and return readable text (HTML stripped when appropriate). */
export async function fetchReadableText(url: string, signal?: AbortSignal): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), WEB_REQUEST_TIMEOUT_MS);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': WEB_USER_AGENT,
        Accept: 'text/html,*/*',
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const body = await response.text();
    if (contentType.includes('html') || body.slice(0, 1000).toLowerCase().includes('<html')) {
      return extractTextFromHtml(body);
    }
    return body.trim();
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onParentAbort);
  }
}
