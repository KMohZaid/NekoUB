import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@mtcute/core';
import type {
  AutomationRule,
  AutomationsStore,
  MessageEventContext,
  NewAutomationRule,
  PluginHostContext,
} from '../../src/engine/types';
import { DEFAULT_NEKO_CONFIG } from '../../src/engine/types';
import {
  INITIAL_DELAY_MS,
  MAX_OUTPUT,
  MISSED_WINDOW,
  TICK_SECONDS,
  automessagesPlugin,
  consumeDuration,
  matchesRule,
  nextDailyRun,
  parseAutomation,
  parseClock,
  parseDuration,
  parseManagement,
  renderList,
  runSchedulerTick,
  tokenizer,
} from '../../src/plugins/productivity/automessages';
import { fakeMessage, mockContext } from './helpers/mock';

function createMemoryAutomationsStore(initial: AutomationRule[] = []): AutomationsStore {
  let rules: AutomationRule[] = [...initial];
  let seq = initial.reduce((m, r) => Math.max(m, r.id), 0);

  return {
    add: vi.fn(async (input: NewAutomationRule): Promise<AutomationRule> => {
      const rule: AutomationRule = {
        chatId: input.chatId,
        id: ++seq,
        kind: input.kind,
        matchText: input.matchText,
        output: input.output,
        flagTag: input.flagTag,
        flagReply: input.flagReply,
        flagExact: input.flagExact,
        enabled: input.enabled ?? true,
        intervalS: input.intervalS ?? null,
        delayS: input.delayS ?? null,
        atHhmm: input.atHhmm ?? null,
        nextRun: input.nextRun ?? null,
        lastFired: null,
        createdAt: Math.floor(Date.now() / 1000),
      };
      rules.push(rule);
      return rule;
    }),
    listForChat: vi.fn(async (chatId: number) => rules.filter((r) => r.chatId === chatId)),
    listActiveMessageRules: vi.fn(async (chatId: number) =>
      rules.filter(
        (r) =>
          r.chatId === chatId &&
          r.enabled &&
          (r.kind === 'keyword' || r.kind === 'reply' || r.kind === 'tag'),
      ),
    ),
    listDueScheduled: vi.fn(async (now: number) =>
      rules.filter(
        (r) =>
          r.enabled &&
          (r.kind === 'every' || r.kind === 'at' || r.kind === 'in') &&
          (r.nextRun === null || r.nextRun <= now),
      ),
    ),
    setEnabled: vi.fn(async (chatId: number, id: number, enabled: boolean) => {
      const found = rules.find((r) => r.chatId === chatId && r.id === id);
      if (!found) return false;
      found.enabled = enabled;
      return true;
    }),
    updateSchedule: vi.fn(async (chatId: number, id: number, nextRun: number | null, lastFired: number) => {
      const found = rules.find((r) => r.chatId === chatId && r.id === id);
      if (found) {
        found.nextRun = nextRun;
        found.lastFired = lastFired;
      }
    }),
    remove: vi.fn(async (chatId: number, id: number) => {
      const before = rules.length;
      rules = rules.filter((r) => !(r.chatId === chatId && r.id === id));
      return rules.length < before;
    }),
    clearChat: vi.fn(async (chatId: number) => {
      const count = rules.filter((r) => r.chatId === chatId).length;
      rules = rules.filter((r) => r.chatId !== chatId);
      return count;
    }),
  };
}

function makeRule(overrides: Partial<AutomationRule> = {}): AutomationRule {
  return {
    chatId: -1001234567890,
    id: 1,
    kind: 'keyword',
    matchText: 'hello',
    output: 'Hi there!',
    flagTag: false,
    flagReply: false,
    flagExact: false,
    enabled: true,
    intervalS: null,
    delayS: null,
    atHhmm: null,
    nextRun: null,
    lastFired: null,
    createdAt: 1700000000,
    ...overrides,
  };
}

function makeMessageEventContext(opts: {
  message: Message;
  store: AutomationsStore;
  selfId?: number;
  replyTo?: Message | null;
  sendTextImpl?: (...args: unknown[]) => Promise<unknown>;
  replyTextImpl?: (...args: unknown[]) => Promise<unknown>;
}) {
  const client = {
    selfId: opts.selfId ?? 999,
    sendText: vi.fn(opts.sendTextImpl ?? (async () => fakeMessage({ id: 500 }))),
    replyText: vi.fn(opts.replyTextImpl ?? (async () => fakeMessage({ id: 501 }))),
    getReplyTo: vi.fn(async () => opts.replyTo ?? null),
  };
  const log = vi.fn();
  const ctx = {
    client,
    botClient: null,
    engine: { stores: { automations: opts.store } },
    message: opts.message,
    chatId: opts.message.chat.id,
    senderId: opts.message.sender?.id ?? null,
    isOwner: opts.message.isOutgoing,
    config: DEFAULT_NEKO_CONFIG,
    native: {},
    send: vi.fn(async () => []),
    getReply: vi.fn(async () => opts.replyTo ?? null),
    log,
  } as unknown as MessageEventContext;

  return { ctx, client, log };
}

function makeHostContext(store: AutomationsStore) {
  const client = {
    selfId: 999,
    sendText: vi.fn(async () => fakeMessage({ id: 700 })),
    replyText: vi.fn(async () => fakeMessage({ id: 701 })),
  };
  const log = vi.fn();
  const host = {
    engine: { stores: { automations: store } },
    client,
    botClient: null,
    config: DEFAULT_NEKO_CONFIG,
    native: {},
    log,
  } as unknown as PluginHostContext;

  return { host, client, log };
}

describe('automessagesPlugin metadata', () => {
  it('exposes required id, category, command policy, and aliases', () => {
    expect(automessagesPlugin.id).toBe('automessages');
    expect(automessagesPlugin.category).toBe('Automations');
    expect(automessagesPlugin.commands).toHaveLength(1);
    const cmd = automessagesPlugin.commands[0];
    expect(cmd.trigger).toBe('am');
    expect(cmd.aliases).toEqual(['auto', 'automessage', 'automessages']);
    expect(cmd.sudo).toBe(true);
    expect(cmd.share).toBe(false);
    expect(cmd.grantable).toBe(true);
    expect(automessagesPlugin.messageListeners).toHaveLength(1);
  });
});

describe('automessages pure parsers', () => {
  it('tokenizes quotes, whitespace, and quoted trigger/flag literals', () => {
    expect(tokenizer('hello on "Hi there!"')).toEqual([
      { value: 'hello', quoted: false },
      { value: 'on', quoted: false },
      { value: 'Hi there!', quoted: true },
    ]);
    expect(tokenizer(`"look at me" '-tag' on 'say every day'`)).toEqual([
      { value: 'look at me', quoted: true },
      { value: '-tag', quoted: true },
      { value: 'on', quoted: false },
      { value: 'say every day', quoted: true },
    ]);
    expect(tokenizer('  "unclosed quote')).toEqual([
      { value: 'unclosed quote', quoted: true },
    ]);
    expect(tokenizer('')).toEqual([]);
  });

  it('parses single, compound, fractional, and spaced durations', () => {
    expect(parseDuration('30s')).toBe(30);
    expect(parseDuration('15m')).toBe(900);
    expect(parseDuration('1h')).toBe(3600);
    expect(parseDuration('2d')).toBe(172800);
    expect(parseDuration('1h30m')).toBe(5400);
    expect(parseDuration('1.5h')).toBe(5400);
    expect(parseDuration('30 minutes')).toBe(1800);
    expect(parseDuration('1 hour 30 mins')).toBe(5400);
    expect(parseDuration('0s')).toBeNull();
    expect(parseDuration('abc')).toBeNull();
    expect(parseDuration('1h extra')).toBeNull();

    expect(consumeDuration(['1h', '30m', 'Stand', 'up!'])).toEqual({
      seconds: 5400,
      rest: ['Stand', 'up!'],
    });
    expect(consumeDuration(['2', 'hours', 'Drink', 'water'])).toEqual({
      seconds: 7200,
      rest: ['Drink', 'water'],
    });
  });

  it('parses 24h and 12h clock formats and rejects invalid times', () => {
    expect(parseClock('09:00 Good morning')).toEqual({
      clock: [9, 0],
      rest: ['Good', 'morning'],
    });
    expect(parseClock(['23:59', 'Sleep'])).toEqual({
      clock: [23, 59],
      rest: ['Sleep'],
    });
    expect(parseClock(['9:00', 'am', 'Wake'])).toEqual({
      clock: [9, 0],
      rest: ['Wake'],
    });
    expect(parseClock(['9pm', 'Dinner'])).toEqual({
      clock: [21, 0],
      rest: ['Dinner'],
    });
    expect(parseClock('12am Midnight')).toEqual({
      clock: [0, 0],
      rest: ['Midnight'],
    });
    expect(parseClock('12:30pm Lunch')).toEqual({
      clock: [12, 30],
      rest: ['Lunch'],
    });
    expect(parseClock('24:00 nope').clock).toBeNull();
    expect(parseClock('13pm nope').clock).toBeNull();
    expect(parseClock('0am nope').clock).toBeNull();
    expect(parseClock('9:60 nope').clock).toBeNull();
    expect(parseClock('notatime').clock).toBeNull();
    expect(parseClock([]).clock).toBeNull();
  });

  it('computes nextDailyRun for future time today vs passed time tomorrow', () => {
    const base = new Date(2026, 4, 10, 8, 30, 0, 0); // 08:30 local
    const nowTs = base.getTime() / 1000;

    const laterToday = nextDailyRun(9, 0, nowTs);
    const laterDate = new Date(laterToday * 1000);
    expect(laterDate.getDate()).toBe(10);
    expect(laterDate.getHours()).toBe(9);
    expect(laterDate.getMinutes()).toBe(0);

    const passedToday = nextDailyRun(8, 30, nowTs);
    const tomorrowDate = new Date(passedToday * 1000);
    expect(tomorrowDate.getDate()).toBe(11);
    expect(tomorrowDate.getHours()).toBe(8);
    expect(tomorrowDate.getMinutes()).toBe(30);
  });

  it('evaluates matchesRule for keyword, reply, tag, exact, and disabled rules', () => {
    const kw = makeRule({ kind: 'keyword', matchText: 'hello', flagExact: false });
    expect(matchesRule(kw, { text: 'say HELLO world', repliedToMe: false, mentioned: false })).toBe(true);
    expect(matchesRule(kw, { text: 'shellshock', repliedToMe: false, mentioned: false })).toBe(false);
    expect(matchesRule({ ...kw, enabled: false }, { text: 'hello', repliedToMe: false, mentioned: false })).toBe(false);

    const exact = makeRule({ kind: 'keyword', matchText: 'hi', flagExact: true });
    expect(matchesRule(exact, { text: 'hi there', repliedToMe: false, mentioned: false })).toBe(true);
    expect(matchesRule(exact, { text: 'this is nice', repliedToMe: false, mentioned: false })).toBe(false);

    const exactSlash = makeRule({ kind: 'tag', matchText: '/ft', flagExact: true });
    expect(matchesRule(exactSlash, { text: 'run /ft now', repliedToMe: false, mentioned: true })).toBe(true);
    expect(matchesRule(exactSlash, { text: 'abc/ft', repliedToMe: false, mentioned: true })).toBe(false);
    expect(matchesRule(exactSlash, { text: 'run /ft now', repliedToMe: false, mentioned: false })).toBe(false);

    const replyAny = makeRule({ kind: 'reply', matchText: '' });
    expect(matchesRule(replyAny, { text: 'anything', repliedToMe: true, mentioned: false })).toBe(true);
    expect(matchesRule(replyAny, { text: 'anything', repliedToMe: false, mentioned: true })).toBe(false);

    const tagMatch = makeRule({ kind: 'tag', matchText: 'ping' });
    expect(matchesRule(tagMatch, { text: 'ping!', repliedToMe: true, mentioned: false })).toBe(true);
    expect(matchesRule(tagMatch, { text: 'ping!', repliedToMe: false, mentioned: true })).toBe(true);
    expect(matchesRule(tagMatch, { text: 'pong!', repliedToMe: true, mentioned: true })).toBe(false);

    const scheduled = makeRule({ kind: 'every', matchText: '' });
    expect(matchesRule(scheduled, { text: 'hello', repliedToMe: true, mentioned: true })).toBe(false);
  });

  it('parses full automation grammar with flags, quoting, mention alias, and 4000-char cap', () => {
    const kw = parseAutomation('-exact "look at me" on Hello -tag -reply');
    expect(kw.error).toBeNull();
    expect(kw.rule).toMatchObject({
      kind: 'keyword',
      matchText: 'look at me',
      output: 'Hello',
      flagTag: true,
      flagReply: true,
      flagExact: true,
    });

    const notag = parseAutomation('-tag /ft mention /plant abc -notag');
    expect(notag.error).toBeNull();
    expect(notag.rule).toMatchObject({
      kind: 'tag',
      matchText: '/ft',
      output: '/plant abc',
      flagTag: false,
    });

    const now = 1_700_000_000;
    const every = parseAutomation('every 1h 30m Drink water', { nowUnixSeconds: now });
    expect(every.error).toBeNull();
    expect(every.rule).toMatchObject({
      kind: 'every',
      intervalS: 5400,
      nextRun: now + 5400,
      output: 'Drink water',
    });

    const inOnce = parseAutomation('in 10m On my way', { nowUnixSeconds: now });
    expect(inOnce.error).toBeNull();
    expect(inOnce.rule).toMatchObject({
      kind: 'in',
      delayS: 600,
      nextRun: now + 600,
      output: 'On my way',
    });

    const atRule = parseAutomation('at 9:05 pm Goodnight', { nowUnixSeconds: now });
    expect(atRule.error).toBeNull();
    expect(atRule.rule?.atHhmm).toBe('21:05');
    expect(atRule.rule?.output).toBe('Goodnight');

    const longOut = parseAutomation(`hi on ${'x'.repeat(MAX_OUTPUT + 500)}`);
    expect(longOut.rule?.output.length).toBe(MAX_OUTPUT);

    expect(parseAutomation('no trigger here').error).toContain('trigger keyword');
    expect(parseAutomation('on missing match').error).toContain('keyword trigger needs a match');
    expect(parseAutomation('hello on').error).toContain('no output message');
    expect(parseAutomation('every badtime hi').error).toContain('invalid');
    expect(parseAutomation('at 99:99 hi').error).toContain('HH:MM');
  });

  it('parses management subcommands and does not hijack rule creation', () => {
    expect(parseManagement('list')).toEqual({ action: 'list' });
    expect(parseManagement('ls')).toEqual({ action: 'list' });
    expect(parseManagement('help')).toEqual({ action: 'help' });
    expect(parseManagement('?')).toEqual({ action: 'help' });
    expect(parseManagement('clear')).toEqual({ action: 'clear' });
    expect(parseManagement('clearall')).toEqual({ action: 'clear' });
    expect(parseManagement('del 3')).toEqual({ action: 'del', id: 3 });
    expect(parseManagement('rm 4')).toEqual({ action: 'del', id: 4 });
    expect(parseManagement('delete 5')).toEqual({ action: 'del', id: 5 });
    expect(parseManagement('remove 6')).toEqual({ action: 'del', id: 6 });
    expect(parseManagement('on 2')).toEqual({ action: 'on', id: 2 });
    expect(parseManagement('enable 2')).toEqual({ action: 'on', id: 2 });
    expect(parseManagement('off 2')).toEqual({ action: 'off', id: 2 });
    expect(parseManagement('disable 2')).toEqual({ action: 'off', id: 2 });
    expect(parseManagement('hello on hi')).toBeNull();
    expect(parseManagement('on something')).toBeNull();
  });
});

describe('automessages command handler', () => {
  const amHandler = automessagesPlugin.commands[0].handler;

  it('handles help, add, list, off, on, del, and clear with parseMode html', async () => {
    const store = createMemoryAutomationsStore();
    const run = async (argsText: string) => {
      const m = mockContext({ trigger: 'am', argsText });
      m.engine.stores.automations = store;
      await amHandler(m.ctx);
      return m;
    };

    const helpRes = await run('');
    expect(helpRes.responses[0]).toContain('<b>⏰ Automated messages</b>');
    expect(helpRes.raw.respond).toHaveBeenCalledWith(expect.any(String), { parseMode: 'html' });

    const addRes = await run('hello on Hi <user> -exact');
    expect(addRes.responses[0]).toContain('✅ Added automation <code>1</code>');
    expect(addRes.responses[0]).toContain('Hi &lt;user&gt;');

    const listRes = await run('list');
    expect(listRes.responses[0]).toContain('<b>⏰ Automations</b> (<code>1</code>)');
    expect(listRes.responses[0]).toContain('-exact');

    const offRes = await run('off 1');
    expect(offRes.responses[0]).toContain('⏸ Disabled automation <code>1</code>');

    const onRes = await run('enable 1');
    expect(onRes.responses[0]).toContain('▶️ Enabled automation <code>1</code>');

    const missDel = await run('del 99');
    expect(missDel.responses[0]).toContain('❓ No automation <code>99</code>');

    const delRes = await run('rm 1');
    expect(delRes.responses[0]).toContain('🗑 Deleted automation <code>1</code>');

    await run('every 1h Stretch');
    await run('in 5m Ping');
    const clearRes = await run('clearall');
    expect(clearRes.responses[0]).toContain('Removed <code>2</code> automation(s)');
  });

  it('renders scheduled next-run delta and disabled markers in renderList', () => {
    const now = 1_700_000_000;
    const html = renderList(
      [
        makeRule({ id: 2, kind: 'every', intervalS: 3600, nextRun: now + 125, output: 'Stretch' }),
        makeRule({ id: 1, enabled: false, kind: 'keyword', matchText: 'yo', output: 'sup' }),
      ],
      '.',
      now,
    );
    expect(html).toContain('⏸ <code>1.</code>');
    expect(html).toContain('(off)');
    expect(html).toContain('↳ next in 2m 5s');
  });
});

describe('automessages incoming message listener', () => {
  const listener = automessagesPlugin.messageListeners![0].handler;

  it('ignores outgoing, service, self, and bot messages', async () => {
    const store = createMemoryAutomationsStore([
      makeRule({ kind: 'keyword', matchText: 'hello', output: 'hi' }),
    ]);

    const outgoingMsg = fakeMessage({ text: 'hello', isOutgoing: true, senderId: 200 });
    const serviceMsg = Object.assign(fakeMessage({ text: 'hello', senderId: 200 }), { isService: true });
    const selfMsg = fakeMessage({ text: 'hello', isOutgoing: false, senderId: 999 });
    const botMsg = fakeMessage({ text: 'hello', isOutgoing: false, senderId: 300, isBot: true });

    for (const message of [outgoingMsg, serviceMsg, selfMsg, botMsg]) {
      const { ctx, client } = makeMessageEventContext({ message, store, selfId: 999 });
      await listener(ctx);
      expect(client.sendText).not.toHaveBeenCalled();
    }
  });

  it('matches reply rules via client.getReplyTo and tag rules via isMention', async () => {
    const store = createMemoryAutomationsStore([
      makeRule({ id: 1, kind: 'reply', matchText: 'boss', output: 'On it!', flagReply: true }),
      makeRule({ id: 2, kind: 'tag', matchText: '/ft', output: 'Tagged!', flagTag: true }),
    ]);

    // Reply to owner's outgoing message -> matches reply rule
    const incomingReply = fakeMessage({
      id: 42,
      text: 'hey boss',
      senderId: 222,
      senderFirstName: 'Bob <B>',
      replyToId: 10,
    });
    const ownerMsg = fakeMessage({ id: 10, isOutgoing: true, senderId: 999 });
    const env1 = makeMessageEventContext({ message: incomingReply, store, replyTo: ownerMsg });
    await listener(env1.ctx);
    expect(env1.client.getReplyTo).toHaveBeenCalledWith(incomingReply);
    expect(env1.client.replyText).toHaveBeenCalledWith(incomingReply, 'On it!', { parseMode: 'html' });

    // Reply to someone else -> does NOT fire
    const otherMsg = fakeMessage({ id: 11, isOutgoing: false, senderId: 333 });
    const env2 = makeMessageEventContext({ message: incomingReply, store, replyTo: otherMsg });
    await listener(env2.ctx);
    expect(env2.client.replyText).not.toHaveBeenCalled();

    // Mention (isMention = true) -> matches tag rule with HTML tag mention
    const mentionMsg = fakeMessage({
      id: 43,
      text: 'do /ft please',
      senderId: 222,
      senderFirstName: 'Bob <B>',
      isMention: true,
    });
    const env3 = makeMessageEventContext({ message: mentionMsg, store });
    await listener(env3.ctx);
    expect(env3.client.sendText).toHaveBeenCalledWith(
      mentionMsg.chat.id,
      '<a href="tg://user?id=222">Bob &lt;B&gt;</a> Tagged!',
      { parseMode: 'html' },
    );
  });

  it('falls back to plain text when HTML tagged send fails', async () => {
    const store = createMemoryAutomationsStore([
      makeRule({ id: 1, kind: 'keyword', matchText: 'ping', output: 'pong', flagTag: true }),
    ]);

    const msg = fakeMessage({
      id: 50,
      text: 'ping',
      senderId: 222,
      senderFirstName: 'Alice',
    });

    let callCount = 0;
    const { ctx, client } = makeMessageEventContext({
      message: msg,
      store,
      sendTextImpl: async () => {
        callCount += 1;
        if (callCount === 1) throw new Error('ENTITY_MENTION_USER_INVALID');
        return fakeMessage({ id: 500 });
      },
    });

    await listener(ctx);
    expect(client.sendText).toHaveBeenCalledTimes(2);
    expect(client.sendText).toHaveBeenNthCalledWith(
      1,
      msg.chat.id,
      '<a href="tg://user?id=222">Alice</a> pong',
      { parseMode: 'html' },
    );
    expect(client.sendText).toHaveBeenNthCalledWith(2, msg.chat.id, 'Alice pong', {
      parseMode: 'disabled',
    });
  });
});

describe('automessages scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-10T10:00:00Z'));
  });

  afterEach(() => {
    automessagesPlugin.onDisable?.();
    vi.useRealTimers();
  });

  it('runs every, at, and in triggers and enforces MISSED_WINDOW', async () => {
    const now = Date.now() / 1000;
    const store = createMemoryAutomationsStore([
      makeRule({
        id: 1,
        kind: 'every',
        intervalS: 300,
        nextRun: now - 5,
        output: 'Interval fire',
      }),
      makeRule({
        id: 2,
        kind: 'in',
        delayS: 60,
        nextRun: now - 1,
        output: 'One shot',
      }),
      makeRule({
        id: 3,
        kind: 'at',
        atHhmm: '09:00',
        nextRun: now - (MISSED_WINDOW + 120),
        output: 'Too late daily',
      }),
      makeRule({
        id: 4,
        kind: 'in',
        delayS: 60,
        nextRun: now - (MISSED_WINDOW + 60),
        output: 'Too late oneshot',
      }),
    ]);

    const { host, client } = makeHostContext(store);
    await runSchedulerTick(host, now);

    // Only rules 1 and 2 are within MISSED_WINDOW
    expect(client.sendText).toHaveBeenCalledTimes(2);
    expect(client.sendText).toHaveBeenCalledWith(-1001234567890, 'Interval fire', { parseMode: 'html' });
    expect(client.sendText).toHaveBeenCalledWith(-1001234567890, 'One shot', { parseMode: 'html' });

    // `every` rescheduled
    expect(store.updateSchedule).toHaveBeenCalledWith(-1001234567890, 1, now + 300, now);
    // `at` skipped send but still rescheduled
    expect(store.updateSchedule).toHaveBeenCalledWith(
      -1001234567890,
      3,
      expect.any(Number),
      now,
    );
    // Both `in` rules removed (even the overdue one)
    expect(store.remove).toHaveBeenCalledWith(-1001234567890, 2);
    expect(store.remove).toHaveBeenCalledWith(-1001234567890, 4);
  });

  it('starts after 3s delay, ticks every 10s, stops cleanly on onDisable, and re-enables cleanly', async () => {
    const store = createMemoryAutomationsStore([]);
    const { host } = makeHostContext(store);

    automessagesPlugin.onEnable?.(host);

    // Before 3s initial delay: no tick yet
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS - 100);
    expect(store.listDueScheduled).not.toHaveBeenCalled();

    // At 3s: first tick
    await vi.advanceTimersByTimeAsync(100);
    expect(store.listDueScheduled).toHaveBeenCalledTimes(1);

    // At +10s: second tick
    await vi.advanceTimersByTimeAsync(TICK_SECONDS * 1000);
    expect(store.listDueScheduled).toHaveBeenCalledTimes(2);

    // Disable (idempotent) -> no more ticks
    automessagesPlugin.onDisable?.();
    automessagesPlugin.onDisable?.();
    await vi.advanceTimersByTimeAsync(TICK_SECONDS * 3 * 1000);
    expect(store.listDueScheduled).toHaveBeenCalledTimes(2);

    // Re-enable -> ticks resume after 3s delay
    automessagesPlugin.onEnable?.(host);
    await vi.advanceTimersByTimeAsync(INITIAL_DELAY_MS);
    expect(store.listDueScheduled).toHaveBeenCalledTimes(3);
  });
});
