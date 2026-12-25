/**
 * Todoist integration plugin (`.todo`).
 *
 * Create and list Todoist tasks from Telegram messages via Todoist API v1.
 * Zero React / React Native imports (portable engine code).
 */
import type { Message } from '@mtcute/core';
import { isChatRestricted } from '../../engine/chat-restrictions';
import type { NekoConfig, Plugin, PluginContext } from '../../engine/types';
import {
  actorPrefix,
  errorMessage,
  escapeHtml,
  formatUtc,
  fullName,
  internalChannelId,
  messageText,
  sleep,
  tgTime,
} from '../core/helpers';

export const TODOIST_API_BASE = 'https://api.todoist.com/api/v1';
export const TODOIST_SECTION_NAME = '📩 From Telegram [UserBot]';
export const TODOIST_LABEL_NAME = '📩 From Telegram [UserBot]';
export const TODOIST_LABEL_COLOR = 'blue';
export const TODOIST_LABEL_CACHE_TTL_MS = 3600 * 1000;
export const TODO_COMMAND_DEDUP_TTL_MS = 600 * 1000;

export const MAX_TASK_CONTENT_LEN = 500;
export const MAX_TASK_DESCRIPTION_LEN = 16383;
export const MAX_LABEL_LEN = 60;
export const MAX_TASK_LABELS = 20;

export const LIST_PAGE_SIZE = 10;
export const LIST_CONTENT_PREVIEW = 200;
export const LIST_DESCRIPTION_PREVIEW = 120;
export const MAX_LIST_TEXT = 3500;

export const PRIORITY_MAP: Readonly<Record<number, number>> = {
  1: 4,
  2: 3,
  3: 2,
  4: 1,
};

const MAX_PAGINATION_PAGES = 100;

// ============================================================
// Types
// ============================================================

export interface ParsedTodo {
  title: string;
  description: string | null;
  tags: string[];
  priority: number | null;
  dueString: string | null;
}

export interface TodoistProject {
  id: string;
  name: string;
  is_inbox_project?: boolean;
  inbox_project?: boolean;
}

export interface TodoistSection {
  id: string;
  name: string;
  project_id?: string;
}

export interface TodoistLabel {
  id: string;
  name: string;
  color?: string;
  order?: number;
  is_favorite?: boolean;
}

export interface TodoistDue {
  date: string;
  timezone?: string | null;
  is_recurring?: boolean;
  string?: string;
}

export interface TodoistTask {
  id: string;
  content: string;
  description?: string | null;
  priority?: number | null;
  order?: number | null;
  child_order?: number | null;
  labels?: string[] | null;
  due?: TodoistDue | null;
  is_completed?: boolean;
  checked?: boolean;
  completed_at?: string | null;
}

export interface CreateTaskPayload {
  content: string;
  section_id: string;
  labels: string[];
  description?: string;
  priority?: number;
  due_string?: string;
  due_lang?: string;
}

export class TodoistHttpError extends Error {
  readonly status: number;
  readonly bodyText: string;
  readonly bodyJson: Record<string, unknown> | null;

  constructor(status: number, bodyText: string, bodyJson: Record<string, unknown> | null) {
    super(`HTTP ${status}: ${bodyText || 'Request failed'}`);
    this.name = 'TodoistHttpError';
    this.status = status;
    this.bodyText = bodyText;
    this.bodyJson = bodyJson;
  }
}

// ============================================================
// Small TTL Cache
// ============================================================

class TtlCache<K, V> {
  private readonly store = new Map<K, { value: V; expiresAt: number }>();

  constructor(
    private readonly maxSize: number,
    private readonly ttlMs: number,
  ) {}

  get(key: K, nowMs: number = Date.now()): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (nowMs >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key: K, nowMs: number = Date.now()): boolean {
    return this.get(key, nowMs) !== undefined;
  }

  set(key: K, value: V, nowMs: number = Date.now()): void {
    this.prune(nowMs);
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxSize) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, expiresAt: nowMs + this.ttlMs });
  }

  clear(): void {
    this.store.clear();
  }

  private prune(nowMs: number): void {
    for (const [k, entry] of this.store) {
      if (nowMs >= entry.expiresAt) {
        this.store.delete(k);
      }
    }
  }
}

// ============================================================
// Module-level caches (reset on onDisable or token change)
// ============================================================

interface TodoistSessionState {
  token: string;
  api: TodoistApiClient;
  project: TodoistProject;
  section: TodoistSection;
  mainLabel: TodoistLabel;
}

let sessionState: TodoistSessionState | null = null;
const labelsCache = new TtlCache<string, TodoistLabel[]>(1, TODOIST_LABEL_CACHE_TTL_MS);
const labelByNameCache = new TtlCache<string, TodoistLabel>(256, TODOIST_LABEL_CACHE_TTL_MS);
const processedTodoMessages = new TtlCache<string, boolean>(4096, TODO_COMMAND_DEDUP_TTL_MS);

/** Reset all cached Todoist metadata, label caches, and dedup table. */
export function resetTodoistState(): void {
  sessionState = null;
  labelsCache.clear();
  labelByNameCache.clear();
  processedTodoMessages.clear();
}

/**
 * Reserve `(chatId, messageId)` before task creation to prevent duplicate tasks
 * from duplicate Telegram deliveries within the 10-minute TTL window.
 */
export function reserveTodoMessage(
  chatId: number,
  messageId: number,
  nowMs: number = Date.now(),
): boolean {
  const key = `${chatId}:${messageId}`;
  if (processedTodoMessages.has(key, nowMs)) {
    return false;
  }
  processedTodoMessages.set(key, true, nowMs);
  return true;
}

// ============================================================
// Pure parsing & formatting helpers (exported for tests)
// ============================================================

export function cleanLabel(label: string): string | null {
  const cleaned = label.trim().replace(/^#+/, '').trim();
  if (!cleaned) return null;
  if (cleaned.toLowerCase() === TODOIST_LABEL_NAME.toLowerCase()) return null;
  const capped = cleaned.slice(0, MAX_LABEL_LEN).trim();
  return capped || null;
}

export function dedupeLabels(labels: readonly string[]): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];

  for (const label of labels) {
    const cleaned = cleanLabel(label);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(cleaned);
    if (deduped.length >= MAX_TASK_LABELS) break;
  }

  return deduped;
}

/**
 * Parse `.todo` arguments into title, description, tags, inverted priority (4..1), and due string.
 */
export function parseTodoInput(rawContent: string): ParsedTodo {
  let remaining = rawContent;

  const descPattern = /(?:^|\s)#desc\s*\|([\s\S]*?)\|/gi;
  const descriptionBlocks: string[] = [];
  for (const m of remaining.matchAll(descPattern)) {
    const block = m[1].trim();
    if (block) descriptionBlocks.push(block);
  }
  remaining = remaining.replace(descPattern, ' ');
  const description = descriptionBlocks.length ? descriptionBlocks.join('\n\n') : null;

  const tagsPattern = /(?:^|\s)#tags?\s*\|([^|]*)\|/gi;
  const tagPattern = /(?:^|\s)#tag\s+([^\s#|]+)/gi;
  const tagValues: string[] = [];
  for (const m of remaining.matchAll(tagsPattern)) {
    tagValues.push(...m[1].split(/[,\n]/));
  }
  remaining = remaining.replace(tagsPattern, ' ');
  for (const m of remaining.matchAll(tagPattern)) {
    tagValues.push(m[1]);
  }
  remaining = remaining.replace(tagPattern, ' ');
  const tags = dedupeLabels(tagValues);

  const priorityPattern = /(?:^|\s)#p([1-4])\b/gi;
  let priority: number | null = null;
  for (const m of remaining.matchAll(priorityPattern)) {
    priority = PRIORITY_MAP[Number(m[1])] ?? null;
  }
  remaining = remaining.replace(priorityPattern, ' ');

  const duePattern = /(?:^|\s)#due\s*\|([^|]+)\|/gi;
  let dueString: string | null = null;
  for (const m of remaining.matchAll(duePattern)) {
    const val = m[1].trim();
    dueString = val || null;
  }
  remaining = remaining.replace(duePattern, ' ');

  const title = remaining.trim().split(/\s+/).filter(Boolean).join(' ');

  return {
    title,
    description,
    tags,
    priority,
    dueString,
  };
}

export function getChatLinkId(chatId: number): string {
  const internal = internalChannelId(chatId);
  if (internal !== null) return internal;
  return String(chatId).replace(/^-+/, '');
}

export function buildMessageLink(chatId: number, messageId: number): string {
  return `https://t.me/c/${getChatLinkId(chatId)}/${messageId}`;
}

export function getChatTitle(message: Message): string {
  const chat = message.chat;
  if (!chat) return 'Chat';
  if (chat.type === 'chat') {
    return chat.title || chat.displayName || 'Chat';
  }
  return chat.firstName || chat.displayName || 'Chat';
}

export function buildReplySenderLine(reply: Message): string {
  const sender = reply.sender;
  if (!sender) return 'Sender: Unknown';
  if (sender.type === 'user') {
    const name = fullName(sender.firstName, sender.lastName);
    let line = `Sender: ${name} #${sender.id}`;
    if (sender.username) {
      line += ` @${sender.username}`;
    }
    return line;
  }
  return `Sender: ${sender.title || sender.displayName || 'Unknown'} #${sender.id}`;
}

export function truncateDescription(
  text: string,
  limit: number,
  suffix = '\n... (truncated)',
): string {
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  const keepLen = limit - suffix.length;
  if (keepLen <= 0) return text.slice(0, limit);
  return text.slice(0, keepLen).trimEnd() + suffix;
}

export function buildDescription(
  message: Message,
  reply: Message | null,
  userDescription?: string | null,
  now: Date = new Date(),
): string {
  const cleanUserDesc = (userDescription ?? '').trim();
  const chatId = message.chat.id;
  const chatTitle = getChatTitle(message);
  const messageLink = buildMessageLink(chatId, message.id);
  const timestampUtc = formatUtc(now);

  let descriptionPrefix =
    `Chat [Task originates from] : ${chatTitle} #${chatId}\n` +
    `Message [Task cmd message] : [Message #${message.id}](${messageLink})\n`;

  let repliedContent = '';
  if (reply) {
    const repliedMessageLink = buildMessageLink(chatId, reply.id);
    const senderLine = buildReplySenderLine(reply);
    const repliedText = messageText(reply).trim();
    repliedContent = repliedText || '(non-text message)';
    descriptionPrefix +=
      '\n=== Replied Message (If any) ===\n' +
      `[Message #${reply.id}](${repliedMessageLink})\n\n` +
      `${senderLine}\n\n` +
      '=========================================\n\n';
  }

  const descriptionSuffix =
    '\n\n' +
    '=========================================\n\n\n' +
    `Task added on : ${timestampUtc}`;

  const maxRepliedLen = Math.max(
    0,
    MAX_TASK_DESCRIPTION_LEN -
      descriptionPrefix.length -
      descriptionSuffix.length -
      cleanUserDesc.length -
      (cleanUserDesc ? 2 : 0),
  );
  repliedContent = truncateDescription(repliedContent, maxRepliedLen);

  const userBlock = cleanUserDesc ? `${cleanUserDesc}\n\n` : '';
  const combined = userBlock + descriptionPrefix + repliedContent + descriptionSuffix;
  return truncateDescription(combined, MAX_TASK_DESCRIPTION_LEN);
}

export function buildUsageText(prefix: string): string {
  const p = escapeHtml(prefix);
  return (
    '<b>Usage:</b>\n' +
    `<code>${p}todo &lt;title&gt;</code>\n` +
    `<code>${p}todo &lt;title&gt; #desc |text|</code>\n` +
    `<code>${p}todo &lt;title&gt; #tags |a, b|</code>\n` +
    `<code>${p}todo &lt;title&gt; [#pN] [#due |when|]</code>\n` +
    `<code>${p}todo &lt;title&gt; #tags |a, b| #desc |text| #pN #due |when|</code>\n` +
    `<code>${p}todo list [page]</code>\n\n` +
    '<b>Examples:</b>\n' +
    `<code>${p}todo Buy milk</code>\n` +
    `<code>${p}todo Fix login #desc |500 on submit| #tags |backend| #p1</code>\n` +
    `<code>${p}todo Meeting #due |tomorrow 5pm|</code>\n` +
    `<code>${p}todo list</code>\n\n` +
    '<b>Help:</b>\n' +
    'Reply: attach the quoted message to the description\n' +
    '<code>#desc |...|</code>: your own description\n' +
    '<code>#tags |a, b|</code> or <code>#tag &lt;name&gt;</code>: labels, created if missing\n' +
    '<code>#pN</code>: priority, #p1→very urgent, urgent, normal, low\n' +
    '<code>#due |...|</code>: specify due date ....'
  );
}

// ============================================================
// Due Date Formatting & Task Rendering
// ============================================================

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function validateTimeZone(tz: string | null | undefined): string {
  if (!tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

function getZonedDateParts(
  utcMs: number,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const hourRaw = get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute: get('minute'),
    second: get('second'),
  };
}

/** Return offset in minutes (`local - UTC`) at `utcMs` for an IANA timezone. */
function getTimeZoneOffsetMinutes(utcMs: number, timeZone: string): number {
  const p = getZonedDateParts(utcMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

/** Convert wall-clock date/time components in `timeZone` to UTC epoch milliseconds. */
function zonedWallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset1 = getTimeZoneOffsetMinutes(guessUtc, timeZone);
  const refined = guessUtc - offset1 * 60000;
  const offset2 = getTimeZoneOffsetMinutes(refined, timeZone);
  return guessUtc - offset2 * 60000;
}

function getTimeZoneShortName(utcMs: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'short',
    }).formatToParts(new Date(utcMs));
    return parts.find((p) => p.type === 'timeZoneName')?.value || timeZone;
  } catch {
    return timeZone;
  }
}

export function formatDueLine(
  task: Pick<TodoistTask, 'due'>,
  nowMs: number = Date.now(),
): string | null {
  const due = task.due;
  const rawDate = due?.date;
  if (!rawDate) return null;

  const zone = validateTimeZone(due.timezone);
  let dueText: string;
  let isPastDue: boolean;

  if (rawDate.includes('T')) {
    let dueMs: number;
    const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawDate);
    if (hasExplicitTz) {
      dueMs = Date.parse(rawDate);
    } else {
      const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(rawDate);
      if (!m) return null;
      dueMs = zonedWallClockToUtcMs(
        Number(m[1]),
        Number(m[2]),
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        m[6] ? Number(m[6]) : 0,
        zone,
      );
    }
    if (!Number.isFinite(dueMs)) return null;

    const p = getZonedDateParts(dueMs, zone);
    const hour12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
    const ampm = p.hour >= 12 ? 'PM' : 'AM';
    const monthStr = SHORT_MONTHS[p.month - 1] ?? 'Jan';
    const dayStr = String(p.day);
    const minStr = String(p.minute).padStart(2, '0');
    const displayDate = `${monthStr} ${dayStr}, ${p.year} ${hour12}:${minStr} ${ampm}`;
    const dueUnix = Math.floor(dueMs / 1000);
    const timeTag = tgTime(dueUnix, 'dt', displayDate);

    const offsetMinutes = getTimeZoneOffsetMinutes(dueMs, zone);
    const sign = offsetMinutes >= 0 ? '+' : '-';
    const absMin = Math.abs(offsetMinutes);
    const offHours = String(Math.floor(absMin / 60)).padStart(2, '0');
    const offMins = String(absMin % 60).padStart(2, '0');
    const utcOffset = `UTC${sign}${offHours}:${offMins}`;
    const tzLabel = getTimeZoneShortName(dueMs, zone);
    const zoneDisplay =
      offsetMinutes !== 0 ? ` ${utcOffset} (${escapeHtml(tzLabel)})` : '';

    dueText = `${timeTag}${zoneDisplay}`;
    isPastDue = dueMs < nowMs;
  } else {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(rawDate);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const dueEndMs = zonedWallClockToUtcMs(year, month, day, 23, 59, 59, zone);
    const dueUnix = Math.floor(dueEndMs / 1000);
    const monthStr = SHORT_MONTHS[month - 1] ?? 'Jan';
    const displayDate = `${monthStr} ${String(day).padStart(2, '0')}, ${year}`;
    dueText = tgTime(dueUnix, 'd', displayDate);

    const todayParts = getZonedDateParts(nowMs, zone);
    const dueKey = year * 10000 + month * 100 + day;
    const todayKey = todayParts.year * 10000 + todayParts.month * 100 + todayParts.day;
    isPastDue = dueKey < todayKey;
  }

  const icon = due.is_recurring ? '🔁' : '🗓';
  const prefix = isPastDue ? 'Past Due 💔 ' : '';
  return `${prefix}${icon} ${dueText}`;
}

export function extractTaskMessageLink(task: Pick<TodoistTask, 'description'>): string | null {
  const description = task.description ?? '';
  const match = /Message \[Task cmd message\][\s\S]*?\((https:\/\/[^)]+)\)/.exec(description);
  return match ? match[1] : null;
}

export function formatTaskMeta(task: TodoistTask, nowMs: number = Date.now()): string {
  const parts: string[] = [];
  const dueLine = formatDueLine(task, nowMs);
  if (dueLine) parts.push(dueLine);

  const userPriority = 5 - Number(task.priority || 1);
  if (userPriority === 1 || userPriority === 2 || userPriority === 3) {
    parts.push(`⚡ p${userPriority}`);
  }

  const labels = (task.labels ?? []).filter((label) => label !== TODOIST_LABEL_NAME);
  if (labels.length) {
    parts.push(`🏷 ${escapeHtml(labels.join(', '))}`);
  }

  return parts.join('  ·  ');
}

export function sortActiveTasks(tasks: readonly TodoistTask[]): TodoistTask[] {
  return tasks
    .filter((t) => !t.is_completed && !t.checked && !t.completed_at)
    .sort((a, b) => {
      const pDiff = Number(b.priority || 1) - Number(a.priority || 1);
      if (pDiff !== 0) return pDiff;
      const orderA = Number(a.order ?? a.child_order ?? 0);
      const orderB = Number(b.order ?? b.child_order ?? 0);
      return orderA - orderB;
    });
}

export function renderTodoList(
  tasks: readonly TodoistTask[],
  page: number,
  prefix = '.',
  nowMs: number = Date.now(),
): string {
  const total = tasks.length;
  const totalPages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  const safePage = Math.max(1, Math.min(page, totalPages));
  const start = (safePage - 1) * LIST_PAGE_SIZE;
  const chunk = tasks.slice(start, start + LIST_PAGE_SIZE);
  const p = escapeHtml(prefix);

  const lines: string[] = [
    '📋 <b>Todoist · From Telegram</b>',
    `<i>page ${safePage}/${totalPages} · ${total} task(s)</i>`,
    '',
  ];

  for (let i = 0; i < chunk.length; i += 1) {
    const task = chunk[i];
    const number = start + i + 1;
    let content = task.content || '(untitled)';
    if (content.length > LIST_CONTENT_PREVIEW) {
      content = `${content.slice(0, LIST_CONTENT_PREVIEW).trimEnd()}…`;
    }
    const messageLink = extractTaskMessageLink(task);
    const link = messageLink
      ? ` [<a href="${escapeHtml(messageLink)}">Go to msg</a>]`
      : '';
    lines.push(`<b>${number}.</b> ${escapeHtml(content)}${link}`);

    const meta = formatTaskMeta(task, nowMs);
    if (meta) {
      lines.push(`    ${meta}`);
    }

    let description = (task.description ?? '').trim().split(/\s+/).filter(Boolean).join(' ');
    if (description) {
      if (description.length > LIST_DESCRIPTION_PREVIEW) {
        description = `${description.slice(0, LIST_DESCRIPTION_PREVIEW).trimEnd()}…`;
      }
      lines.push(`    <i>${escapeHtml(description)}</i>`);
    }
    lines.push('');
  }

  if (totalPages > 1) {
    const nav: string[] = [];
    if (safePage > 1) {
      nav.push(`◀ <code>${p}todo list ${safePage - 1}</code>`);
    }
    if (safePage < totalPages) {
      nav.push(`<code>${p}todo list ${safePage + 1}</code> ▶`);
    }
    if (nav.length) {
      lines.push('');
      lines.push(nav.join('  ·  '));
    }
  }

  const fullText = lines.join('\n');
  if (fullText.length <= MAX_LIST_TEXT) {
    return fullText;
  }

  // Truncate cleanly at a line boundary so every HTML tag remains balanced.
  const suffix = '\n… (truncated)';
  const budget = MAX_LIST_TEXT - suffix.length;
  const kept: string[] = [];
  let len = 0;
  for (const line of lines) {
    const nextLen = kept.length === 0 ? line.length : len + 1 + line.length;
    if (nextLen > budget) break;
    kept.push(line);
    len = nextLen;
  }
  return `${kept.join('\n').trimEnd()}${suffix}`;
}

export function formatTodoistError(err: unknown): string {
  if (err instanceof TodoistHttpError) {
    let body = err.bodyText || '';
    if (body.length > 1200) {
      body = `${body.slice(0, 1200).trimEnd()}... (truncated)`;
    }
    return body ? `HTTP ${err.status}: ${body}` : `HTTP ${err.status}: ${err.message}`;
  }
  const name = err instanceof Error ? err.name : 'Error';
  return `${name}: ${errorMessage(err)}`;
}

function isDuplicateLabelError(err: unknown): boolean {
  if (!(err instanceof TodoistHttpError) || err.status !== 400 || !err.bodyJson) {
    return false;
  }
  return (
    err.bodyJson.error_tag === 'LABEL_ALREADY_EXISTS' ||
    err.bodyJson.error_code === 54
  );
}

function retryAfterSeconds(err: unknown): number {
  if (!(err instanceof TodoistHttpError) || !err.bodyJson) return 0;
  const extra = err.bodyJson.error_extra;
  if (!extra || typeof extra !== 'object') return 0;
  const raw = Number((extra as Record<string, unknown>).retry_after);
  if (!Number.isFinite(raw)) return 0;
  return Math.min(Math.max(raw, 0), 3);
}

// ============================================================
// Todoist API v1 Client (global fetch, paginated)
// ============================================================

export class TodoistApiClient {
  constructor(private readonly token: string) {}

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    opts?: { query?: Record<string, string | number | undefined>; body?: unknown },
  ): Promise<T> {
    const url = new URL(`${TODOIST_API_BASE}${path}`);
    if (opts?.query) {
      for (const [key, value] of Object.entries(opts.query)) {
        if (value !== undefined && value !== '') {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
    };
    let body: string | undefined;
    if (opts?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }

    const res = await fetch(url.toString(), { method, headers, body });
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }

    if (!res.ok) {
      const jsonObj =
        json !== null && typeof json === 'object' && !Array.isArray(json)
          ? (json as Record<string, unknown>)
          : null;
      throw new TodoistHttpError(res.status, text, jsonObj);
    }

    return json as T;
  }

  private async fetchPaginated<T>(
    path: string,
    query?: Record<string, string | number | undefined>,
  ): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < MAX_PAGINATION_PAGES; page += 1) {
      const data = await this.request<
        T[] | { results?: T[]; next_cursor?: string | null }
      >('GET', path, {
        query: { ...query, cursor },
      });

      if (Array.isArray(data)) {
        items.push(...data);
        break;
      }

      if (data && Array.isArray(data.results)) {
        items.push(...data.results);
      }

      const nextCursor = data?.next_cursor;
      if (!nextCursor) break;
      cursor = nextCursor;
    }

    return items;
  }

  getProjects(): Promise<TodoistProject[]> {
    return this.fetchPaginated<TodoistProject>('/projects');
  }

  getSections(): Promise<TodoistSection[]> {
    return this.fetchPaginated<TodoistSection>('/sections');
  }

  addSection(name: string, projectId: string): Promise<TodoistSection> {
    return this.request<TodoistSection>('POST', '/sections', {
      body: { name, project_id: projectId },
    });
  }

  getLabels(limit?: number): Promise<TodoistLabel[]> {
    return this.fetchPaginated<TodoistLabel>(
      '/labels',
      limit ? { limit } : undefined,
    );
  }

  addLabel(params: {
    name: string;
    color?: string;
    order?: number;
    is_favorite?: boolean;
  }): Promise<TodoistLabel> {
    return this.request<TodoistLabel>('POST', '/labels', { body: params });
  }

  getTasks(sectionId: string): Promise<TodoistTask[]> {
    return this.fetchPaginated<TodoistTask>('/tasks', { section_id: sectionId });
  }

  addTask(payload: CreateTaskPayload): Promise<TodoistTask> {
    return this.request<TodoistTask>('POST', '/tasks', { body: payload });
  }
}

// ============================================================
// Initialization & Label Management
// ============================================================

function rememberLabels(labels: readonly TodoistLabel[]): void {
  for (const label of labels) {
    if (label.name) {
      labelByNameCache.set(label.name, label);
    }
  }
}

async function getLabelsCached(api: TodoistApiClient): Promise<TodoistLabel[]> {
  const cached = labelsCache.get('labels');
  if (cached) return cached;
  const labels = await api.getLabels();
  labelsCache.set('labels', labels);
  rememberLabels(labels);
  return labels;
}

async function getLabelsUncached(api: TodoistApiClient): Promise<TodoistLabel[]> {
  labelsCache.clear();
  const labels = await api.getLabels();
  labelsCache.set('labels', labels);
  rememberLabels(labels);
  return labels;
}

async function ensureLabel(
  api: TodoistApiClient,
  name: string,
  color: string = TODOIST_LABEL_COLOR,
  log?: PluginContext['log'],
): Promise<TodoistLabel> {
  const cached = labelByNameCache.get(name);
  if (cached) return cached;

  const existingLabels = await getLabelsCached(api);
  const existing = existingLabels.find((l) => l.name === name);
  if (existing) {
    labelByNameCache.set(existing.name, existing);
    return existing;
  }

  let label: TodoistLabel;
  try {
    label = await api.addLabel({
      name,
      color,
      order: 0,
      is_favorite: true,
    });
    labelsCache.clear();
    log?.('INFO', `[TODOIST] Created label: ${label.name}`);
  } catch (err) {
    if (!isDuplicateLabelError(err)) throw err;

    let recovered = labelByNameCache.get(name);
    if (!recovered) {
      const waitSec = retryAfterSeconds(err);
      if (waitSec > 0) await sleep(waitSec * 1000);
      const refreshed = await getLabelsUncached(api);
      recovered = refreshed.find((l) => l.name === name);
    }
    if (!recovered) throw err;
    label = recovered;
    log?.('INFO', `[TODOIST] Reused existing label after conflict: ${label.name}`);
  }

  labelByNameCache.set(label.name, label);
  return label;
}

async function resolveLabels(
  api: TodoistApiClient,
  names: readonly string[],
  log?: PluginContext['log'],
): Promise<string[]> {
  if (!names.length) return [];

  const existing = new Map<string, string>();
  try {
    const allLabels = await api.getLabels(200);
    for (const label of allLabels) {
      if (label.name) {
        existing.set(label.name.toLowerCase(), label.name);
      }
    }
  } catch (err) {
    log?.('WARNING', `[TODOIST] Could not fetch labels: ${errorMessage(err)}`);
  }

  const resolved: string[] = [];
  for (const name of names) {
    const key = name.toLowerCase();
    const matched = existing.get(key);
    if (matched) {
      resolved.push(matched);
      continue;
    }
    try {
      const created = await api.addLabel({ name });
      labelsCache.clear();
      labelByNameCache.set(created.name, created);
      existing.set(key, created.name);
      resolved.push(created.name);
      log?.('INFO', `[TODOIST] Created label: ${created.name}`);
    } catch (err) {
      // Todoist accepts plain label names directly on task creation as fallback.
      log?.('WARNING', `[TODOIST] Could not create label '${name}': ${errorMessage(err)}`);
      resolved.push(name);
    }
  }

  return resolved;
}

async function ensureInitialized(
  token: string,
  log?: PluginContext['log'],
): Promise<TodoistSessionState> {
  const cleanToken = (token ?? '').trim();
  if (!cleanToken) {
    throw new Error('TODOIST_API_TOKEN is missing');
  }

  if (sessionState && sessionState.token === cleanToken) {
    return sessionState;
  }

  // Token changed or first initialization — reset metadata caches cleanly.
  sessionState = null;
  labelsCache.clear();
  labelByNameCache.clear();

  const api = new TodoistApiClient(cleanToken);
  const projects = await api.getProjects();
  const project = projects.find((p) => Boolean(p.is_inbox_project ?? p.inbox_project));
  if (!project) {
    throw new Error('Todoist inbox project was not found');
  }

  const sections = await api.getSections();
  let section =
    sections.find((s) => s.name === TODOIST_SECTION_NAME && s.project_id === project.id) ??
    sections.find((s) => s.name === TODOIST_SECTION_NAME);
  if (!section) {
    section = await api.addSection(TODOIST_SECTION_NAME, project.id);
    log?.('INFO', `[TODOIST] Created section: ${section.name}`);
  }

  const mainLabel = await ensureLabel(api, TODOIST_LABEL_NAME, TODOIST_LABEL_COLOR, log);

  sessionState = {
    token: cleanToken,
    api,
    project,
    section,
    mainLabel,
  };
  log?.('INFO', '[TODOIST] Initialization completed');
  return sessionState;
}

// ============================================================
// Telegram Feedback & Error Logging
// ============================================================

async function sendResultFeedback(ctx: PluginContext, success: boolean): Promise<void> {
  const reaction = success ? '👍' : '👎';
  const fallbackText = success ? 'Done' : 'Failed';

  try {
    const ok = await ctx.react(reaction);
    if (ok) return;
  } catch (err) {
    ctx.log('WARNING', `[TODOIST] Reaction failed: ${errorMessage(err)}`);
  }

  try {
    await ctx.send(fallbackText, { replyTo: ctx.message.id, parseMode: 'html' });
  } catch (err) {
    ctx.log('ERROR', `[TODOIST] Feedback reply failed: ${errorMessage(err)}`);
  }
}

async function logErrorToSavedMessages(
  ctx: PluginContext,
  context: string,
  errorDetails: string,
): Promise<void> {
  try {
    const body = escapeHtml(
      `[TODOIST ERROR]\nContext: ${context}\nError: ${errorDetails}`,
    );
    await ctx.client.sendText('me', body, { parseMode: 'html' });
  } catch (err) {
    ctx.log('ERROR', `[TODOIST] Failed to log error to Saved Messages: ${errorMessage(err)}`);
  }
}

function notConfiguredMessage(reason: string): string {
  return (
    '❌ Todoist is not configured.\n\n' +
    `Reason: <code>${escapeHtml(reason)}</code>\n\n` +
    'Add <code>TODOIST_API_TOKEN</code> in Settings ' +
    '(Settings → Integrations → Developer in Todoist).'
  );
}

// ============================================================
// Command Handler
// ============================================================

async function handleTodoList(ctx: PluginContext, page: number, prefix: string): Promise<void> {
  let state: TodoistSessionState;
  try {
    state = await ensureInitialized(ctx.getConfig('todoistApiToken'), ctx.log);
  } catch (err) {
    const reason = errorMessage(err);
    ctx.log('WARNING', `[TODOIST] Not configured: ${reason}`);
    await ctx.respond(notConfiguredMessage(reason), { parseMode: 'html' });
    return;
  }

  let tasks: TodoistTask[];
  try {
    const rawTasks = await state.api.getTasks(state.section.id);
    tasks = sortActiveTasks(rawTasks);
  } catch (err) {
    const details = formatTodoistError(err);
    ctx.log('ERROR', `[TODOIST] Failed to list tasks: ${details}`);
    await ctx.respond(
      `❌ Could not load tasks.\n<code>${escapeHtml(details)}</code>`,
      { parseMode: 'html' },
    );
    return;
  }

  if (!tasks.length) {
    await ctx.respond(
      '📭 <b>Todoist · From Telegram</b>\n\n' +
        `No tasks yet. Add one with <code>${escapeHtml(prefix)}todo &lt;content&gt;</code>.`,
      { parseMode: 'html' },
    );
    return;
  }

  const totalPages = Math.max(1, Math.ceil(tasks.length / LIST_PAGE_SIZE));
  if (page < 1 || page > totalPages) {
    await ctx.respond(
      `❌ Page ${page} is out of range (1–${totalPages}).`,
      { parseMode: 'html' },
    );
    return;
  }

  await ctx.respond(renderTodoList(tasks, page, prefix), { parseMode: 'html' });
}

function buildChatLabelName(chatTitle: string, chatId: number): string {
  const full = `TG 📩 ${chatTitle} ${chatId}`;
  if (full.length <= MAX_LABEL_LEN) return full;
  const suffix = ` ${chatId}`;
  const prefix = 'TG 📩 ';
  const maxTitleLen = Math.max(0, MAX_LABEL_LEN - prefix.length - suffix.length);
  return `${prefix}${chatTitle.slice(0, maxTitleLen).trimEnd()}${suffix}`.slice(0, MAX_LABEL_LEN);
}

async function handleTodoCommand(ctx: PluginContext): Promise<void> {
  const arg = (ctx.argsText ?? '').trim();
  const prefix = actorPrefix(ctx);
  const restricted = ctx.isRestrictedChat ?? isChatRestricted(ctx.chatId, ctx.config);

  const listMatch = /^list(?:\s+(\S+))?$/i.exec(arg);
  if (listMatch) {
    if (restricted) {
      await sendResultFeedback(ctx, false);
      return;
    }
    const pageToken = listMatch[1];
    let page = 1;
    if (pageToken !== undefined) {
      if (!/^\d+$/.test(pageToken)) {
        await ctx.respond(
          `Usage: <code>${escapeHtml(prefix)}todo list [page]</code>`,
          { parseMode: 'html' },
        );
        return;
      }
      page = Number(pageToken);
    }
    await handleTodoList(ctx, page, prefix);
    return;
  }

  const parsed = parseTodoInput(arg);
  if (!parsed.title) {
    if (restricted) {
      await sendResultFeedback(ctx, false);
      return;
    }
    await ctx.respond(buildUsageText(prefix), { parseMode: 'html' });
    return;
  }

  if (parsed.title.length > MAX_TASK_CONTENT_LEN) {
    if (!restricted) {
      await ctx.send('title is more than 500 char', {
        replyTo: ctx.message.id,
        parseMode: 'html',
      });
    }
    await sendResultFeedback(ctx, false);
    return;
  }

  const todoMessageLink = buildMessageLink(ctx.chatId, ctx.message.id);
  let state: TodoistSessionState;
  try {
    state = await ensureInitialized(ctx.getConfig('todoistApiToken'), ctx.log);
  } catch (err) {
    const reason = errorMessage(err);
    ctx.log('WARNING', `[TODOIST] Not configured: ${reason}`);
    if (restricted) {
      await logErrorToSavedMessages(
        ctx,
        `chat=${ctx.chatId} message=${ctx.message.id}\ntodo_message=${todoMessageLink}`,
        reason,
      );
      await sendResultFeedback(ctx, false);
      return;
    }
    await ctx.respond(notConfiguredMessage(reason), { parseMode: 'html' });
    return;
  }

  try {
    const reply = await ctx.getReply();
    const description = buildDescription(ctx.message, reply, parsed.description);

    const labels: string[] = [state.mainLabel.name];
    const resolvedTags = await resolveLabels(state.api, parsed.tags, ctx.log);
    for (const label of resolvedTags) {
      if (label.toLowerCase() !== state.mainLabel.name.toLowerCase()) {
        labels.push(label);
      }
    }

    const chatTitle = getChatTitle(ctx.message);
    const chatLabelName = buildChatLabelName(chatTitle, ctx.chatId);
    const chatLabel = await ensureLabel(
      state.api,
      chatLabelName,
      TODOIST_LABEL_COLOR,
      ctx.log,
    );

    const payload: CreateTaskPayload = {
      content: parsed.title,
      section_id: state.section.id,
      labels: [...labels, chatLabel.name],
    };
    if (description) payload.description = description;
    if (parsed.priority !== null) payload.priority = parsed.priority;
    if (parsed.dueString) {
      payload.due_string = parsed.dueString;
      payload.due_lang = 'en';
    }

    if (!reserveTodoMessage(ctx.chatId, ctx.message.id)) {
      ctx.log(
        'INFO',
        `[TODOIST] Ignored duplicate command delivery: chat=${ctx.chatId} message=${ctx.message.id}`,
      );
      return;
    }

    await state.api.addTask(payload);
    await sendResultFeedback(ctx, true);
  } catch (err) {
    const details = formatTodoistError(err);
    ctx.log('ERROR', `[TODOIST] Failed to create task: ${details}`);
    await logErrorToSavedMessages(
      ctx,
      `chat=${ctx.chatId} message=${ctx.message.id}\ntodo_message=${todoMessageLink}`,
      details,
    );
    await sendResultFeedback(ctx, false);
  }
}

// ============================================================
// Plugin Export
// ============================================================

export const todoistPlugin: Plugin = {
  id: 'todoist',
  displayName: 'Todoist',
  category: 'Productivity',
  description: 'Create and list Todoist tasks from Telegram messages.',
  defaultEnabled: false,
  disabledReason(config: NekoConfig): string | null {
    if (!config.todoistApiToken || !config.todoistApiToken.trim()) {
      return 'TODOIST_API_TOKEN is missing';
    }
    return null;
  },
  commands: [
    {
      trigger: 'todo',
      aliases: ['todoist'],
      ownerOnly: true,
      ignoreScheduled: true,
      description:
        'Create a Todoist task with optional details (#desc, #tags, #p1..#p4, #due) or list saved tasks.',
      usage:
        '<title> [#desc |text|] [#tags |a, b|] [#pN] [#due |when|] | list [page]',
      examples: [
        { command: 'todo Buy milk', description: 'Create a task with the title "Buy milk".' },
        {
          command: 'todo Fix login #desc |500 on submit| #tags |backend| #p1',
          description: 'Add a description and label, with very urgent priority.',
        },
        { command: 'todo Meeting #due |tomorrow 5pm|', description: 'Create a task due tomorrow at 5pm.' },
        { command: 'todo list', description: 'Show the first page of tasks.' },
        { command: 'todo list 2', description: 'Show the second page of tasks.' },
      ],
      handler: handleTodoCommand,
    },
  ],
  onDisable(): void {
    resetTodoistState();
  },
};
