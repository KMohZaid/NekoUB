/**
 * Automated messages plugin (`.am`).
 *
 * Per-chat keyword, reply, mention/tag, and scheduled automated messages.
 * Zero React / React Native imports (portable engine code).
 */
import type { Message, Peer } from '@mtcute/core';
import { isChatRestricted } from '../../engine/chat-restrictions';
import type {
  AutomationKind,
  AutomationRule,
  MessageEventContext,
  NekoClient,
  NewAutomationRule,
  Plugin,
  PluginContext,
  PluginHostContext,
} from '../../engine/types';
import {
  actorPrefix,
  errorMessage,
  escapeHtml,
  messageText,
  userLink,
} from '../core/helpers';

export const TICK_SECONDS = 10;
export const INITIAL_DELAY_MS = 3000;
export const MISSED_WINDOW = 3600;
export const MAX_OUTPUT = 4000;

export interface Token {
  value: string;
  quoted: boolean;
}

export type ManagementAction =
  | { action: 'list' }
  | { action: 'help' }
  | { action: 'clear' }
  | { action: 'del'; id: number }
  | { action: 'on'; id: number }
  | { action: 'off'; id: number };

export type ParseAutomationResult =
  | { rule: Omit<NewAutomationRule, 'chatId'>; error: null }
  | { rule: null; error: string };

const TRIGGERS: Readonly<Record<string, AutomationKind>> = {
  on: 'keyword',
  reply: 'reply',
  tag: 'tag',
  mention: 'tag',
  every: 'every',
  at: 'at',
  in: 'in',
};

const TIME_TRIGGER_KINDS = new Set<AutomationKind>(['every', 'at', 'in']);

const FLAGS: Readonly<Record<string, readonly ['tag' | 'reply' | 'exact', boolean]>> = {
  '-tag': ['tag', true],
  '-notag': ['tag', false],
  '-reply': ['reply', true],
  '-exact': ['exact', true],
};

const UNIT_WORDS: Readonly<Record<string, number>> = {
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  d: 86400,
  day: 86400,
  days: 86400,
};

// ============================================================
// Pure tokenizer & parsers (exported for tests)
// ============================================================

/**
 * Quote-aware tokenizer.
 * Quoting allows trigger keywords or flags to appear literally inside match/output,
 * e.g. `.am "look at me" on hello`.
 */
export function tokenizer(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;

  while (i < n) {
    while (i < n && /\s/.test(text[i])) i += 1;
    if (i >= n) break;

    if (text[i] === "'" || text[i] === '"') {
      const quote = text[i];
      i += 1;
      const start = i;
      while (i < n && text[i] !== quote) i += 1;
      tokens.push({ value: text.slice(start, i), quoted: true });
      if (i < n) i += 1; // skip closing quote
    } else {
      const start = i;
      while (i < n && !/\s/.test(text[i])) i += 1;
      tokens.push({ value: text.slice(start, i), quoted: false });
    }
  }

  return tokens;
}

/** Parse a single compact duration token such as `1h`, `30m`, `1h30m`, `1.5h`. */
export function parseDurationToken(token: string): number | null {
  const trimmed = token.trim();
  if (!trimmed) return null;

  const single = /^(\d+(?:\.\d+)?)\s*([smhd])$/i.exec(trimmed);
  if (single) {
    const value = Number(single[1]) * UNIT_WORDS[single[2].toLowerCase()];
    return Number.isFinite(value) ? value : null;
  }

  let total = 0;
  let pos = 0;
  const re = /(\d+(?:\.\d+)?)\s*([smhd])/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(trimmed)) !== null) {
    if (match.index !== pos) return null;
    total += Number(match[1]) * UNIT_WORDS[match[2].toLowerCase()];
    pos = re.lastIndex;
  }

  if (pos > 0 && pos === trimmed.length && Number.isFinite(total)) {
    return total;
  }
  return null;
}

/** Consume leading duration tokens (`1h`, `30 minutes`, `1h 30m`, `1 hour 30 min`). */
export function consumeDuration(
  tokens: readonly string[],
): { seconds: number | null; rest: string[] } {
  let total = 0;
  let i = 0;

  while (i < tokens.length) {
    const token = tokens[i];
    const parsed = parseDurationToken(token);
    if (parsed !== null) {
      total += parsed;
      i += 1;
      continue;
    }
    if (/^\d+(?:\.\d+)?$/.test(token) && i + 1 < tokens.length) {
      const unit = tokens[i + 1].toLowerCase();
      if (unit in UNIT_WORDS) {
        total += Number(token) * UNIT_WORDS[unit];
        i += 2;
        continue;
      }
    }
    break;
  }

  if (total <= 0) {
    return { seconds: null, rest: [...tokens] };
  }
  return { seconds: total, rest: tokens.slice(i) };
}

/** Parse a complete duration string (e.g. `"1h 30m"`, `"30 minutes"`, `"1h30m"`) into seconds. */
export function parseDuration(input: string): number | null {
  const tokens = input.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const { seconds, rest } = consumeDuration(tokens);
  if (seconds === null || rest.length > 0) return null;
  return seconds;
}

/**
 * Parse a clock specification from a string or leading token array
 * (`09:00`, `9:00`, `9:00 am`, `9pm`, `12am`, `23:59`) into `[hour, minute]`.
 */
export function parseClock(
  input: string | readonly string[],
): { clock: [number, number] | null; rest: string[] } {
  const tokens =
    typeof input === 'string'
      ? input.trim().split(/\s+/).filter(Boolean)
      : [...input];

  if (!tokens.length) {
    return { clock: null, rest: tokens };
  }

  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(tokens[0]);
  if (!match) {
    return { clock: null, rest: tokens };
  }

  let hour = Number(match[1]);
  const minute = match[2] !== undefined ? Number(match[2]) : 0;
  let ampm = match[3] ? match[3].toLowerCase() : null;
  let rest = tokens.slice(1);

  if (ampm === null && rest.length > 0 && /^(am|pm)$/i.test(rest[0])) {
    ampm = rest[0].toLowerCase();
    rest = rest.slice(1);
  }

  if (ampm !== null) {
    if (hour < 1 || hour > 12) {
      return { clock: null, rest: tokens };
    }
    if (ampm === 'am') {
      hour = hour === 12 ? 0 : hour;
    } else {
      hour = hour === 12 ? 12 : hour + 12;
    }
  }

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return { clock: null, rest: tokens };
  }

  return { clock: [hour, minute], rest };
}

/**
 * Compute the next local-time occurrence of `hour:minute` strictly after `nowUnixSeconds`.
 * Returns Unix timestamp in seconds.
 */
export function nextDailyRun(
  hour: number,
  minute: number,
  nowUnixSeconds: number = Date.now() / 1000,
): number {
  const target = new Date(nowUnixSeconds * 1000);
  target.setHours(hour, minute, 0, 0);
  if (target.getTime() / 1000 <= nowUnixSeconds) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime() / 1000;
}

export function humanDuration(seconds: number): string {
  let s = Math.max(0, Math.floor(seconds));
  const days = Math.floor(s / 86400);
  s -= days * 86400;
  const hours = Math.floor(s / 3600);
  s -= hours * 3600;
  const minutes = Math.floor(s / 60);
  const secs = s - minutes * 60;

  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (secs && !days && !hours) parts.push(`${secs}s`);
  return parts.join(' ') || '0s';
}

export function humanDelta(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

/** Escape regex metacharacters for literal matching. */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Match `needle` against `text` (case-insensitive substring or whole-word). */
export function matchText(text: string, needle: string, exact: boolean): boolean {
  if (!needle) return true;
  if (exact) {
    const pattern = new RegExp(`(?<!\\w)${escapeRegex(needle)}(?!\\w)`, 'i');
    return pattern.test(text);
  }
  return text.toLowerCase().includes(needle.toLowerCase());
}

/** Evaluate whether an incoming message matches an active message automation rule. */
export function matchesRule(
  rule: Pick<AutomationRule, 'enabled' | 'kind' | 'matchText' | 'flagExact'>,
  input: { text: string; repliedToMe: boolean; mentioned: boolean },
): boolean {
  if (!rule.enabled) return false;
  if (rule.kind === 'keyword') {
    return matchText(input.text, rule.matchText, rule.flagExact);
  }
  if (rule.kind === 'reply') {
    return input.repliedToMe && matchText(input.text, rule.matchText, rule.flagExact);
  }
  if (rule.kind === 'tag') {
    return (
      (input.repliedToMe || input.mentioned) &&
      matchText(input.text, rule.matchText, rule.flagExact)
    );
  }
  return false;
}

/** Parse a management subcommand (or return null if this is a rule creation). */
export function parseManagement(raw: string): ManagementAction | null {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;

  const first = tokens[0].toLowerCase();
  if ((first === 'list' || first === 'ls') && tokens.length === 1) {
    return { action: 'list' };
  }
  if ((first === 'help' || first === '?') && tokens.length === 1) {
    return { action: 'help' };
  }
  if ((first === 'clear' || first === 'clearall') && tokens.length === 1) {
    return { action: 'clear' };
  }
  if (
    (first === 'del' || first === 'rm' || first === 'delete' || first === 'remove') &&
    tokens.length === 2 &&
    /^\d+$/.test(tokens[1])
  ) {
    return { action: 'del', id: Number(tokens[1]) };
  }
  if ((first === 'on' || first === 'enable') && tokens.length === 2 && /^\d+$/.test(tokens[1])) {
    return { action: 'on', id: Number(tokens[1]) };
  }
  if ((first === 'off' || first === 'disable') && tokens.length === 2 && /^\d+$/.test(tokens[1])) {
    return { action: 'off', id: Number(tokens[1]) };
  }
  return null;
}

/** Parse `.am` rule arguments into a `NewAutomationRule` (minus `chatId`) or HTML error string. */
export function parseAutomation(
  raw: string,
  opts?: { prefix?: string; nowUnixSeconds?: number },
): ParseAutomationResult {
  const prefix = escapeHtml(opts?.prefix ?? '.');
  const now = opts?.nowUnixSeconds ?? Date.now() / 1000;
  const tokens = tokenizer(raw);
  if (!tokens.length) {
    return { rule: null, error: 'No automation provided.' };
  }

  let flagTag = false;
  let flagReply = false;
  let flagExact = false;
  const core: Token[] = [];

  for (const tok of tokens) {
    const flagEntry = !tok.quoted ? FLAGS[tok.value.toLowerCase()] : undefined;
    if (flagEntry) {
      const [key, val] = flagEntry;
      if (key === 'tag') flagTag = val;
      else if (key === 'reply') flagReply = val;
      else if (key === 'exact') flagExact = val;
      continue;
    }
    core.push(tok);
  }

  if (!core.length) {
    return { rule: null, error: 'No automation provided.' };
  }

  let triggerIndex = -1;
  for (let i = 0; i < core.length; i += 1) {
    if (!core[i].quoted && core[i].value.toLowerCase() in TRIGGERS) {
      triggerIndex = i;
      break;
    }
  }

  if (triggerIndex === -1) {
    return {
      rule: null,
      error:
        'Could not find a trigger keyword (<code>on</code>, <code>reply</code>, <code>tag</code>, ' +
        '<code>every</code>, <code>at</code>, <code>in</code>).\n\n' +
        `Type <code>${prefix}am</code> for help.`,
    };
  }

  const triggerToken = core[triggerIndex].value.toLowerCase();
  const kind = TRIGGERS[triggerToken];
  const match = core
    .slice(0, triggerIndex)
    .map((t) => t.value)
    .join(' ')
    .trim();
  const tail = core.slice(triggerIndex + 1).map((t) => t.value);

  let output = '';
  let intervalS: number | null = null;
  let delayS: number | null = null;
  let atHhmm: string | null = null;
  let nextRun: number | null = null;

  if (TIME_TRIGGER_KINDS.has(kind)) {
    if (kind === 'at') {
      const { clock, rest } = parseClock(tail);
      if (clock === null) {
        return {
          rule: null,
          error:
            'Time must be <code>HH:MM</code> (24h) or <code>9:00 am</code>, e.g. ' +
            `<code>${prefix}am at 09:00 Good morning</code>.`,
        };
      }
      const [hour, minute] = clock;
      atHhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      nextRun = nextDailyRun(hour, minute, now);
      output = rest.join(' ').trim();
    } else {
      const { seconds, rest } = consumeDuration(tail);
      if (seconds === null) {
        return {
          rule: null,
          error:
            'Time is missing or invalid. Use a unit like <code>30s</code>, <code>15m</code>, ' +
            '<code>1h</code>, <code>1d</code> (or <code>30 minutes</code>), e.g. ' +
            `<code>${prefix}am every 1h Stand up!</code>.`,
        };
      }
      if (kind === 'every') {
        intervalS = seconds;
      } else {
        delayS = seconds;
      }
      nextRun = now + seconds;
      output = rest.join(' ').trim();
    }
  } else {
    output = tail.join(' ').trim();
  }

  if (!output) {
    return { rule: null, error: 'The automation has no output message.' };
  }

  if (kind === 'keyword' && !match) {
    return {
      rule: null,
      error:
        'A keyword trigger needs a match, e.g. ' +
        `<code>${prefix}am hello on Hi there!</code>.`,
    };
  }

  return {
    rule: {
      kind,
      matchText: match,
      output: output.slice(0, MAX_OUTPUT),
      flagTag,
      flagReply,
      flagExact,
      enabled: true,
      intervalS,
      delayS,
      atHhmm,
      nextRun,
    },
    error: null,
  };
}

// ============================================================
// HTML rendering
// ============================================================

function previewText(text: string, limit = 40): string {
  const flat = text.replace(/\n/g, ' ⏎ ');
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

export function describeRule(rule: Pick<
  AutomationRule,
  'kind' | 'matchText' | 'output' | 'flagTag' | 'flagReply' | 'flagExact' | 'enabled' | 'intervalS' | 'delayS' | 'atHhmm'
>): string {
  let head: string;
  if (rule.kind === 'keyword') {
    head = `on <code>${escapeHtml(rule.matchText)}</code>`;
  } else if (rule.kind === 'reply') {
    head = rule.matchText ? `reply <code>${escapeHtml(rule.matchText)}</code>` : 'reply';
  } else if (rule.kind === 'tag') {
    head = rule.matchText ? `tag <code>${escapeHtml(rule.matchText)}</code>` : 'tag';
  } else if (rule.kind === 'every') {
    head = `every ${humanDuration(rule.intervalS ?? 0)}`;
  } else if (rule.kind === 'at') {
    head = `at ${escapeHtml(rule.atHhmm ?? '')}`;
  } else if (rule.kind === 'in') {
    head = `in ${humanDuration(rule.delayS ?? 0)}`;
  } else {
    head = escapeHtml(String(rule.kind));
  }

  const extra: string[] = [];
  if (rule.flagTag) extra.push('-tag');
  if (rule.flagReply) extra.push('-reply');
  if (rule.flagExact) extra.push('-exact');
  if (extra.length) {
    head += `  ${extra.join(' ')}`;
  }

  let line = `[${head}] → ${escapeHtml(previewText(rule.output))}`;
  if (!rule.enabled) {
    line += '  (off)';
  }
  return line;
}

export function renderList(
  items: readonly AutomationRule[],
  prefix: string,
  nowUnixSeconds: number = Date.now() / 1000,
): string {
  const p = escapeHtml(prefix);
  if (!items.length) {
    return `No automations in this chat yet.\n\nType <code>${p}am</code> for help.`;
  }

  const lines: string[] = [`<b>⏰ Automations</b> (<code>${items.length}</code>)`];
  const sorted = [...items].sort((a, b) => a.id - b.id);
  for (const item of sorted) {
    const marker = item.enabled ? '' : '⏸ ';
    lines.push(`${marker}<code>${item.id}.</code> ${describeRule(item)}`);
    if (item.enabled && TIME_TRIGGER_KINDS.has(item.kind) && item.nextRun != null) {
      lines.push(`    ↳ next in ${humanDelta(item.nextRun - nowUnixSeconds)}`);
    }
  }
  lines.push('');
  lines.push(
    `<code>${p}am del &lt;id&gt;</code> · <code>${p}am on|off &lt;id&gt;</code> · ` +
      `<code>${p}am clear</code>`,
  );
  return lines.join('\n');
}

export function helpText(prefix: string): string {
  const p = escapeHtml(prefix);
  return (
    '<b>⏰ Automated messages</b>\n\n' +
    '<b>Add</b> (match first, output last; flags anywhere):\n' +
    `• <code>${p}am hello on Hi there!</code>\n` +
    '  someone says <b>hello</b> → send <i>Hi there!</i>\n' +
    `• <code>${p}am reply On it!</code> / <code>${p}am boss reply On it!</code>\n` +
    '  someone replies to you (optionally with <b>boss</b>) → send <i>On it!</i>\n' +
    `• <code>${p}am /ft tag /plant hdsfshfg -notag</code>\n` +
    '  someone tags you or replies with <b>/ft</b> → send <i>…</i> without tagging them\n' +
    `• <code>${p}am every 1h Stand up!</code> — repeat every hour\n` +
    `• <code>${p}am at 09:00 Good morning</code> — daily at 09:00\n` +
    `• <code>${p}am in 10m On my way</code> — once, after 10 minutes\n\n` +
    '<b>Time input:</b>\n' +
    '• <code>every</code>/<code>in</code>: <code>30s</code>, <code>15m</code>, <code>1h</code>, <code>2h</code>, <code>1d</code> …\n' +
    '  (also <code>1 hour</code>, <code>30 minutes</code>, <code>1h 30m</code>)\n' +
    '• <code>at</code>: <code>HH:MM</code> (24h) or <code>9:00 am</code> / <code>9pm</code> (local time)\n\n' +
    '<b>Flags:</b>\n' +
    '• <code>-tag</code> / <code>-notag</code> — tag (mention) the sender, or not (default)\n' +
    '• <code>-reply</code> — send the output as a reply to the trigger message\n' +
    '• <code>-exact</code> — match the keyword as a whole word\n\n' +
    '<b>Management:</b>\n' +
    `• <code>${p}am list</code> — list this chat's automations\n` +
    `• <code>${p}am del &lt;id&gt;</code> — delete one\n` +
    `• <code>${p}am on &lt;id&gt;</code> / <code>${p}am off &lt;id&gt;</code> — enable / disable\n` +
    `• <code>${p}am clear</code> — delete all in this chat\n\n` +
    'Automations are <b>per chat</b> and survive restarts.'
  );
}

// ============================================================
// Sending & Reply detection
// ============================================================

function senderMentionLabel(sender: Peer): { display: string; plainPrefix: string } {
  if (sender.type === 'user') {
    const first = sender.firstName?.trim() || '';
    const display = first || sender.username?.trim() || 'there';
    return { display, plainPrefix: first };
  }
  const display = sender.displayName?.trim() || sender.title?.trim() || 'there';
  return { display, plainPrefix: display };
}

export async function sendAutomationOutput(
  client: NekoClient,
  source: Message | null,
  chatId: number,
  rule: Pick<AutomationRule, 'output' | 'flagTag' | 'flagReply'>,
  sender: Peer | null,
  log?: PluginHostContext['log'],
): Promise<void> {
  const shouldTag = Boolean(rule.flagTag && sender && sender.id);
  const shouldReply = Boolean(rule.flagReply && source);

  const htmlBody = shouldTag && sender
    ? `${userLink(sender.id, senderMentionLabel(sender).display)} ${escapeHtml(rule.output)}`
    : escapeHtml(rule.output);

  try {
    if (shouldReply && source) {
      await client.replyText(source, htmlBody, { parseMode: 'html' });
    } else {
      await client.sendText(chatId, htmlBody, { parseMode: 'html' });
    }
  } catch (err) {
    log?.('DEBUG', `[AM] Send failed (${errorMessage(err)}); retrying as plain text`);
    const plainBody =
      shouldTag && sender
        ? `${senderMentionLabel(sender).plainPrefix} ${rule.output}`.trim()
        : rule.output;
    if (shouldReply && source) {
      await client.replyText(source, plainBody, { parseMode: 'disabled' });
    } else {
      await client.sendText(chatId, plainBody, { parseMode: 'disabled' });
    }
  }
}

async function isReplyToOwner(ctx: MessageEventContext): Promise<boolean> {
  if (!ctx.message.replyToMessage) return false;
  try {
    const replied =
      typeof ctx.client.getReplyTo === 'function'
        ? await ctx.client.getReplyTo(ctx.message)
        : await ctx.getReply();
    if (!replied) return false;
    if (replied.isOutgoing) return true;
    const meId = ctx.client.selfId;
    return meId !== null && replied.sender?.id === meId;
  } catch {
    return false;
  }
}

// ============================================================
// Scheduler
// ============================================================

export function rescheduleRule(
  rule: Pick<AutomationRule, 'kind' | 'intervalS' | 'delayS' | 'atHhmm'>,
  nowUnixSeconds: number,
): number {
  if (rule.kind === 'every') {
    return nowUnixSeconds + Math.max(1, Number(rule.intervalS ?? 60));
  }
  if (rule.kind === 'at' && rule.atHhmm) {
    const parts = rule.atHhmm.split(':');
    const hour = Number(parts[0]);
    const minute = Number(parts[1]);
    if (
      parts.length === 2 &&
      Number.isInteger(hour) &&
      Number.isInteger(minute) &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59
    ) {
      return nextDailyRun(hour, minute, nowUnixSeconds);
    }
    return nowUnixSeconds + 86400;
  }
  return nowUnixSeconds + Math.max(1, Number(rule.delayS ?? 60));
}

export async function runSchedulerTick(
  host: PluginHostContext,
  nowUnixSeconds: number = Date.now() / 1000,
): Promise<void> {
  const store = host.engine.stores.automations;
  const dueRules = await store.listDueScheduled(nowUnixSeconds);
  if (!dueRules.length) return;

  for (const rule of dueRules) {
    if (!rule.enabled) continue;
    if (!TIME_TRIGGER_KINDS.has(rule.kind)) continue;

    if (rule.nextRun === null || rule.nextRun === undefined) {
      const next = rescheduleRule(rule, nowUnixSeconds);
      await store.updateSchedule(rule.chatId, rule.id, next, rule.lastFired ?? nowUnixSeconds);
      continue;
    }

    if (nowUnixSeconds < rule.nextRun) continue;

    const currentConfig = host.engine?.stores?.settings?.get?.() ?? host.config;
    if (
      nowUnixSeconds - rule.nextRun <= MISSED_WINDOW &&
      !isChatRestricted(rule.chatId, currentConfig)
    ) {
      try {
        await sendAutomationOutput(
          host.client,
          null,
          rule.chatId,
          { output: rule.output, flagTag: false, flagReply: false },
          null,
          host.log,
        );
      } catch (err) {
        host.log('ERROR', `[AM] Could not fire automation #${rule.id}: ${errorMessage(err)}`);
      }
    }

    if (rule.kind === 'in') {
      await store.remove(rule.chatId, rule.id);
    } else {
      const next = rescheduleRule(rule, nowUnixSeconds);
      await store.updateSchedule(rule.chatId, rule.id, next, nowUnixSeconds);
    }
  }
}

let schedulerActive = false;
let schedulerGeneration = 0;
let schedulerTimer: ReturnType<typeof setTimeout> | null = null;

function clearSchedulerTimer(): void {
  if (schedulerTimer !== null) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
  }
}

function stopScheduler(): void {
  schedulerActive = false;
  schedulerGeneration += 1;
  clearSchedulerTimer();
}

function startScheduler(host: PluginHostContext): void {
  stopScheduler();
  schedulerActive = true;
  const generation = schedulerGeneration;

  const scheduleNext = (delayMs: number) => {
    clearSchedulerTimer();
    schedulerTimer = setTimeout(() => {
      void tick(generation);
    }, delayMs);
  };

  const tick = async (gen: number) => {
    if (!schedulerActive || gen !== schedulerGeneration) return;
    schedulerTimer = null;
    try {
      await runSchedulerTick(host);
    } catch (err) {
      host.log('ERROR', `[AM] Scheduler error: ${errorMessage(err)}`);
    }
    if (!schedulerActive || gen !== schedulerGeneration) return;
    scheduleNext(TICK_SECONDS * 1000);
  };

  scheduleNext(INITIAL_DELAY_MS);
  host.log('INFO', '[AM] Scheduler started');
}

// ============================================================
// Command & Listener handlers
// ============================================================

async function handleManagement(
  ctx: PluginContext,
  prefix: string,
  mgmt: ManagementAction,
): Promise<void> {
  if (mgmt.action === 'help') {
    await ctx.respond(helpText(prefix), { parseMode: 'html' });
    return;
  }

  const store = ctx.engine.stores.automations;

  if (mgmt.action === 'list') {
    const items = await store.listForChat(ctx.chatId);
    await ctx.respond(renderList(items, prefix), { parseMode: 'html' });
    return;
  }

  if (mgmt.action === 'clear') {
    const count = await store.clearChat(ctx.chatId);
    await ctx.respond(
      `🧹 Removed <code>${count}</code> automation(s) from this chat.`,
      { parseMode: 'html' },
    );
    return;
  }

  const target = mgmt.id;
  if (mgmt.action === 'del') {
    const ok = await store.remove(ctx.chatId, target);
    if (!ok) {
      await ctx.respond(
        `❓ No automation <code>${target}</code> in this chat.`,
        { parseMode: 'html' },
      );
      return;
    }
    await ctx.respond(`🗑 Deleted automation <code>${target}</code>.`, {
      parseMode: 'html',
    });
    return;
  }

  if (mgmt.action === 'on') {
    const ok = await store.setEnabled(ctx.chatId, target, true);
    if (!ok) {
      await ctx.respond(
        `❓ No automation <code>${target}</code> in this chat.`,
        { parseMode: 'html' },
      );
      return;
    }
    await ctx.respond(`▶️ Enabled automation <code>${target}</code>.`, {
      parseMode: 'html',
    });
    return;
  }

  const ok = await store.setEnabled(ctx.chatId, target, false);
  if (!ok) {
    await ctx.respond(
      `❓ No automation <code>${target}</code> in this chat.`,
      { parseMode: 'html' },
    );
    return;
  }
  await ctx.respond(`⏸ Disabled automation <code>${target}</code>.`, {
    parseMode: 'html',
  });
}

async function handleAmCommand(ctx: PluginContext): Promise<void> {
  const args = (ctx.argsText ?? '').trim();
  const prefix = actorPrefix(ctx);

  try {
    if (!args) {
      await ctx.respond(helpText(prefix), { parseMode: 'html' });
      return;
    }

    const mgmt = parseManagement(args);
    if (mgmt !== null) {
      await handleManagement(ctx, prefix, mgmt);
      return;
    }

    const parsed = parseAutomation(args, { prefix });
    if (parsed.error !== null) {
      await ctx.respond(`❌ ${parsed.error}`, { parseMode: 'html' });
      return;
    }

    const added = await ctx.engine.stores.automations.add({
      chatId: ctx.chatId,
      ...parsed.rule,
    });

    await ctx.respond(
      `✅ Added automation <code>${added.id}</code>: ${describeRule(added)}`,
      { parseMode: 'html' },
    );
    ctx.log('INFO', `[AM] Added #${added.id} in ${ctx.chatId}`);
  } catch (err) {
    ctx.log('ERROR', `[AM] Command error: ${errorMessage(err)}`);
    const name = err instanceof Error ? err.name : 'Error';
    await ctx.respond(`❌ Failed: ${escapeHtml(name)}`, { parseMode: 'html' });
  }
}

async function handleIncomingMessage(ctx: MessageEventContext): Promise<void> {
  try {
    const msg = ctx.message;
    if (msg.isOutgoing || msg.isService) return;

    const sender = msg.sender ?? null;
    if (sender && sender.type === 'user' && (sender.isSelf || sender.isBot)) {
      return;
    }
    if (ctx.client.selfId !== null && ctx.senderId === ctx.client.selfId) {
      return;
    }

    const rules = await ctx.engine.stores.automations.listActiveMessageRules(ctx.chatId);
    if (!rules.length) return;

    const text = messageText(msg);
    const mentioned = Boolean(msg.isMention);
    const needsReplyCheck =
      Boolean(msg.replyToMessage) &&
      rules.some((r) => r.enabled && (r.kind === 'reply' || r.kind === 'tag'));
    const repliedToMe = needsReplyCheck ? await isReplyToOwner(ctx) : false;

    for (const rule of rules) {
      if (!matchesRule(rule, { text, repliedToMe, mentioned })) continue;
      try {
        await sendAutomationOutput(ctx.client, msg, ctx.chatId, rule, sender, ctx.log);
      } catch (err) {
        ctx.log('ERROR', `[AM] Failed sending rule #${rule.id}: ${errorMessage(err)}`);
      }
    }
  } catch (err) {
    ctx.log('ERROR', `[AM] Listener error: ${errorMessage(err)}`);
  }
}

// ============================================================
// Plugin Export
// ============================================================

export const automessagesPlugin: Plugin = {
  id: 'automessages',
  displayName: 'Automessages',
  category: 'Automations',
  description: 'Per-chat keyword and scheduled automated messages.',
  defaultEnabled: false,
  commands: [
    {
      trigger: 'am',
      aliases: ['auto', 'automessage', 'automessages'],
      sudo: true,
      share: false,
      grantable: true,
      description: 'Create and manage per-chat keyword and scheduled automated messages.',
      usage:
        '[flags] <match> on|reply|tag <output> | every|in <time> <output> | at <HH:MM> <output> | list | del|on|off <id> | clear',
      examples: [
        { command: 'am', description: 'Show automation help and trigger syntax.' },
        { command: 'am hello on Hi there!', description: 'Send output when a keyword is matched.' },
        { command: 'am boss reply On it!', description: 'Send output when someone replies to you.' },
        { command: 'am /ft tag Got it!', description: 'Send output when someone mentions or replies to you.' },
        { command: 'am every 1h Stand up!', description: 'Repeat a message on an interval.' },
        { command: 'am at 09:00 Good morning', description: 'Send a message daily at local time.' },
        { command: 'am in 10m On my way', description: 'Send a one-time delayed message.' },
        { command: 'am list', description: 'List this chat automations.' },
      ],
      handler: handleAmCommand,
    },
  ],
  messageListeners: [
    {
      id: 'automessages:incoming',
      incoming: true,
      outgoing: false,
      ignoreService: true,
      ignoreBots: true,
      handler: handleIncomingMessage,
    },
  ],
  onEnable(host: PluginHostContext): void {
    startScheduler(host);
  },
  onDisable(): void {
    stopScheduler();
  },
};
