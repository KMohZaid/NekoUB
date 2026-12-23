/**
 * Lightweight test doubles for NekoUB plugin unit tests.
 * Plain objects cast to the frozen engine contracts — no network, no RN.
 */
import { vi } from 'vitest';
import type { Message } from '@mtcute/core';
import {
  DEFAULT_NEKO_CONFIG,
  type AccessRoute,
  type NekoConfig,
  type ParsedOptions,
  type PluginContext,
  type RunningTaskEntry,
} from '../../../src/engine/types';

export interface FakeMessageInit {
  id?: number;
  chatId?: number;
  text?: string;
  senderId?: number;
  senderFirstName?: string;
  senderUsername?: string | null;
  isOutgoing?: boolean;
  isBot?: boolean;
  replyToId?: number | null;
  media?: unknown;
  date?: Date;
  isMention?: boolean;
}

export function fakeMessage(init: FakeMessageInit = {}): Message {
  const chatId = init.chatId ?? -1001234567890;
  const sender = {
    type: 'user',
    id: init.senderId ?? 111,
    firstName: init.senderFirstName ?? 'Alice',
    lastName: null,
    username: init.senderUsername ?? null,
    displayName: init.senderFirstName ?? 'Alice',
    isBot: init.isBot ?? false,
    isSelf: init.isOutgoing ?? false,
  };
  return {
    id: init.id ?? 10,
    text: init.text ?? '',
    chat: { type: 'chat', id: chatId, title: 'Test Chat', displayName: 'Test Chat', username: null },
    sender,
    isOutgoing: init.isOutgoing ?? false,
    isService: false,
    isMention: init.isMention ?? false,
    isScheduled: false,
    media: init.media ?? null,
    date: init.date ?? new Date('2026-01-01T00:00:00Z'),
    editDate: null,
    forward: null,
    entities: [],
    replyToMessage: init.replyToId ? { id: init.replyToId } : null,
  } as unknown as Message;
}

export function parsedOptions(rawTail: string, values: Record<string, unknown> = {}): ParsedOptions {
  return {
    values,
    positional: [rawTail],
    rawTail,
    getString: (name, fallback) => (values[name] as string | undefined) ?? fallback,
    getNumber: (name, fallback) => (values[name] as number | undefined) ?? fallback,
    getBoolean: (name, fallback = false) => (values[name] as boolean | undefined) ?? fallback,
    getArray: <T,>(name: string) => ((values[name] as T[] | undefined) ?? []),
  };
}

export interface MockCtxInit {
  argsText?: string;
  trigger?: string;
  config?: Partial<NekoConfig>;
  actorIsOwner?: boolean;
  accessRoute?: AccessRoute;
  reply?: Message | null;
  message?: Message;
  selfId?: number;
  options?: ParsedOptions;
}

export function mockContext(init: MockCtxInit = {}) {
  const config: NekoConfig = { ...DEFAULT_NEKO_CONFIG, ...(init.config ?? {}) };
  const message = init.message ?? fakeMessage({ text: `.${init.trigger ?? 'cmd'} ${init.argsText ?? ''}`, isOutgoing: true });
  const tasks = new Map<string, RunningTaskEntry>();
  let nextId = 1000;
  const mkMsg = (text: string) => fakeMessage({ id: nextId++, text, chatId: message.chat.id, isOutgoing: true });

  const client = {
    selfId: init.selfId ?? 999,
    sendText: vi.fn(async (_chat: unknown, text: unknown) => mkMsg(String(text))),
    editMessage: vi.fn(async (p: { text?: unknown }) => mkMsg(String(p.text ?? ''))),
    deleteMessages: vi.fn(async () => undefined),
    getMe: vi.fn(async () => ({ id: init.selfId ?? 999, firstName: 'Owner', lastName: null, displayName: 'Owner', username: 'owner' })),
    getHistory: vi.fn(async () => [] as Message[]),
    getUsers: vi.fn(async () => []),
    getChat: vi.fn(),
    updateProfile: vi.fn(async () => ({})),
    forwardMessages: vi.fn(async () => []),
    copyMessage: vi.fn(async () => mkMsg('copy')),
  };

  const engine = {
    stores: {} as Record<string, unknown>,
    registerTask: vi.fn((e: RunningTaskEntry) => tasks.set(e.key, e)),
    unregisterTask: vi.fn((k: string) => tasks.delete(k)),
    listRunningTasks: vi.fn(() => [...tasks.values()]),
    killAllTasks: vi.fn(async () => {
      const all = [...tasks.values()];
      tasks.clear();
      for (const t of all) await t.cancel();
      return all;
    }),
    getAllCommands: vi.fn(() => []),
    resolveCanonicalCommand: vi.fn(() => null),
    getSnapshot: vi.fn(() => ({ account: null })),
    log: vi.fn(),
  };

  const responses: string[] = [];
  const ctx = {
    client,
    botClient: null,
    engine,
    message,
    chatId: message.chat.id,
    senderId: (message.sender as { id: number }).id,
    trigger: init.trigger ?? 'cmd',
    matchedPrefix: init.actorIsOwner === false ? ',' : '.',
    rawText: message.text,
    argsText: init.argsText ?? '',
    options: init.options ?? parsedOptions(init.argsText ?? ''),
    actorIsOwner: init.actorIsOwner ?? true,
    accessRoute: init.accessRoute ?? 'owner',
    config,
    native: {} as PluginContext['native'],
    getConfig: <K extends keyof NekoConfig>(k: K) => config[k],
    send: vi.fn(async (text: string) => {
      responses.push(text);
      return [mkMsg(text)];
    }),
    edit: vi.fn(async (text: string) => {
      responses.push(text);
      return mkMsg(text);
    }),
    respond: vi.fn(async (text: string) => {
      responses.push(text);
      return [mkMsg(text)];
    }),
    delete: vi.fn(async () => undefined),
    react: vi.fn(async () => true),
    reactOrSend: vi.fn(async () => undefined),
    reactOrEdit: vi.fn(async () => undefined),
    getReply: vi.fn(async () => init.reply ?? null),
    log: vi.fn(),
  };
  return { ctx: ctx as unknown as PluginContext, raw: ctx, client, engine, tasks, responses };
}
