/**
 * HTML escaping, Telegram UTF-16 tag-safe splitting, markdown stripping,
 * and `<tg-time>` formatting utilities.
 *
 * Pure TypeScript — zero React Native dependencies.
 */

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? full;
  });
}

/**
 * In JavaScript, `string.length` IS the exact UTF-16 code unit count,
 * matching Telegram's message entity & 4096-unit limit.
 */
export function utf16Length(text: string): number {
  return text.length;
}

interface OpenTag {
  name: string;
  openText: string;
}

const VOID_HTML_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'source', 'track', 'wbr']);

/**
 * Compute visible UTF-16 character length of a Telegram HTML string
 * (tags excluded, entities decoded).
 */
export function visibleHtmlLength(markup: string): number {
  const withoutTags = markup.replace(/<!--[\s\S]*?-->|<[^>]+>/g, '');
  return decodeHtmlEntities(withoutTags).length;
}

/**
 * Tag-preserving UTF-16 splitter for Telegram HTML messages (default limit: 4096).
 * Closes open tags at chunk boundaries and re-opens them in the next chunk so
 * Telegram never rejects split HTML messages with ENTITY_BOUNDS_INVALID / BAD_REQUEST.
 */
export function splitHtmlMessage(text: string, limit = 4096): string[] {
  if (visibleHtmlLength(text) <= limit && text.length <= limit) {
    return [text];
  }

  const chunks: string[] = [];
  const stack: OpenTag[] = [];
  let parts: string[] = [];
  let visibleLen = 0;

  const closingTags = (): string =>
    stack
      .slice()
      .reverse()
      .map((t) => `</${t.name}>`)
      .join('');

  const openingTags = (): string => stack.map((t) => t.openText).join('');

  const flush = (): void => {
    const content = parts.join('');
    if (content.length > 0) {
      chunks.push(content + closingTags());
    }
    parts = stack.length > 0 ? [openingTags()] : [];
    visibleLen = 0;
  };

  const appendToken = (raw: string, visibleDelta: number): void => {
    if (visibleDelta > 0 && visibleLen + visibleDelta > limit) {
      if (visibleLen === 0) {
        throw new Error(`HTML token exceeds chunk limit (${limit})`);
      }
      flush();
    }
    parts.push(raw);
    visibleLen += visibleDelta;
  };

  // Tokenize HTML into comments, tags, entities, and text runs
  const tokenRegex = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*?)?\/?>|&(?:#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);|[^<&]+|[<&]/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    const token = match[0];

    if (token.startsWith('<!--')) {
      appendToken(token, 0);
      continue;
    }

    if (token.startsWith('</')) {
      const tagName = (match[1] ?? '').toLowerCase();
      appendToken(token, 0);
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === tagName) {
          stack.splice(i);
          break;
        }
      }
      continue;
    }

    if (token.startsWith('<') && match[1]) {
      const tagName = match[1].toLowerCase();
      const selfClosing = token.endsWith('/>') || VOID_HTML_TAGS.has(tagName);
      appendToken(token, 0);
      if (!selfClosing) {
        stack.push({ name: tagName, openText: token });
      }
      continue;
    }

    if (token.startsWith('&') && token.endsWith(';')) {
      const decoded = decodeHtmlEntities(token);
      appendToken(token, decoded.length);
      continue;
    }

    // Plain text: iterate by full Unicode code points so surrogate pairs aren't split
    let i = 0;
    while (i < token.length) {
      const cp = token.codePointAt(i)!;
      const charLen = cp > 0xffff ? 2 : 1;
      const charStr = token.slice(i, i + charLen);
      appendToken(charStr, charLen);
      i += charLen;
    }
  }

  const tail = parts.join('');
  if (tail.length > 0 && (chunks.length === 0 || visibleLen > 0)) {
    chunks.push(tail + closingTags());
  }

  return chunks.length > 0 ? chunks : [''];
}

/**
 * Strip common Markdown syntax into clean readable plain text (used by AI search & previews).
 */
export function stripMarkdown(input: string): string {
  return input
    .replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/^\s*>\s?/gm, '')
    .trim();
}

/**
 * Convert basic Markdown (code fences, inline code, bold, italic, links, blockquotes)
 * into Telegram-compatible HTML safely.
 */
export function markdownToTelegramHtml(md: string): string {
  const placeholders: string[] = [];
  const hold = (htmlSnippet: string): string => {
    const idx = placeholders.length;
    placeholders.push(htmlSnippet);
    return `\u0000PH${idx}\u0000`;
  };

  // 1. Preserve fenced code blocks first
  let out = md.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_m, lang: string, code: string) => {
    const escapedCode = escapeHtml(code.replace(/\n$/, ''));
    const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
    return hold(`<pre><code${cls}>${escapedCode}</code></pre>`);
  });

  // 2. Preserve inline code
  out = out.replace(/`([^`\n]+)`/g, (_m, code: string) => hold(`<code>${escapeHtml(code)}</code>`));

  // 3. Escape remaining HTML
  out = escapeHtml(out);

  // 4. Links [label](url)
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|tg:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) => {
    return `<a href="${url}">${label}</a>`;
  });

  // 5. Headings -> bold
  out = out.replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>');

  // 6. Bold / Italic / Strikethrough
  out = out.replace(/\*\*(.+?)\*\*/gs, '<b>$1</b>');
  out = out.replace(/__(.+?)__/gs, '<b>$1</b>');
  out = out.replace(/(^|[^\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>');
  out = out.replace(/~~(.+?)~~/gs, '<s>$1</s>');

  // 7. Restore code placeholders
  out = out.replace(/\u0000PH(\d+)\u0000/g, (_m, idxStr: string) => placeholders[Number(idxStr)] ?? '');

  return out;
}

/** Format a Telegram `<tg-time>` tag (used by SangMata & Todoist). */
export function formatTgTime(unixSeconds: number, fallbackText: string, format = 'dt'): string {
  return `<tg-time unix="${Math.floor(unixSeconds)}" format="${escapeHtml(format)}">${escapeHtml(fallbackText)}</tg-time>`;
}
