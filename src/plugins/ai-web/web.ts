/**
 * NekoUB Web Search & Page Reader plugin (`web`).
 * Ported faithfully from `plugins/web.py`.
 * ZERO react / react-native imports.
 */
import type { Message } from '@mtcute/core';
import type {
  LogLevel,
  MessageEventContext,
  NekoClient,
  Plugin,
  PluginContext,
} from '../../engine/types';
import {
  errorMessage,
  escapeHtml,
  messageText,
  ownerPrefix,
  sleep,
  splitText,
} from '../core/helpers';
import { fetchPageText, webSearch, type WebSearchResult } from './websearch';

export const PAGE_SIZE = 10;
export const MAX_OFFSET = 9;
export const SNIPPET_LEN = 240;
export const FREE_MESSAGE_LIMIT = 3700;
export const PREMIUM_MESSAGE_LIMIT = 7700;
export const MAX_PAGE_MESSAGES = 3;
export const PAGE_DELAY_MS = 1500;
const MAX_TRACKED_RESULT_MESSAGES = 200;

interface ChatSearchState {
  query: string;
  page: number;
  results: Map<number, WebSearchResult>;
}

// chatId -> { query, page, results: Map<1-based global index, WebSearchResult> }
const chatState = new Map<number, ChatSearchState>();
// resultsMessageId -> Map<1-based global index, WebSearchResult>
const msgResults = new Map<number, Map<number, WebSearchResult>>();

function trackResultMessage(messageId: number, pageResults: Map<number, WebSearchResult>): void {
  msgResults.delete(messageId);
  msgResults.set(messageId, pageResults);
  while (msgResults.size > MAX_TRACKED_RESULT_MESSAGES) {
    const oldestKey = msgResults.keys().next().value;
    if (oldestKey === undefined) break;
    msgResults.delete(oldestKey);
  }
}

/** Clear cached per-chat search state and tracked result messages (used on disable/tests). */
export function resetWebState(): void {
  chatState.clear();
  msgResults.clear();
}

export function renderSearchResults(
  query: string,
  page: number,
  results: readonly WebSearchResult[],
  prefix: string,
): string {
  const p = escapeHtml(prefix);
  const lines: string[] = [
    `🌐 <b>${escapeHtml(query)}</b>`,
    `<i>page ${page + 1}</i>`,
    '',
    '<blockquote>',
  ];
  for (let localIndex = 0; localIndex < results.length; localIndex++) {
    const result = results[localIndex];
    const index = page * PAGE_SIZE + localIndex + 1;
    let snippet = result.snippet;
    if (snippet.length > SNIPPET_LEN) {
      snippet = snippet.slice(0, SNIPPET_LEN).trimEnd() + '…';
    }
    lines.push(`<b>${index}. ${escapeHtml(result.title)}</b>`);
    if (result.url) {
      lines.push(escapeHtml(result.url));
    }
    if (snippet) {
      lines.push(escapeHtml(snippet));
    }
    lines.push('');
  }
  lines.push('</blockquote>');
  lines.push(
    `Open: <code>${p}open &lt;n&gt;</code> · ` +
      `Next: <code>${p}web next</code> · ` +
      `Prev: <code>${p}web prev</code>`,
  );
  lines.push('Or just reply to this message with a number.');
  return lines.join('\n');
}

function errorName(err: unknown): string {
  if (err instanceof Error && err.name) return err.name;
  return 'Error';
}

interface PageSender {
  client: NekoClient;
  editHtml(text: string, disableWebPreview?: boolean): Promise<Message>;
  replyHtml(text: string, disableWebPreview?: boolean): Promise<unknown>;
  log(level: LogLevel, message: string, meta?: Record<string, unknown>): void;
}

function senderFromCommand(ctx: PluginContext): PageSender {
  return {
    client: ctx.client,
    editHtml: (text, disableWebPreview) =>
      ctx.edit(text, { parseMode: 'html', disableWebPreview }),
    replyHtml: (text, disableWebPreview) =>
      ctx.send(text, {
        replyTo: ctx.message,
        parseMode: 'html',
        disableWebPreview,
        split: false,
      }),
    log: (level, message, meta) => ctx.log(level, message, meta),
  };
}

function senderFromMessageEvent(evCtx: MessageEventContext): PageSender {
  return {
    client: evCtx.client,
    editHtml: (text, disableWebPreview) =>
      evCtx.client.editMessage({
        chatId: evCtx.chatId,
        message: evCtx.message,
        text,
        parseMode: 'html',
        disableWebPreview,
      }),
    replyHtml: (text, disableWebPreview) =>
      evCtx.send(text, {
        replyTo: evCtx.message,
        parseMode: 'html',
        disableWebPreview,
        split: false,
      }),
    log: (level, message, meta) => evCtx.log(level, message, meta),
  };
}

async function sendPageContent(
  sender: PageSender,
  title: string,
  url: string,
  text: string,
): Promise<void> {
  let isPremium = false;
  try {
    const me = await sender.client.getMe();
    isPremium = Boolean(me?.isPremium);
  } catch (err) {
    sender.log(
      'WARNING',
      `[WEB] Could not determine Premium status; using free limit: ${errorMessage(err)}`,
    );
    isPremium = false;
  }

  const bodyLimit = isPremium ? PREMIUM_MESSAGE_LIMIT : FREE_MESSAGE_LIMIT;
  const chunks = splitText(text, bodyLimit);
  const total = chunks.length;
  const sendCount = Math.min(total, MAX_PAGE_MESSAGES);

  for (let idx = 0; idx < sendCount; idx++) {
    const part = idx + 1;
    let pagination = total > 1 ? ` (${part}/${total})` : '';
    if (part === sendCount && total > sendCount) {
      pagination = ` (${part}/${total} - stopped here, but got more responses)`;
    }
    const rendered =
      `📄 <b>${escapeHtml(title)}</b>${pagination}\n` +
      `${escapeHtml(url)}\n\n` +
      `<blockquote expandable>${escapeHtml(chunks[idx])}</blockquote>`;

    if (part === 1) {
      await sender.editHtml(rendered, true);
    } else {
      await sleep(PAGE_DELAY_MS);
      await sender.replyHtml(rendered, true);
    }
  }
}

async function doSearch(ctx: PluginContext, query: string, rawOffset: number): Promise<void> {
  const offset = Math.max(0, Math.min(rawOffset, MAX_OFFSET));
  if (!ctx.config.browserApiKey.trim()) {
    await ctx.edit(
      '❌ Web search requires a Browser API key. Configure <code>browserApiKey</code> in Settings.',
      { parseMode: 'html' },
    );
    return;
  }

  await ctx.edit(`🌐 Searching for <b>${escapeHtml(query)}</b>…`, {
    parseMode: 'html',
  });

  let results: WebSearchResult[];
  try {
    results = await webSearch(ctx.config, query, PAGE_SIZE, offset);
  } catch (err) {
    ctx.log('ERROR', `[WEB] search failed: ${errorMessage(err)}`);
    await ctx.edit(
      `❌ Search failed: <code>${escapeHtml(errorName(err))}</code>\n` +
        `${escapeHtml(errorMessage(err))}`,
      { parseMode: 'html' },
    );
    return;
  }

  if (results.length === 0) {
    await ctx.edit(`😿 No results for <b>${escapeHtml(query)}</b>.`, {
      parseMode: 'html',
    });
    return;
  }

  const pageResults = new Map<number, WebSearchResult>();
  for (let idx = 0; idx < results.length; idx++) {
    pageResults.set(offset * PAGE_SIZE + idx + 1, results[idx]);
  }

  let state = chatState.get(ctx.chatId);
  if (!state) {
    state = { query, page: offset, results: new Map() };
    chatState.set(ctx.chatId, state);
  }
  if (state.query !== query) {
    state.results = new Map();
  }
  state.query = query;
  state.page = offset;
  for (const [num, res] of pageResults) {
    state.results.set(num, res);
  }

  const edited = await ctx.edit(
    renderSearchResults(query, offset, results, ownerPrefix(ctx.config)),
    { parseMode: 'html', disableWebPreview: true },
  );

  trackResultMessage(ctx.message.id, pageResults);
  if (edited && edited.id !== ctx.message.id) {
    trackResultMessage(edited.id, pageResults);
  }
}

async function openResult(
  sender: PageSender,
  chatId: number,
  prefix: string,
  index: number,
  explicitResult?: WebSearchResult,
): Promise<void> {
  const state = chatState.get(chatId);
  const result = explicitResult ?? state?.results.get(index);

  if (!result) {
    let hint: string;
    if (state && state.results.size > 0) {
      const valid = Array.from(state.results.keys()).sort((a, b) => a - b);
      if (index < valid[0]) {
        hint = `The earliest saved result is ${valid[0]}.`;
      } else if (index > valid[valid.length - 1]) {
        hint = `The latest saved result is ${valid[valid.length - 1]}.`;
      } else {
        hint = 'That result number is not available.';
      }
    } else {
      hint = `Start with <code>${escapeHtml(prefix)}web &lt;query&gt;</code>.`;
    }
    await sender.editHtml(`😿 No saved result ${index}. ${hint}`);
    return;
  }

  await sender.editHtml(`📄 Opening <b>${escapeHtml(result.title)}</b>…`);

  let text: string;
  try {
    text = await fetchPageText(result.url);
  } catch (err) {
    sender.log('ERROR', `[WEB] open failed: ${errorMessage(err)}`);
    const snippet = result.snippet || 'No search snippet was provided.';
    await sender.editHtml(
      `⚠️ Could not fetch the full page (${escapeHtml(errorName(err))}). ` +
        `Showing the search result instead.\n\n` +
        `<b>${escapeHtml(result.title)}</b>\n${escapeHtml(result.url)}\n\n` +
        `<blockquote expandable>${escapeHtml(snippet)}</blockquote>`,
      true,
    );
    return;
  }

  if (!text) {
    await sender.editHtml(`😿 No readable text at ${escapeHtml(result.url)}.`, true);
    return;
  }

  await sendPageContent(sender, result.title, result.url, text);
}

export const webPlugin: Plugin = {
  id: 'web',
  displayName: 'Web Search',
  category: 'AI & Tools',
  description: 'Search the web and read pages.',
  defaultEnabled: false,
  disabledReason(config) {
    if (!config.browserApiKey || !config.browserApiKey.trim()) {
      return 'Search API Key is required in Plugin Configuration';
    }
    return null;
  },

  onDisable(): void {
    resetWebState();
  },

  commands: [
    {
      trigger: 'web',
      aliases: ['search'],
      ownerOnly: true,
      usage: '<query> | next | prev',
      description:
        'Search for a query, or use next/more and prev/back to page through the last search. ' +
        'Open a numbered result with .open <n>, or read a URL directly with .read <url>.',
      examples: [
        { command: '{cmd} Python 3.14', description: 'Search the web for Python 3.14.' },
        { command: '{cmd} next', description: 'Show the next page of the previous search.' },
        { command: '{prefix}open 2', description: 'Read result number 2 from the last search.' },
        {
          command: '{prefix}read example.com',
          description: 'Fetch and display readable text from a URL.',
        },
      ],
      async handler(ctx: PluginContext): Promise<void> {
        const prefix = ownerPrefix(ctx.config);
        const p = escapeHtml(prefix);
        const arg = ctx.argsText.trim();
        if (!arg) {
          await ctx.edit(
            `🌐 <b>Web search</b>\n\n` +
              `<code>${p}web &lt;query&gt;</code> - search\n` +
              `<code>${p}web next</code> / <code>${p}web prev</code> - paginate\n` +
              `<code>${p}open &lt;n&gt;</code> - read a result\n` +
              `<code>${p}read &lt;url&gt;</code> - read any URL`,
            { parseMode: 'html' },
          );
          return;
        }
        const lowered = arg.toLowerCase();
        const state = chatState.get(ctx.chatId);
        if ((lowered === 'next' || lowered === 'more') && state) {
          await doSearch(ctx, state.query, state.page + 1);
          return;
        }
        if ((lowered === 'prev' || lowered === 'back') && state) {
          await doSearch(ctx, state.query, state.page - 1);
          return;
        }
        await doSearch(ctx, arg, 0);
      },
    },
    {
      trigger: 'next',
      ownerOnly: true,
      description: 'Continue paging through the most recent web search in this chat.',
      examples: [{ command: '{cmd}', description: 'Show the next results page.' }],
      async handler(ctx: PluginContext): Promise<void> {
        const state = chatState.get(ctx.chatId);
        if (!state) {
          const p = escapeHtml(ownerPrefix(ctx.config));
          await ctx.edit(
            `😿 No search to page through. Try <code>${p}web &lt;query&gt;</code>.`,
            { parseMode: 'html' },
          );
          return;
        }
        await doSearch(ctx, state.query, state.page + 1);
      },
    },
    {
      trigger: 'prev',
      ownerOnly: true,
      description: 'Return to the previous page of the most recent web search in this chat.',
      examples: [{ command: '{cmd}', description: 'Return to the previous results page.' }],
      async handler(ctx: PluginContext): Promise<void> {
        const state = chatState.get(ctx.chatId);
        if (!state) {
          const p = escapeHtml(ownerPrefix(ctx.config));
          await ctx.edit(
            `😿 No search to page through. Try <code>${p}web &lt;query&gt;</code>.`,
            { parseMode: 'html' },
          );
          return;
        }
        await doSearch(ctx, state.query, state.page - 1);
      },
    },
    {
      trigger: 'open',
      ownerOnly: true,
      usage: '<result number>',
      description:
        'Fetch and display the page for a result number shown in the most recent .web search results.',
      examples: [{ command: '{cmd} 1', description: 'Open the first result from the latest search.' }],
      async handler(ctx: PluginContext): Promise<void> {
        const prefix = ownerPrefix(ctx.config);
        const p = escapeHtml(prefix);
        const arg = ctx.argsText.trim();
        if (!/^\d+$/.test(arg)) {
          await ctx.edit(
            `Usage: <code>${p}open &lt;n&gt;</code> (n from the last ${p}web)`,
            { parseMode: 'html' },
          );
          return;
        }
        await openResult(senderFromCommand(ctx), ctx.chatId, prefix, Number.parseInt(arg, 10));
      },
    },
    {
      trigger: 'read',
      aliases: ['browse', 'url'],
      ownerOnly: true,
      usage: '<url>',
      description:
        'Read a web page directly by URL. URLs without http:// or https:// are treated as HTTPS.',
      examples: [
        { command: '{cmd} https://example.com', description: 'Fetch readable text from the page.' },
      ],
      async handler(ctx: PluginContext): Promise<void> {
        const p = escapeHtml(ownerPrefix(ctx.config));
        let url = ctx.argsText.trim();
        if (!url) {
          await ctx.edit(`Usage: <code>${p}read</code> https://example.com`, {
            parseMode: 'html',
          });
          return;
        }
        if (!/^https?:\/\//i.test(url)) {
          url = `https://${url}`;
        }
        await ctx.edit(`📄 Reading ${escapeHtml(url)}…`, {
          parseMode: 'html',
          disableWebPreview: true,
        });
        let text: string;
        try {
          text = await fetchPageText(url);
        } catch (err) {
          ctx.log('ERROR', `[WEB] read failed: ${errorMessage(err)}`);
          await ctx.edit(
            `❌ Failed to read ${escapeHtml(url)}\n<code>${escapeHtml(errorName(err))}</code>`,
            { parseMode: 'html', disableWebPreview: true },
          );
          return;
        }
        if (!text) {
          await ctx.edit(`😿 No readable text at ${escapeHtml(url)}.`, {
            parseMode: 'html',
            disableWebPreview: true,
          });
          return;
        }
        await sendPageContent(senderFromCommand(ctx), 'Web page', url, text);
      },
    },
  ],

  messageListeners: [
    {
      id: 'web-number-reply',
      outgoing: true,
      ignoreService: true,
      filter(msg: Message): boolean {
        const replyId = msg.replyToMessage?.id;
        if (replyId == null || !msgResults.has(replyId)) return false;
        return /^\s*\d+\s*$/.test(messageText(msg));
      },
      async handler(evCtx: MessageEventContext): Promise<void> {
        if (!evCtx.isOwner) return;
        const replyId = evCtx.message.replyToMessage?.id ?? (await evCtx.getReply())?.id;
        if (replyId == null) return;
        const results = msgResults.get(replyId);
        if (!results || results.size === 0) return;

        const raw = messageText(evCtx.message).trim();
        if (!/^\d+$/.test(raw)) return;
        const index = Number.parseInt(raw, 10);
        const result = results.get(index);
        const sender = senderFromMessageEvent(evCtx);

        if (!result) {
          const valid = Array.from(results.keys()).sort((a, b) => a - b);
          await sender.editHtml(
            `❌ This page has results ${valid[0]}–${valid[valid.length - 1]}.`,
          );
          return;
        }
        await openResult(
          sender,
          evCtx.chatId,
          ownerPrefix(evCtx.config),
          index,
          result,
        );
      },
    },
  ],
};
