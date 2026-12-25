import type { Message } from '@mtcute/core';
import type { INekoNativeBridge } from '../native/types';
import { splitHtmlMessage } from '../utils/html';
import { splitTextIntoChunks } from '../utils/text';
import { isChatRestricted } from './chat-restrictions';
import type {
  AccessRoute,
  INekoEngine,
  LogLevel,
  NekoClient,
  NekoConfig,
  ParsedOptions,
  ParseMode,
  PluginContext,
  SendOptions,
} from './types';

const TELEGRAM_TEXT_LIMIT = 4096;

export interface CreatePluginContextParams {
  client: NekoClient;
  botClient: NekoClient | null;
  engine: INekoEngine;
  message: Message;
  trigger: string;
  matchedPrefix: string;
  rawText: string;
  argsText: string;
  options: ParsedOptions;
  actorIsOwner: boolean;
  accessRoute: AccessRoute;
  config: NekoConfig;
  native: INekoNativeBridge;
  loggerName: string;
}

function splitForTelegram(text: string, parseMode: ParseMode, split: boolean): string[] {
  if (!split) {
    if (text.length > TELEGRAM_TEXT_LIMIT) {
      throw new Error(`Message exceeds Telegram's ${TELEGRAM_TEXT_LIMIT}-character text limit`);
    }
    return [text];
  }

  if (parseMode === 'html') {
    return splitHtmlMessage(text, TELEGRAM_TEXT_LIMIT);
  }
  return splitTextIntoChunks(text, TELEGRAM_TEXT_LIMIT);
}

export function createPluginContext(params: CreatePluginContextParams): PluginContext {
  const {
    client,
    botClient,
    engine,
    message,
    trigger,
    matchedPrefix,
    rawText,
    argsText,
    options,
    actorIsOwner,
    accessRoute,
    config,
    native,
    loggerName,
  } = params;

  const chatId = message.chat.id;
  const senderId = message.sender.id ?? null;

  const send = async (text: string, opts: SendOptions = {}): Promise<Message[]> => {
    const parseMode: ParseMode = opts.parseMode ?? config.parseMode ?? 'html';
    const shouldSplit = opts.split ?? true;
    const chunks = splitForTelegram(text, parseMode, shouldSplit);

    const sent: Message[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const replyTo = i === 0 ? opts.replyTo : undefined;
      const msg = await client.sendText(chatId, chunks[i], {
        replyTo,
        threadId: opts.threadId,
        parseMode,
        disableWebPreview: opts.disableWebPreview,
        silent: opts.silent,
        schedule: opts.schedule,
      });
      sent.push(msg);
    }
    return sent;
  };

  const edit = async (
    text: string,
    opts: SendOptions & { message?: Message | number } = {},
  ): Promise<Message> => {
    const parseMode: ParseMode = opts.parseMode ?? config.parseMode ?? 'html';
    const target = opts.message ?? message;
    return client.editMessage({
      chatId,
      message: target,
      text,
      parseMode,
      disableWebPreview: opts.disableWebPreview,
    });
  };

  const respond = async (text: string, opts: SendOptions = {}): Promise<Message[]> => {
    const parseMode: ParseMode = opts.parseMode ?? config.parseMode ?? 'html';
    const shouldSplit = opts.split ?? true;
    const chunks = splitForTelegram(text, parseMode, shouldSplit);

    if (actorIsOwner) {
      const results: Message[] = [];
      try {
        const edited = await edit(chunks[0], { ...opts, parseMode });
        results.push(edited);
      } catch {
        // Fallback to reply if message is no longer editable (e.g. media-only or deleted)
        const sentFirst = await client.sendText(chatId, chunks[0], {
          replyTo: opts.replyTo ?? message,
          threadId: opts.threadId,
          parseMode,
          disableWebPreview: opts.disableWebPreview,
          silent: opts.silent,
        });
        results.push(sentFirst);
      }

      for (let i = 1; i < chunks.length; i++) {
        const extra = await client.sendText(chatId, chunks[i], {
          threadId: opts.threadId,
          parseMode,
          disableWebPreview: opts.disableWebPreview,
          silent: opts.silent,
        });
        results.push(extra);
      }
      return results;
    }

    // Delegated users (sudo/share/grant) ALWAYS receive reply message(s)
    return send(text, {
      ...opts,
      parseMode,
      replyTo: opts.replyTo ?? message,
    });
  };

  const del = async (target?: Message | number | number[]): Promise<void> => {
    if (target === undefined) {
      if (!actorIsOwner) return;
      await client.deleteMessages(chatId, [message.id], true);
      return;
    }
    const ids = Array.isArray(target)
      ? target
      : [typeof target === 'number' ? target : target.id];
    if (ids.length > 0) {
      await client.deleteMessages(chatId, ids, true);
    }
  };

  const react = async (
    emoji: string | null,
    target?: Message | number,
  ): Promise<boolean> => {
    const msgId =
      target === undefined
        ? message.id
        : typeof target === 'number'
          ? target
          : target.id;
    try {
      await client.sendReaction(chatId, msgId, emoji);
      return true;
    } catch {
      return false;
    }
  };

  const reactOrSend = async (
    emoji: string,
    fallbackText: string,
    opts: SendOptions = {},
  ): Promise<void> => {
    const ok = await react(emoji);
    if (!ok) {
      await send(fallbackText, { replyTo: message, ...opts });
    }
  };

  const reactOrEdit = async (
    emoji: string,
    fallbackText: string,
    opts: SendOptions = {},
  ): Promise<void> => {
    const ok = await react(emoji);
    if (!ok) {
      await respond(fallbackText, opts);
    }
  };

  return {
    client,
    botClient,
    engine,
    message,
    chatId,
    senderId,
    trigger,
    matchedPrefix,
    rawText,
    argsText,
    options,
    actorIsOwner,
    accessRoute,
    isRestrictedChat: isChatRestricted(chatId, config),
    config,
    native,
    getConfig<K extends keyof NekoConfig>(key: K): NekoConfig[K] {
      return config[key];
    },
    send,
    edit,
    respond,
    delete: del,
    react,
    reactOrSend,
    reactOrEdit,
    getReply: () => client.getReplyTo(message),
    log(level: LogLevel, msg: string, meta?: Record<string, unknown>): void {
      engine.log(level, loggerName, msg, meta);
    },
  };
}
