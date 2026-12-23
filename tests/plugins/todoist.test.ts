import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NEKO_CONFIG } from '../../src/engine/types';
import {
  MAX_LABEL_LEN,
  MAX_LIST_TEXT,
  MAX_TASK_DESCRIPTION_LEN,
  MAX_TASK_LABELS,
  TODOIST_LABEL_NAME,
  TODOIST_SECTION_NAME,
  TODO_COMMAND_DEDUP_TTL_MS,
  buildDescription,
  buildMessageLink,
  dedupeLabels,
  formatDueLine,
  parseTodoInput,
  renderTodoList,
  resetTodoistState,
  sortActiveTasks,
  todoistPlugin,
  type TodoistTask,
} from '../../src/plugins/productivity/todoist';
import { fakeMessage, mockContext } from './helpers/mock';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('todoistPlugin metadata & disabledReason', () => {
  it('exposes required id, category, ownerOnly, ignoreScheduled, and disabledReason', () => {
    expect(todoistPlugin.id).toBe('todoist');
    expect(todoistPlugin.category).toBe('Productivity');
    expect(todoistPlugin.commands).toHaveLength(1);
    const cmd = todoistPlugin.commands[0];
    expect(cmd.trigger).toBe('todo');
    expect(cmd.aliases).toEqual(['todoist']);
    expect(cmd.ownerOnly).toBe(true);
    expect(cmd.ignoreScheduled).toBe(true);

    expect(todoistPlugin.disabledReason?.({ ...DEFAULT_NEKO_CONFIG, todoistApiToken: '' })).toBe(
      'TODOIST_API_TOKEN is missing',
    );
    expect(todoistPlugin.disabledReason?.({ ...DEFAULT_NEKO_CONFIG, todoistApiToken: '   ' })).toBe(
      'TODOIST_API_TOKEN is missing',
    );
    expect(
      todoistPlugin.disabledReason?.({ ...DEFAULT_NEKO_CONFIG, todoistApiToken: 'secret-token' }),
    ).toBeNull();
  });
});

describe('todoist pure parsing & formatting helpers', () => {
  it('parses #desc, #tags, #tag, #p1..#p4 inversion, and #due', () => {
    const parsed = parseTodoInput(
      'Fix login #desc |500 on submit\ncheck logs| #tags |backend, #Urgent, backend| #tag api #p1 #due |tomorrow 5pm|',
    );
    expect(parsed).toEqual({
      title: 'Fix login',
      description: '500 on submit\ncheck logs',
      tags: ['backend', 'Urgent', 'api'],
      priority: 4,
      dueString: 'tomorrow 5pm',
    });

    // Priority inversion and last-wins semantics
    expect(parseTodoInput('A #p1 #p4').priority).toBe(1);
    expect(parseTodoInput('A #p2').priority).toBe(3);
    expect(parseTodoInput('A #p3').priority).toBe(2);
    expect(parseTodoInput('A #due |today| #due |next monday|').dueString).toBe('next monday');

    // Multiple #desc blocks joined by \n\n
    expect(parseTodoInput('Task #desc |first| #desc |second|').description).toBe('first\n\nsecond');
  });

  it('caps labels at 20 items and 60 chars each and strips main label', () => {
    const many = Array.from({ length: 25 }, (_, i) => `label-${i}`);
    const res = dedupeLabels([TODOIST_LABEL_NAME, '#dup', 'DUP', 'a'.repeat(80), ...many]);
    expect(res).toHaveLength(MAX_TASK_LABELS);
    expect(res[0]).toBe('dup');
    expect(res[1]).toHaveLength(MAX_LABEL_LEN);
    expect(res).not.toContain(TODOIST_LABEL_NAME);
  });

  it('builds description with chat info, reply info, message link, and 16383 cap', () => {
    expect(buildMessageLink(-1001234567890, 42)).toBe('https://t.me/c/1234567890/42');
    expect(buildMessageLink(-555, 7)).toBe('https://t.me/c/555/7');

    const cmdMsg = fakeMessage({ id: 42, chatId: -1001234567890, text: '.todo test' });
    const replyMsg = fakeMessage({
      id: 40,
      chatId: -1001234567890,
      text: 'Original bug report',
      senderId: 777,
      senderFirstName: 'Bob',
      senderUsername: 'bob_dev',
    });

    const desc = buildDescription(cmdMsg, replyMsg, 'Extra note', new Date('2026-01-02T03:04:05Z'));
    expect(desc).toContain('Extra note');
    expect(desc).toContain('Chat [Task originates from] : Test Chat #-1001234567890');
    expect(desc).toContain('Message [Task cmd message] : [Message #42](https://t.me/c/1234567890/42)');
    expect(desc).toContain('[Message #40](https://t.me/c/1234567890/40)');
    expect(desc).toContain('Sender: Bob #777 @bob_dev');
    expect(desc).toContain('Original bug report');
    expect(desc).toContain('Task added on : 2026-01-02 03:04:05 UTC');

    const hugeReply = fakeMessage({ id: 41, chatId: -1001234567890, text: 'x'.repeat(20000) });
    const capped = buildDescription(cmdMsg, hugeReply, null, new Date('2026-01-02T03:04:05Z'));
    expect(capped.length).toBeLessThanOrEqual(MAX_TASK_DESCRIPTION_LEN);
    expect(capped).toContain('... (truncated)');
  });

  it('formats due lines with tg-time, past due, recurring, and timezone offset', () => {
    const nowMs = Date.parse('2026-05-10T12:00:00Z');

    const pastDate = formatDueLine({ due: { date: '2026-05-09', is_recurring: false } }, nowMs);
    expect(pastDate).toContain('Past Due 💔 🗓 <tg-time');
    expect(pastDate).toContain('format="d"');

    const futureRecurring = formatDueLine(
      { due: { date: '2026-05-12T15:30:00', timezone: 'Asia/Tokyo', is_recurring: true } },
      nowMs,
    );
    expect(futureRecurring).not.toContain('Past Due');
    expect(futureRecurring).toContain('🔁 <tg-time');
    expect(futureRecurring).toContain('format="dt"');
    expect(futureRecurring).toContain('UTC+09:00');
  });

  it('sorts active tasks by priority desc then order asc and renders paginated HTML <= 3500 chars', () => {
    const tasks: TodoistTask[] = [
      { id: '1', content: 'Completed', priority: 4, order: 1, is_completed: true },
      { id: '2', content: 'Low first', priority: 1, child_order: 1 },
      { id: '3', content: 'Urgent second', priority: 4, child_order: 2 },
      {
        id: '4',
        content: 'Urgent first',
        priority: 4,
        child_order: 1,
        labels: [TODOIST_LABEL_NAME, 'backend'],
        description:
          'Message [Task cmd message] : [Message #10](https://t.me/c/1234567890/10) extra details',
      },
    ];

    const sorted = sortActiveTasks(tasks);
    expect(sorted.map((t) => t.id)).toEqual(['4', '3', '2']);

    const rendered = renderTodoList(sorted, 1, '.');
    expect(rendered).toContain('📋 <b>Todoist · From Telegram</b>');
    expect(rendered).toContain('<b>1.</b> Urgent first [<a href="https://t.me/c/1234567890/10">Go to msg</a>]');
    expect(rendered).toContain('⚡ p1');
    expect(rendered).toContain('🏷 backend');
    expect(rendered).not.toContain(TODOIST_LABEL_NAME);
    expect(rendered).not.toContain('⚡ p4');

    // Oversized page capped at 3500 chars
    const bigTasks: TodoistTask[] = Array.from({ length: 10 }, (_, i) => ({
      id: String(i),
      content: `Task ${i} ${'a'.repeat(190)}`,
      description: 'b'.repeat(200),
      priority: 4,
      labels: ['alpha', 'beta', 'gamma'],
    }));
    const bigRendered = renderTodoList(bigTasks, 1, '.');
    expect(bigRendered.length).toBeLessThanOrEqual(MAX_LIST_TEXT);
  });
});

describe('todoist command handler (mocked Todoist API v1 fetch)', () => {
  const todoHandler = todoistPlugin.commands[0].handler;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetTodoistState();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    todoistPlugin.onDisable?.();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function setupStandardApiMocks(opts?: {
    existingSection?: boolean;
    existingTasks?: TodoistTask[];
    failAddTask?: boolean;
    duplicateLabelOnce?: boolean;
  }) {
    const createdLabels: Array<Record<string, unknown>> = [];
    const createdTasks: Array<Record<string, unknown>> = [];
    let dupThrown = false;
    const labels = [{ id: 'l-existing', name: 'Existing' }];

    fetchMock.mockImplementation(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;

      // Verify Bearer token header
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer tok-123');

      if (method === 'GET' && url.pathname === '/api/v1/projects') {
        if (!url.searchParams.get('cursor')) {
          return jsonResponse({
            results: [{ id: 'p-work', name: 'Work', inbox_project: false }],
            next_cursor: 'cur-p2',
          });
        }
        return jsonResponse({
          results: [{ id: 'p-inbox', name: 'Inbox', inbox_project: true }],
          next_cursor: null,
        });
      }

      if (method === 'GET' && url.pathname === '/api/v1/sections') {
        return jsonResponse({
          results: opts?.existingSection
            ? [{ id: 'sec-1', name: TODOIST_SECTION_NAME, project_id: 'p-inbox' }]
            : [],
          next_cursor: null,
        });
      }

      if (method === 'POST' && url.pathname === '/api/v1/sections') {
        return jsonResponse({ id: 'sec-created', name: body.name, project_id: body.project_id });
      }

      if (method === 'GET' && url.pathname === '/api/v1/labels') {
        return jsonResponse({ results: [...labels], next_cursor: null });
      }

      if (method === 'POST' && url.pathname === '/api/v1/labels') {
        if (opts?.duplicateLabelOnce && !dupThrown && body.name === TODOIST_LABEL_NAME) {
          dupThrown = true;
          labels.push({ id: 'l-main', name: TODOIST_LABEL_NAME });
          return jsonResponse(
            { error_tag: 'LABEL_ALREADY_EXISTS', error_code: 54, error_extra: { retry_after: 0 } },
            400,
          );
        }
        const created = { id: `l-${labels.length + 1}`, ...body };
        labels.push({ id: created.id, name: created.name });
        createdLabels.push(body);
        return jsonResponse(created);
      }

      if (method === 'GET' && url.pathname === '/api/v1/tasks') {
        const all = opts?.existingTasks ?? [];
        if (!url.searchParams.get('cursor') && all.length > 1) {
          return jsonResponse({ results: all.slice(0, 1), next_cursor: 'cur-t2' });
        }
        return jsonResponse({
          results: url.searchParams.get('cursor') ? all.slice(1) : all,
          next_cursor: null,
        });
      }

      if (method === 'POST' && url.pathname === '/api/v1/tasks') {
        if (opts?.failAddTask) {
          return jsonResponse({ error: 'Server exploded' }, 500);
        }
        createdTasks.push(body);
        return jsonResponse({ id: 'task-1', ...body });
      }

      return jsonResponse({ error: `Unhandled ${method} ${url.pathname}` }, 404);
    });

    return { createdLabels, createdTasks };
  }

  it('shows usage on empty args and rejects titles > 500 chars with thumbs-down', async () => {
    const empty = mockContext({ trigger: 'todo', argsText: '', config: { todoistApiToken: 'tok-123' } });
    await todoHandler(empty.ctx);
    expect(empty.responses[0]).toContain('<b>Usage:</b>');
    expect(empty.raw.respond).toHaveBeenCalledWith(expect.any(String), { parseMode: 'html' });

    const tooLong = mockContext({
      trigger: 'todo',
      argsText: 'a'.repeat(501),
      config: { todoistApiToken: 'tok-123' },
    });
    await todoHandler(tooLong.ctx);
    expect(tooLong.responses[0]).toBe('title is more than 500 char');
    expect(tooLong.raw.react).toHaveBeenCalledWith('👎');
  });

  it('initializes Inbox + section + favorite blue labels, creates task with reply & reacts 👍', async () => {
    const { createdLabels, createdTasks } = setupStandardApiMocks({
      existingSection: false,
      duplicateLabelOnce: true,
    });

    const reply = fakeMessage({ id: 5, text: 'Check billing crash', senderId: 44, senderFirstName: 'Sam' });
    const m = mockContext({
      trigger: 'todo',
      argsText: 'Fix crash #desc |urgent bug| #tags |existing, NewTag| #p1 #due |tomorrow|',
      config: { todoistApiToken: 'tok-123' },
      reply,
    });

    await todoHandler(m.ctx);

    expect(createdTasks).toHaveLength(1);
    expect(createdTasks[0]).toMatchObject({
      content: 'Fix crash',
      section_id: 'sec-created',
      priority: 4,
      due_string: 'tomorrow',
      due_lang: 'en',
      labels: [TODOIST_LABEL_NAME, 'Existing', 'NewTag', 'TG 📩 Test Chat -1001234567890'],
    });
    expect(String(createdTasks[0].description)).toContain('urgent bug');
    expect(String(createdTasks[0].description)).toContain('Check billing crash');
    expect(createdLabels.some((l) => l.name === 'NewTag')).toBe(true);
    expect(
      createdLabels.some(
        (l) => l.name === 'TG 📩 Test Chat -1001234567890' && l.color === 'blue' && l.is_favorite === true,
      ),
    ).toBe(true);
    expect(m.raw.react).toHaveBeenCalledWith('👍');
  });

  it('deduplicates repeated deliveries for 10 minutes and resets cache on onDisable', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));

    const { createdTasks } = setupStandardApiMocks({ existingSection: true });
    const msg = fakeMessage({ id: 99, chatId: -1001234567890, text: '.todo Buy milk', isOutgoing: true });

    const run = async () => {
      const m = mockContext({
        trigger: 'todo',
        argsText: 'Buy milk',
        message: msg,
        config: { todoistApiToken: 'tok-123' },
      });
      await todoHandler(m.ctx);
      return m;
    };

    await run();
    expect(createdTasks).toHaveLength(1);
    const callsAfterFirst = fetchMock.mock.calls.length;

    // Duplicate within 10-min TTL -> no second POST /tasks
    await run();
    expect(createdTasks).toHaveLength(1);

    // Advance past 10-min TTL -> allowed again, AND project/section still cached (no GET /projects)
    vi.advanceTimersByTime(TODO_COMMAND_DEDUP_TTL_MS + 1000);
    await run();
    expect(createdTasks).toHaveLength(2);
    const projectCallsAfterCache = fetchMock.mock.calls
      .slice(callsAfterFirst)
      .filter(([u]) => String(u).includes('/projects'));
    expect(projectCallsAfterCache).toHaveLength(0);

    // onDisable resets cache -> next call re-fetches /projects
    todoistPlugin.onDisable?.();
    await run();
    expect(createdTasks).toHaveLength(3);
    const projectCallsAfterReset = fetchMock.mock.calls
      .slice(callsAfterFirst)
      .filter(([u]) => String(u).includes('/projects'));
    expect(projectCallsAfterReset.length).toBeGreaterThan(0);
  });

  it('lists paginated tasks, validates pages, and handles empty lists', async () => {
    const tasks: TodoistTask[] = Array.from({ length: 12 }, (_, i) => ({
      id: `t-${i + 1}`,
      content: `Task ${i + 1}`,
      priority: i === 0 ? 4 : 1,
      child_order: i + 1,
    }));
    setupStandardApiMocks({ existingSection: true, existingTasks: tasks });

    const page1 = mockContext({ trigger: 'todo', argsText: 'list', config: { todoistApiToken: 'tok-123' } });
    await todoHandler(page1.ctx);
    expect(page1.responses[0]).toContain('page 1/2 · 12 task(s)');
    expect(page1.responses[0]).toContain('<code>.todo list 2</code> ▶');

    const page2 = mockContext({ trigger: 'todo', argsText: 'list 2', config: { todoistApiToken: 'tok-123' } });
    await todoHandler(page2.ctx);
    expect(page2.responses[0]).toContain('page 2/2 · 12 task(s)');
    expect(page2.responses[0]).toContain('◀ <code>.todo list 1</code>');

    const outOfRange = mockContext({ trigger: 'todo', argsText: 'list 5', config: { todoistApiToken: 'tok-123' } });
    await todoHandler(outOfRange.ctx);
    expect(outOfRange.responses[0]).toContain('out of range (1–2)');

    const badArg = mockContext({ trigger: 'todo', argsText: 'list abc', config: { todoistApiToken: 'tok-123' } });
    await todoHandler(badArg.ctx);
    expect(badArg.responses[0]).toContain('Usage: <code>.todo list [page]</code>');
  });

  it('logs [TODOIST ERROR] to Saved Messages and falls back to Done/Failed when react fails', async () => {
    setupStandardApiMocks({ existingSection: true, failAddTask: true });

    const failCtx = mockContext({
      trigger: 'todo',
      argsText: 'Broken task',
      config: { todoistApiToken: 'tok-123' },
    });
    failCtx.raw.react.mockResolvedValueOnce(false);
    await todoHandler(failCtx.ctx);

    expect(failCtx.client.sendText).toHaveBeenCalledWith(
      'me',
      expect.stringContaining('[TODOIST ERROR]'),
      { parseMode: 'html' },
    );
    expect(failCtx.raw.react).toHaveBeenCalledWith('👎');
    expect(failCtx.responses).toContain('Failed');

    // Success reaction fallback -> "Done"
    setupStandardApiMocks({ existingSection: true, failAddTask: false });
    const okCtx = mockContext({
      trigger: 'todo',
      argsText: 'Working task',
      message: fakeMessage({ id: 201, text: '.todo Working task', isOutgoing: true }),
      config: { todoistApiToken: 'tok-123' },
    });
    okCtx.raw.react.mockResolvedValueOnce(false);
    await todoHandler(okCtx.ctx);
    expect(okCtx.raw.react).toHaveBeenCalledWith('👍');
    expect(okCtx.responses).toContain('Done');
  });
});
