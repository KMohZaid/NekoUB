import { describe, expect, it } from 'vitest';
import {
  escapeHtml,
  formatTgTime,
  markdownToTelegramHtml,
  splitHtmlMessage,
  stripMarkdown,
  visibleHtmlLength,
} from '../../src/utils/html';
import { splitTextIntoChunks } from '../../src/utils/text';

describe('HTML & UTF-16 message splitting', () => {
  it('closes and re-opens nested HTML tags cleanly across chunk boundaries', () => {
    const body = '<b><i>' + 'a'.repeat(30) + '</i></b>';
    const chunks = splitHtmlMessage(body, 12);

    expect(chunks.length).toBe(3);
    expect(chunks[0]).toBe('<b><i>' + 'a'.repeat(12) + '</i></b>');
    expect(chunks[1]).toBe('<b><i>' + 'a'.repeat(12) + '</i></b>');
    expect(chunks[2]).toBe('<b><i>' + 'a'.repeat(6) + '</i></b>');

    for (const chunk of chunks) {
      expect(visibleHtmlLength(chunk)).toBeLessThanOrEqual(12);
    }
  });

  it('counts surrogate-pair emojis as 2 UTF-16 code units without splitting them', () => {
    // Each 🐱 is 2 UTF-16 code units
    const markup = `<b>${'🐱'.repeat(6)}</b>`;
    const chunks = splitHtmlMessage(markup, 5); // max 2 emojis (4 units) per chunk

    expect(chunks).toEqual([
      '<b>🐱🐱</b>',
      '<b>🐱🐱</b>',
      '<b>🐱🐱</b>',
    ]);
  });

  it('handles HTML entities as decoded visible length and keeps them intact', () => {
    const markup = '<code>&lt;&gt;&amp;&lt;&gt;</code>'; // 5 visible chars
    const chunks = splitHtmlMessage(markup, 3);
    expect(chunks).toEqual([
      '<code>&lt;&gt;&amp;</code>',
      '<code>&lt;&gt;</code>',
    ]);
  });

  it('converts Markdown to Telegram HTML safely and strips Markdown cleanly', () => {
    const md = '# Title\n**bold** and `code <x>` and [link](https://example.com)';
    const html = markdownToTelegramHtml(md);
    expect(html).toContain('<b>Title</b>');
    expect(html).toContain('<b>bold</b>');
    expect(html).toContain('<code>code &lt;x&gt;</code>');
    expect(html).toContain('<a href="https://example.com">link</a>');

    expect(stripMarkdown('**Hello** `world` [site](https://a.b)')).toBe(
      'Hello world site (https://a.b)',
    );
    expect(escapeHtml('<script>&"')).toBe('&lt;script&gt;&amp;&quot;');
    expect(formatTgTime(1700000000, '00:00 UTC')).toBe(
      '<tg-time unix="1700000000" format="dt">00:00 UTC</tg-time>',
    );
  });

  it('splits long plain text without breaking surrogate pairs', () => {
    const text = '🐱'.repeat(10); // 20 UTF-16 units
    const chunks = splitTextIntoChunks(text, 5);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(5);
      expect(chunk.length % 2).toBe(0);
    }
    expect(chunks.join('')).toBe(text);
  });
});
