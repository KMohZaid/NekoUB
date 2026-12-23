/**
 * Pure formatting, Markdown→Telegram HTML rendering, HTML-safe pagination,
 * token usage accounting, and response collapse/cap helpers for the `.ai` plugin.
 *
 * ZERO imports from `react`, `react-native`, or `expo-*`.
 */
import type { Message } from '@mtcute/core';
import { escapeHtml, messageText } from '../core/helpers';

export const FREE_MESSAGE_LIMIT = 3700;
export const PREMIUM_MESSAGE_LIMIT = 7700;
export const MAX_AI_MESSAGES = 3;
export const MAX_REPLY_CONTEXT = 2000;
export const MAX_CONTEXT_MESSAGES = 100;
export const SHOW_MORE_VISIBLE_LIMIT = 2500;
export const RICH_MESSAGE_LIMIT_BYTES = 32768;
export const RICH_MESSAGE_TRUNCATION =
  "\n\n[Response shortened to fit Telegram's rich-message limit.]";

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiTokenUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  prompt_tokens_details?: {
    cached_tokens?: number;
    cache_read_input_tokens?: number;
  };
  input_tokens_details?: {
    cached_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

export interface PromptTokenEstimate {
  historyTokens: number;
  currentTokens: number;
}

export interface AppendTokenUsageOptions {
  elapsedSeconds?: number | null;
  promptEstimate?: PromptTokenEstimate | null;
}

const UTF8_ENCODER = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).length;
}

/** Validate `-c` / `--context` count (must be 1..100 when specified). */
export function validateContextCount(value: number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (!Number.isInteger(value) || value < 1 || value > MAX_CONTEXT_MESSAGES) {
    throw new Error(`Context count must be between 1 and ${MAX_CONTEXT_MESSAGES}.`);
  }
  return value;
}

/** Format an integer token count with comma grouping and k/M/B abbreviation. */
export function formatTokenCount(value: number): string {
  const n = Math.trunc(value);
  const exact = n.toLocaleString('en-US');
  if (Math.abs(n) < 1000) return exact;
  const scales: ReadonlyArray<[number, string]> = [
    [1_000_000_000, 'B'],
    [1_000_000, 'M'],
    [1_000, 'k'],
  ];
  for (const [scale, suffix] of scales) {
    if (Math.abs(n) >= scale) {
      const short = (n / scale).toFixed(1).replace(/\.0$/, '');
      return `${exact} (${short}${suffix})`;
    }
  }
  return exact;
}

/** Rough token estimate (~4 characters per token, rounded up). */
export function estimateTokens(text: string): number {
  return Math.floor((text.length + 3) / 4);
}

/** Estimate prompt tokens split into prior history/system and current user turn. */
export function estimatePromptTokens(
  messages: ReadonlyArray<Pick<AiChatMessage, 'content'>>,
): PromptTokenEstimate {
  if (messages.length === 0) {
    return { historyTokens: 0, currentTokens: 0 };
  }
  const currentPrompt = String(messages[messages.length - 1]?.content ?? '');
  const historyText = messages
    .slice(0, -1)
    .map((m) => String(m.content ?? ''))
    .join('\n');
  return {
    historyTokens: estimateTokens(historyText),
    currentTokens: estimateTokens(currentPrompt),
  };
}

/** Append token usage and elapsed-time footer after a horizontal rule. */
export function appendTokenUsage(
  content: string,
  usage: AiTokenUsage | null | undefined,
  options: AppendTokenUsageOptions = {},
): string {
  const footerLines: string[] = [];
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let cachedTokens: number | undefined;

  if (usage && typeof usage === 'object') {
    const rawIn = usage.prompt_tokens ?? usage.input_tokens;
    const rawOut = usage.completion_tokens ?? usage.output_tokens;
    if (typeof rawIn === 'number' && Number.isFinite(rawIn)) inputTokens = Math.trunc(rawIn);
    if (typeof rawOut === 'number' && Number.isFinite(rawOut)) outputTokens = Math.trunc(rawOut);

    const details = usage.prompt_tokens_details ?? usage.input_tokens_details;
    if (details && typeof details === 'object') {
      const rawCached = details.cached_tokens ?? details.cache_read_input_tokens;
      if (typeof rawCached === 'number' && Number.isFinite(rawCached)) {
        cachedTokens = Math.trunc(rawCached);
      }
    }
  }

  const firstLine: string[] = [];
  if (inputTokens !== undefined) {
    firstLine.push(`Input tokens: ${formatTokenCount(inputTokens)}`);
  }
  if (outputTokens !== undefined) {
    firstLine.push(`Output tokens: ${formatTokenCount(outputTokens)}`);
  }
  if (firstLine.length > 0) {
    footerLines.push(firstLine.join(' · '));
  }

  const promptLine: string[] = [];
  if (options.promptEstimate) {
    const { historyTokens, currentTokens } = options.promptEstimate;
    promptLine.push(
      `Prompt tokens: ~${formatTokenCount(historyTokens + currentTokens)} ` +
        `(history ~${formatTokenCount(historyTokens)} + ` +
        `current ~${formatTokenCount(currentTokens)})`,
    );
  }
  if (cachedTokens !== undefined) {
    promptLine.push(`Cached tokens: ${formatTokenCount(cachedTokens)}`);
  }
  if (promptLine.length > 0) {
    footerLines.push(promptLine.join(' · '));
  }

  const elapsed = options.elapsedSeconds;
  if (inputTokens !== undefined && outputTokens !== undefined) {
    const rawTotal = usage?.total_tokens;
    const total =
      typeof rawTotal === 'number' && Number.isFinite(rawTotal)
        ? Math.trunc(rawTotal)
        : inputTokens + outputTokens;
    const totalLine = [`Total: ${formatTokenCount(total)}`];
    if (typeof elapsed === 'number' && Number.isFinite(elapsed)) {
      totalLine.push(`Time: ${elapsed.toFixed(1)}s`);
    }
    footerLines.push(totalLine.join(' · '));
  } else if (typeof elapsed === 'number' && Number.isFinite(elapsed)) {
    footerLines.push(`Time: ${elapsed.toFixed(1)}s`);
  }

  if (footerLines.length === 0) return content;
  return `${content}\n\n---\n\n${footerLines.join('\n')}`;
}

const RICH_VISIBLE_MARKUP_RE = /```[\w+-]*\n?|\*\*|__|~~|\|\||`|<[^>]+>/g;
const RICH_LINK_RE = /!?\[([^\]]*)\]\(([^)]+)\)/g;
const SECTION_HEADING_RE = /^(?:##\s+|\d+\.\s+)/;

/** Visible text length excluding Markdown syntax, link URLs, and HTML tags. */
export function visibleRichTextLength(text: string): number {
  const withoutLinks = text.replace(RICH_LINK_RE, (_m, label: string) => label);
  return withoutLinks.replace(RICH_VISIBLE_MARKUP_RE, '').length;
}

/**
 * Collapse long Markdown answers after the 3rd `##`/numbered heading or once
 * visible length crosses `threshold`, avoiding splits inside code fences or tables.
 */
export function collapseLongAnswer(
  content: string,
  threshold: number = SHOW_MORE_VISIBLE_LIMIT,
): string {
  const lines = content.match(/[^\n]*\n|[^\n]+/g) ?? [];
  let visibleLength = 0;
  let insideFence = false;
  let sectionCount = 0;
  let splitIndex: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trimStart().startsWith('```')) {
      insideFence = !insideFence;
    }
    const isHeading = !insideFence && SECTION_HEADING_RE.test(line);
    if (isHeading) {
      sectionCount += 1;
      if (sectionCount === 3) {
        splitIndex = i;
        break;
      }
    }

    visibleLength += visibleRichTextLength(line);
    if (insideFence || visibleLength < threshold) {
      continue;
    }

    const isTableRow = line.trimStart().startsWith('|');
    const nextLineIsTable =
      i + 1 < lines.length && lines[i + 1].trimStart().startsWith('|');
    if (isTableRow || nextLineIsTable) {
      continue;
    }
    if (line.trim() === '') {
      splitIndex = i + 1;
      break;
    }
  }

  if (splitIndex === null || splitIndex >= lines.length) {
    return content;
  }

  const visibleText = lines.slice(0, splitIndex).join('').trimEnd();
  const remainingText = lines.slice(splitIndex).join('').trim();
  if (!remainingText) {
    return content;
  }

  return (
    `${visibleText}\n\n<details><summary>Show more</summary>\n\n` +
    `${remainingText}\n\n</details>`
  );
}

/**
 * Cap a string cleanly to at most `maxBytes` UTF-8 bytes, never splitting a
 * multi-byte character or surrogate pair, and preferring a newline boundary.
 */
export function capUtf8Bytes(
  text: string,
  maxBytes: number = RICH_MESSAGE_LIMIT_BYTES,
  marker: string = RICH_MESSAGE_TRUNCATION,
): string {
  if (utf8ByteLength(text) <= maxBytes) {
    return text;
  }
  const markerBytes = utf8ByteLength(marker);
  const targetBytes = Math.max(0, maxBytes - markerBytes);

  // Walk Unicode code points so we never cut mid-surrogate or mid-UTF-8 char.
  let bytes = 0;
  let endCodeUnit = 0;
  for (const ch of text) {
    const chBytes = utf8ByteLength(ch);
    if (bytes + chBytes > targetBytes) break;
    bytes += chBytes;
    endCodeUnit += ch.length;
  }

  let prefix = text.slice(0, endCodeUnit);
  const newlineIdx = prefix.lastIndexOf('\n');
  if (newlineIdx > Math.floor(prefix.length / 2)) {
    prefix = prefix.slice(0, newlineIdx);
  }
  return prefix.trimEnd() + marker;
}

/** Collapse long Markdown content and enforce the 32768-byte UTF-8 cap. */
export function prepareRichAnswer(
  content: string,
  maxBytes: number = RICH_MESSAGE_LIMIT_BYTES,
  collapseThreshold: number = SHOW_MORE_VISIBLE_LIMIT,
): string {
  if (!content || !content.trim()) {
    throw new Error('The model returned an empty rich answer.');
  }
  const collapsed = collapseLongAnswer(content.trim(), collapseThreshold);
  return capUtf8Bytes(collapsed, maxBytes, RICH_MESSAGE_TRUNCATION);
}

// ---------------------------------------------------------------------------
// Table flattening & Markdown stripping (exact port of Python's _strip_markdown)
// ---------------------------------------------------------------------------

const SEP_CELL_RE = /^:?-{2,}:?$/;
const HTML_BR_RE = /<br\s*\/?>/gi;
const HTML_TAG_RE = /<\/?[a-zA-Z][^>]*>/g;
const LATEX_DELIM_RE = /\\[()[\]]|\$\$/g;
const LATEX_WORDS: ReadonlyArray<[string, string]> = [
  ['\\times', '×'],
  ['\\cdot', '·'],
  ['\\approx', '≈'],
  ['\\geq', '≥'],
  ['\\leq', '≤'],
  ['\\rightarrow', '→'],
  ['\\to', '→'],
  ['\\infty', '∞'],
  ['\\pm', '±'],
  ['\\ldots', '…'],
  ['\\dots', '…'],
];

function isTableLine(line: string): boolean {
  const s = line.trim();
  return s.length > 0 && s.startsWith('|') && s.endsWith('|');
}

function parseTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|')) row = row.slice(0, -1);
  return row.split('|').map((cell) => cell.replace(HTML_BR_RE, ' ').trim());
}

function isSepRow(cells: string[]): boolean {
  return (
    cells.length > 0 &&
    cells.every((c) => SEP_CELL_RE.test(c.replace(/\s+/g, '')))
  );
}

function renderPlainTable(block: string[]): string[] {
  let parsed = block.map(parseTableRow);
  let header: string[] | null = null;
  if (parsed.length >= 2 && isSepRow(parsed[1])) {
    header = parsed[0];
    parsed = parsed.slice(2);
  } else {
    parsed = parsed.filter((row) => !isSepRow(row));
  }

  const lines: string[] = [];
  for (const cells of parsed) {
    const nonempty = cells.filter(Boolean);
    if (nonempty.length === 0) continue;
    if (cells.length === 2 && cells[0] && cells[1]) {
      lines.push(`• ${cells[0]}: ${cells[1]}`);
    } else if (header && header.length === cells.length) {
      lines.push(`• ${cells[0] || '—'}`);
      for (let i = 1; i < cells.length; i++) {
        if (cells[i]) {
          const label = header[i].trim() || `Column ${i + 1}`;
          lines.push(`  ${label}: ${cells[i]}`);
        }
      }
    } else {
      lines.push('• ' + nonempty.join(' — '));
    }
  }
  return lines;
}

function flattenTables(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (isTableLine(lines[i])) {
      const block: string[] = [];
      while (i < lines.length && isTableLine(lines[i])) {
        block.push(lines[i]);
        i += 1;
      }
      out.push(...renderPlainTable(block));
    } else {
      out.push(lines[i]);
      i += 1;
    }
  }
  return out.join('\n');
}

/** Convert Markdown/HTML/LaTeX into clean plain text (used by `.ai search`). */
export function stripMarkdown(input: string): string {
  if (!input) return '';
  let text = input.replace(/\r\n/g, '\n');
  text = text.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_m, body: string) => body);
  text = text.replace(/`([^`]+)`/g, '$1');
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, '$1 ($2)');
  text = flattenTables(text);
  text = text.replace(HTML_BR_RE, '\n');
  text = text.replace(HTML_TAG_RE, '');
  text = text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  text = text.replace(LATEX_DELIM_RE, '');
  for (const [cmd, sym] of LATEX_WORDS) {
    text = text.split(cmd).join(sym);
  }
  text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '');
  text = text.replace(/^[ \t]{0,3}(?:[-*_=][ \t]*){2,}$/gm, '');
  text = text.replace(/^[ \t]{0,3}>[ \t]?/gm, '');
  text = text.replace(/(\*\*|__)(.+?)\1/g, '$2');
  text = text.replace(/~~(.+?)~~/g, '$1');
  text = text.replace(/(?<!\w)_(?=\S)(.+?)(?<=\S)_(?!\w)/g, '$1');
  text = text.replace(/(?<!\*)\*(?=\S)(.+?)(?<=\S)\*(?!\*)/g, '$1');
  text = text.replace(/^([ \t]*)[-*+][ \t]+/gm, '$1• ');
  text = text.replace(/[ \t]+\n/g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

// ---------------------------------------------------------------------------
// Markdown → Telegram HTML Renderer
// ---------------------------------------------------------------------------

const SAFE_URL_SCHEME_RE = /^(?:https?:|tg:|mailto:)/i;

function isSafeTelegramUrl(url: string): boolean {
  return SAFE_URL_SCHEME_RE.test(url.trim());
}

export interface RenderHtmlOptions {
  /** If true, convert blockquotes & details to prefixed text to avoid nesting inside an outer `<blockquote>`. */
  flattenBlockquotes?: boolean;
}

/**
 * Render Markdown (including fenced code, inline code, headings, bold/italic/strike/spoiler,
 * links, tables, lists, blockquotes, `<tg-button>`, and `<details>`) into valid Telegram HTML.
 */
export function renderMarkdownToTelegramHtml(
  markdown: string,
  options: RenderHtmlOptions = {},
): string {
  if (!markdown) return '';
  const flattenBlockquotes = options.flattenBlockquotes ?? false;
  let text = markdown.replace(/\r\n/g, '\n');

  // Auto-close an unclosed code fence (common during live streaming previews).
  const fenceMatches = text.match(/^[ \t]*```/gm);
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    text += '\n```';
  }

  const blockPlaceholders: string[] = [];
  const makeBlockToken = (html: string): string => {
    const idx = blockPlaceholders.length;
    blockPlaceholders.push(html);
    return `\u0000B${idx}\u0000`;
  };

  // 1. Extract fenced code blocks first so inner characters are untouched.
  text = text.replace(
    /^[ \t]*```([a-zA-Z0-9_+#.-]*)[ \t]*\n?([\s\S]*?)^[ \t]*```[ \t]*$/gm,
    (_m, rawLang: string, rawCode: string) => {
      const code = rawCode.replace(/\n$/, '');
      const lang = rawLang.trim();
      const escapedCode = escapeHtml(code);
      const html = lang
        ? `<pre><code class="language-${escapeHtml(lang)}">${escapedCode}</code></pre>`
        : `<pre>${escapedCode}</pre>`;
      return makeBlockToken(html);
    },
  );

  // 2. Extract <details><summary>...</summary>...</details> collapsible blocks.
  text = text.replace(
    /<details(?:\s+open)?>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi,
    (_m, rawSummary: string, rawBody: string) => {
      const summaryHtml = renderInlineMarkdown(rawSummary.trim());
      const bodyHtml = renderMarkdownToTelegramHtml(rawBody.trim(), {
        flattenBlockquotes: true,
      });
      const combined = summaryHtml
        ? bodyHtml
          ? `<b>${summaryHtml}</b>\n${bodyHtml}`
          : `<b>${summaryHtml}</b>`
        : bodyHtml;
      if (flattenBlockquotes) {
        return makeBlockToken(
          combined
            .split('\n')
            .map((l) => `▎ ${l}`)
            .join('\n'),
        );
      }
      return makeBlockToken(`<blockquote expandable>${combined}</blockquote>`);
    },
  );

  // 3. Process lines for block-level constructs: tables, blockquotes, headings, rules, lists.
  const lines = text.split('\n');
  const outLines: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Placeholder-only line
    if (/^\u0000B\d+\u0000$/.test(line.trim())) {
      outLines.push(line.trim());
      i += 1;
      continue;
    }

    // Markdown table block
    if (isTableLine(line)) {
      const block: string[] = [];
      while (i < lines.length && isTableLine(lines[i])) {
        block.push(lines[i]);
        i += 1;
      }
      outLines.push(...renderHtmlTable(block));
      continue;
    }

    // Expandable blockquote (`**>` prefix) or standard blockquote (`>` prefix)
    if (/^[ \t]{0,3}(?:\*\*>|>)[ \t]?/.test(line)) {
      const isExpandable = /^[ \t]{0,3}\*\*>/.test(line);
      const quoteLines: string[] = [];
      while (i < lines.length && /^[ \t]{0,3}(?:\*\*>|>)[ \t]?/.test(lines[i])) {
        const stripped = lines[i].replace(/^[ \t]{0,3}(?:\*\*>|>)[ \t]?/, '');
        quoteLines.push(renderInlineMarkdown(stripped));
        i += 1;
      }
      if (flattenBlockquotes) {
        outLines.push(...quoteLines.map((q) => `▎ ${q}`));
      } else {
        const openTag = isExpandable ? '<blockquote expandable>' : '<blockquote>';
        outLines.push(`${openTag}${quoteLines.join('\n')}</blockquote>`);
      }
      continue;
    }

    // Horizontal rule (`---`, `***`, `___`)
    if (/^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/.test(line)) {
      outLines.push('──────────');
      i += 1;
      continue;
    }

    // Heading (`# .. ######`)
    const headingMatch = line.match(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?$/);
    if (headingMatch) {
      outLines.push(`<b>${renderInlineMarkdown(headingMatch[1].trim())}</b>`);
      i += 1;
      continue;
    }

    // Task list item (`- [x] ...` or `- [ ] ...`)
    const taskMatch = line.match(/^([ \t]*)[-*+][ \t]+\[([ xX])\][ \t]+(.*)$/);
    if (taskMatch) {
      const [, indent, mark, body] = taskMatch;
      const box = mark.toLowerCase() === 'x' ? '☑' : '☐';
      outLines.push(`${indent}${box} ${renderInlineMarkdown(body)}`);
      i += 1;
      continue;
    }

    // Unordered list item (`- ...`, `* ...`, `+ ...`)
    const bulletMatch = line.match(/^([ \t]*)[-*+][ \t]+(.*)$/);
    if (bulletMatch) {
      const [, indent, body] = bulletMatch;
      outLines.push(`${indent}• ${renderInlineMarkdown(body)}`);
      i += 1;
      continue;
    }

    // Regular text line
    outLines.push(renderInlineMarkdown(line));
    i += 1;
  }

  let rendered = outLines.join('\n');
  // Restore block placeholders (use split/join or replacer to avoid `$` replacement issues).
  rendered = rendered.replace(/\u0000B(\d+)\u0000/g, (_m, id: string) => {
    return blockPlaceholders[Number(id)] ?? '';
  });

  rendered = rendered.replace(/[ \t]+\n/g, '\n');
  rendered = rendered.replace(/\n{3,}/g, '\n\n');
  return rendered.trim();
}

function renderHtmlTable(block: string[]): string[] {
  let parsed = block.map(parseTableRow);
  let header: string[] | null = null;
  if (parsed.length >= 2 && isSepRow(parsed[1])) {
    header = parsed[0];
    parsed = parsed.slice(2);
  } else {
    parsed = parsed.filter((row) => !isSepRow(row));
  }

  const lines: string[] = [];
  for (const cells of parsed) {
    const nonempty = cells.filter(Boolean);
    if (nonempty.length === 0) continue;
    if (cells.length === 2 && cells[0] && cells[1]) {
      lines.push(`• <b>${renderInlineMarkdown(cells[0])}</b>: ${renderInlineMarkdown(cells[1])}`);
    } else if (header && header.length === cells.length) {
      lines.push(`• <b>${renderInlineMarkdown(cells[0] || '—')}</b>`);
      for (let i = 1; i < cells.length; i++) {
        if (cells[i]) {
          const label = header[i].trim() || `Column ${i + 1}`;
          lines.push(
            `  <i>${renderInlineMarkdown(label)}</i>: ${renderInlineMarkdown(cells[i])}`,
          );
        }
      }
    } else {
      lines.push('• ' + nonempty.map((c) => renderInlineMarkdown(c)).join(' — '));
    }
  }
  return lines;
}

function renderInlineMarkdown(input: string): string {
  if (!input) return '';
  const placeholders: string[] = [];
  const hold = (html: string): string => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `\u0000I${idx}\u0000`;
  };

  let s = input.replace(HTML_BR_RE, '\n');

  // Preserve block placeholder tokens if present inline
  s = s.replace(/\u0000B\d+\u0000/g, (tok) => hold(tok));

  // Inline code spans (`...`)
  s = s.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    hold(`<code>${escapeHtml(code)}</code>`),
  );

  // Telegram rich <tg-button ... url="...">label</tg-button>
  s = s.replace(
    /<tg-button\b[^>]*\burl=["']([^"']+)["'][^>]*>([\s\S]*?)<\/tg-button>/gi,
    (_m, url: string, label: string) => {
      const cleanLabel = escapeHtml(label.trim() || url);
      return isSafeTelegramUrl(url)
        ? hold(`<a href="${escapeHtml(url.trim())}">${cleanLabel}</a>`)
        : hold(cleanLabel);
    },
  );

  // Images ![alt](url)
  s = s.replace(
    /!\[([^\]]*)\]\(((?:\([^()\s]*\)|[^()\s])+)(?:\s+"[^"]*")?\)/g,
    (_m, alt: string, url: string) => {
      const label = escapeHtml(alt || url);
      return isSafeTelegramUrl(url)
        ? hold(`<a href="${escapeHtml(url)}">${label}</a>`)
        : hold(label);
    },
  );

  // Links [label](url)
  s = s.replace(
    /\[([^\]]+)\]\(((?:\([^()\s]*\)|[^()\s])+)(?:\s+"[^"]*")?\)/g,
    (_m, label: string, url: string) => {
      const renderedLabel = applyInlineFormatting(escapeHtml(label));
      return isSafeTelegramUrl(url)
        ? hold(`<a href="${escapeHtml(url)}">${renderedLabel}</a>`)
        : hold(`${renderedLabel} (${escapeHtml(url)})`);
    },
  );

  // Escape HTML special chars before adding our Telegram tags
  s = escapeHtml(s);

  // Apply bold, italic, strikethrough, spoiler
  s = applyInlineFormatting(s);

  // Restore inline placeholders
  s = s.replace(/\u0000I(\d+)\u0000/g, (_m, id: string) => placeholders[Number(id)] ?? '');
  return s;
}

function applyInlineFormatting(escaped: string): string {
  let s = escaped;
  s = s.replace(/\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*/g, '<b><i>$1</i></b>');
  s = s.replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<b>$1</b>');
  s = s.replace(/(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)/g, '<b>$1</b>');
  s = s.replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<s>$1</s>');
  s = s.replace(/\|\|(?=\S)(.+?)(?<=\S)\|\|/g, '<tg-spoiler>$1</tg-spoiler>');
  s = s.replace(/(?<!\*)\*(?=\S)([^*\n]+?)(?<=\S)\*(?!\*)/g, '<i>$1</i>');
  s = s.replace(/(?<!\w)_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)/g, '<i>$1</i>');
  return s;
}

// ---------------------------------------------------------------------------
// Pagination & Tag-Safe HTML Chunking
// ---------------------------------------------------------------------------

/** Line-preserving text splitter (exact port of Python's `split_text_into_chunks`). */
export function splitAiChunks(text: string, limit: number): string[] {
  const maxLen = Math.max(1, limit);
  const chunks: string[] = [];
  let current = '';

  for (const line of text.split('\n')) {
    let pieces: string[];
    if (line.length > maxLen) {
      pieces = [];
      let remainder = line;
      while (remainder.length > maxLen) {
        let splitAt = remainder.lastIndexOf(' ', maxLen);
        if (splitAt <= 0) splitAt = maxLen;
        pieces.push(remainder.slice(0, splitAt));
        remainder = remainder.slice(splitAt).replace(/^ +/, '');
      }
      if (remainder) pieces.push(remainder);
    } else {
      pieces = [line];
    }

    for (const piece of pieces) {
      const candidate = current ? `${current}\n${piece}` : piece;
      if (candidate.length > maxLen) {
        if (current) chunks.push(current);
        current = piece;
      } else {
        current = candidate;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [''];
}

interface OpenTag {
  name: string;
  openRaw: string;
}

/**
 * Split Telegram HTML into chunks of at most `limit` UTF-16 code units,
 * keeping HTML tags balanced across chunks and never cutting inside a tag or entity.
 */
export function splitHtmlSafe(html: string, limit: number): string[] {
  const maxLen = Math.max(64, limit);
  if (html.length <= maxLen) return [html];

  const tokens = html.match(/<[^>]+>|&[a-zA-Z0-9#]+;|[^<&]+|./gs) ?? [];
  const chunks: string[] = [];
  let openStack: OpenTag[] = [];
  let buf = '';

  const closingOverhead = (stack: OpenTag[]): number =>
    stack.reduce((acc, t) => acc + t.name.length + 3, 0);

  const closeAll = (stack: OpenTag[]): string =>
    stack
      .slice()
      .reverse()
      .map((t) => `</${t.name}>`)
      .join('');

  const reopenAll = (stack: OpenTag[]): string =>
    stack.map((t) => t.openRaw).join('');

  const flush = (): void => {
    chunks.push(buf + closeAll(openStack));
    buf = reopenAll(openStack);
  };

  for (const tok of tokens) {
    if (tok.startsWith('<') && tok.endsWith('>')) {
      const closeMatch = tok.match(/^<\/([a-zA-Z0-9-]+)\s*>$/);
      const openMatch = !closeMatch ? tok.match(/^<([a-zA-Z0-9-]+)(?:\s[^>]*)?>$/) : null;
      const isSelfClosing = tok.endsWith('/>');

      if (closeMatch) {
        const tagName = closeMatch[1].toLowerCase();
        buf += tok;
        for (let idx = openStack.length - 1; idx >= 0; idx--) {
          if (openStack[idx].name === tagName) {
            openStack.splice(idx, 1);
            break;
          }
        }
      } else if (openMatch && !isSelfClosing) {
        const tagName = openMatch[1].toLowerCase();
        const nextOverhead = closingOverhead(openStack) + tagName.length + 3;
        if (buf.length + tok.length + nextOverhead > maxLen && buf.length > reopenAll(openStack).length) {
          flush();
        }
        buf += tok;
        openStack.push({ name: tagName, openRaw: tok });
      } else {
        if (buf.length + tok.length + closingOverhead(openStack) > maxLen && buf.length > 0) {
          flush();
        }
        buf += tok;
      }
      continue;
    }

    // HTML entity or plain text segment
    if (tok.startsWith('&') && tok.endsWith(';')) {
      if (buf.length + tok.length + closingOverhead(openStack) > maxLen && buf.length > 0) {
        flush();
      }
      buf += tok;
      continue;
    }

    let rest = tok;
    while (rest.length > 0) {
      const avail = maxLen - buf.length - closingOverhead(openStack);
      if (avail <= 0) {
        flush();
        continue;
      }
      if (rest.length <= avail) {
        buf += rest;
        rest = '';
        break;
      }
      let cut = rest.lastIndexOf('\n', avail);
      if (cut < Math.floor(avail * 0.4)) cut = rest.lastIndexOf(' ', avail);
      if (cut <= 0) cut = avail;
      buf += rest.slice(0, cut);
      rest = rest.slice(cut).replace(/^[ \n]/, '');
      flush();
    }
  }

  if (buf.length > reopenAll(openStack).length || chunks.length === 0) {
    chunks.push(buf + closeAll(openStack));
  }
  return chunks;
}

export interface PaginatedMessageOptions {
  body: string;
  question?: string;
  isPremium?: boolean;
  /** True when `body` is already rendered Telegram HTML; false when plain text needing HTML-escape. */
  isHtml?: boolean;
  /** Prefix with `🤖 ` (used by `.ai search` plain-text responses). */
  robotPrefix?: boolean;
  /** Wrap chunks in `<blockquote>` (>700 chars) or `<blockquote expandable>` (>1500 chars) when safe. */
  useBlockquote?: boolean;
}

/**
 * Build up to `MAX_AI_MESSAGES` (3) Telegram HTML messages with blockquote /
 * expandable blockquote formatting, pagination labels, and optional question footer.
 */
export function buildPaginatedMessages(options: PaginatedMessageOptions): string[] {
  const {
    body,
    question = '',
    isPremium = false,
    isHtml = false,
    robotPrefix = false,
    useBlockquote = true,
  } = options;

  const bodyLimit = isPremium ? PREMIUM_MESSAGE_LIMIT : FREE_MESSAGE_LIMIT;
  // Reserve room for blockquote tags + pagination + question footer.
  const chunkLimit = Math.max(500, bodyLimit - (question ? 380 : 120));
  const chunks = isHtml ? splitHtmlSafe(body, chunkLimit) : splitAiChunks(body, chunkLimit);
  const total = chunks.length;
  const sendCount = Math.min(total, MAX_AI_MESSAGES);

  let q = question.trim();
  if (q.length > 300) {
    q = q.slice(0, 300) + '…';
  }

  // Plain-text length used for blockquote thresholds (>700 / >1500).
  const plainLength = isHtml ? body.replace(/<[^>]+>/g, '').length : body.length;
  const alreadyHasBlockquote = isHtml && /<blockquote\b/i.test(body);

  const messages: string[] = [];
  for (let i = 0; i < sendCount; i++) {
    const index = i + 1;
    let pagination = total > 1 ? ` (${index}/${total})` : '';
    if (index === sendCount && total > sendCount) {
      pagination = ` (${index}/${total} - stopped here, but got more responses)`;
    }

    const inner = (robotPrefix ? '🤖 ' : '') + (isHtml ? chunks[i] : escapeHtml(chunks[i]));
    let formatted: string;
    if (useBlockquote && !alreadyHasBlockquote && plainLength > 1500) {
      formatted = `<blockquote expandable>${inner}</blockquote>`;
    } else if (useBlockquote && !alreadyHasBlockquote && plainLength > 700) {
      formatted = `<blockquote>${inner}</blockquote>`;
    } else {
      formatted = inner;
    }

    let footer = '';
    if (q) {
      footer = `\n\n<b>Asked question${escapeHtml(pagination)}:</b> <i>${escapeHtml(q)}</i>`;
    } else if (pagination.trim()) {
      footer = `\n\n<i>${escapeHtml(pagination.trim())}</i>`;
    }

    messages.push(formatted + footer);
  }

  return messages;
}

// ---------------------------------------------------------------------------
// Replied-message context & media hints
// ---------------------------------------------------------------------------

/** Extract replied message text/caption (up to 2000 chars) or a media hint. */
export function formatReplyContext(reply: Message | null | undefined): string {
  if (!reply) return '';
  const text = messageText(reply);
  if (text) {
    return text.slice(0, MAX_REPLY_CONTEXT);
  }

  const media = (reply as unknown as { media?: Record<string, unknown> | null }).media;
  if (!media || typeof media !== 'object') return '';

  const mediaType = typeof media.type === 'string' ? media.type : '';
  switch (mediaType) {
    case 'sticker': {
      const emoji = typeof media.emoji === 'string' ? media.emoji.trim() : '';
      return emoji ? `[sticker: ${emoji}]` : '[sticker]';
    }
    case 'photo':
      return '[photo]';
    case 'video':
      return '[video]';
    case 'document': {
      const fileName = typeof media.fileName === 'string' ? media.fileName.trim() : '';
      return fileName ? `[document: ${fileName}]` : '[document]';
    }
    case 'voice':
      return '[voice]';
    case 'audio': {
      const fileName = typeof media.fileName === 'string' ? media.fileName.trim() : '';
      return fileName ? `[audio: ${fileName}]` : '[audio]';
    }
    default:
      return '';
  }
}
