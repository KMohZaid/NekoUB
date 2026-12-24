import type { OptionDef, ParsedOptions, Plugin, PluginContext } from '../../engine/types';
import {
  actorPrefix,
  errorMessage,
  escapeHtml,
  isAbortError,
  sleep,
  truncate,
} from '../core/helpers';

export interface SpamRunArgs {
  count: number | null;
  delaySeconds: number;
  deleteAfterMs: number | null;
  replyMode: boolean;
  ignoreLimit: boolean;
  messageText: string | null;
}

interface ActiveSpamState {
  controller: AbortController;
  current: number;
  total: number;
  taskKey: string;
}

const activeSpams = new Map<number, ActiveSpamState>();
const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

/**
 * Parse a delay string (`10`, `10s`, `5m`, `1h`, `0.5s`) into seconds, or null if invalid.
 */
export function parseDelay(delay: string | number): number | null {
  if (typeof delay === 'number') {
    return Number.isFinite(delay) && delay >= 0 ? delay : null;
  }
  const match = String(delay).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)(s|m|h)?$/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = match[2] ?? 's';
  if (unit === 's') return value;
  if (unit === 'm') return value * 60;
  if (unit === 'h') return value * 3600;
  return null;
}

export const SPAM_OPTIONS: readonly OptionDef[] = [
  {
    name: 'count',
    short: 'c',
    long: 'count',
    aliases: ['-count'],
    type: 'int',
    description: 'Set how many messages to send; count can also be the first argument.',
  },
  {
    name: 'delay',
    short: 'd',
    long: 'delay',
    aliases: ['-delay'],
    type: 'string',
    description: 'Set the interval between messages, such as 10s, 5m, or 1h.',
  },
  {
    name: 'delete',
    long: 'delete',
    aliases: ['-del', 'del', '-delete'],
    action: 'store_true',
    description: 'Delete each sent message after 2.5 seconds.',
  },
  {
    name: 'reply',
    short: 'r',
    long: 'reply',
    aliases: ['-reply'],
    action: 'store_true',
    description: 'Send each repeated message as a reply to the replied-to message.',
  },
  {
    name: 'ignore_limit',
    long: 'ignore-limit',
    aliases: ['-ignore', 'ignore', '-nolimit', 'nolimit'],
    action: 'store_true',
    description: 'Bypass the configured maximum count. Use carefully.',
  },
];

export function resolveSpamArgs(options: ParsedOptions, defaultDelaySec: number): SpamRunArgs {
  let count = options.getNumber('count');
  const parts = [...options.positional];
  if (count === undefined && parts.length > 0 && /^\d+$/.test(parts[0])) {
    count = Number(parts.shift());
  }
  const rawDelay = options.getString('delay');
  const delaySeconds = rawDelay !== undefined ? parseDelay(rawDelay) : defaultDelaySec;
  if (delaySeconds === null) {
    throw new Error('Delay must be a number of seconds, minutes (m), or hours (h).');
  }
  const joined = parts.join(' ').trim();
  return {
    count: count ?? null,
    delaySeconds,
    deleteAfterMs: options.getBoolean('delete', false) ? 2_500 : null,
    replyMode: options.getBoolean('reply', false),
    ignoreLimit: options.getBoolean('ignore_limit', false),
    messageText: joined.length > 0 ? joined : null,
  };
}

function scheduleDelete(ctx: PluginContext, messageIds: number[], delayMs: number): void {
  if (messageIds.length === 0) return;
  const timer = setTimeout(() => {
    pendingTimers.delete(timer);
    ctx.client.deleteMessages(ctx.chatId, messageIds, true).catch(() => undefined);
  }, delayMs);
  pendingTimers.add(timer);
}

function stopChatSpam(chatId: number): boolean {
  const existing = activeSpams.get(chatId);
  if (!existing) return false;
  activeSpams.delete(chatId);
  existing.controller.abort();
  return true;
}

export function stopAllSpams(): number {
  const count = activeSpams.size;
  for (const state of activeSpams.values()) {
    state.controller.abort();
  }
  activeSpams.clear();
  for (const timer of pendingTimers) {
    clearTimeout(timer);
  }
  pendingTimers.clear();
  return count;
}

export const spamPlugin: Plugin = {
  id: 'spam',
  displayName: 'Spam',
  category: 'Fun / Spam',
  description: 'Send repeated messages with delay, auto-delete, and count controls.',
  defaultEnabled: false,
  locked: true,
  disabledReason(config) {
    return config.unlockedPlugins?.spam ? null : 'Locked — passphrase required to unlock';
  },
  onDisable() {
    stopAllSpams();
  },
  commands: [
    {
      trigger: 'spam',
      aliases: ['spam_stop', 'spam_help', 'spam_stat'],
      description:
        'Send text repeatedly, or reply to a message to copy it repeatedly. Use .spam_stop, .spam_stat, and .spam_help to manage runs.',
      usage: '{cmd} [flags] <count> <text> (or reply to a message)',
      options: [...SPAM_OPTIONS],
      examples: [
        { command: '{cmd} 10 Hello World', description: 'Send text 10 times with configured delay.' },
        { command: '{cmd} -d 5s 3 Hi', description: 'Send Hi 3 times, 5 seconds apart.' },
        { command: '{cmd} -del -c 5 Test', description: 'Send 5 messages and delete each after 2.5s.' },
        { command: '{cmd} -r 5 Hi', description: 'Reply 5 times to the replied message.' },
      ],
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        try {
          const cmd = ctx.trigger.toLowerCase();
          const p = escapeHtml(actorPrefix(ctx));

          if (cmd === 'spam_stat') {
            const state = activeSpams.get(ctx.chatId);
            const text = state
              ? `📊 Spam Progress: ${state.current}/${state.total}`
              : 'ℹ️ No active spam in this chat';
            const sent = await ctx.respond(text, { parseMode: 'html' });
            scheduleDelete(
              ctx,
              ctx.actorIsOwner ? [ctx.message.id] : sent.map((m) => m.id),
              3_000,
            );
            return;
          }

          if (cmd === 'spam_stop') {
            const stopped = stopChatSpam(ctx.chatId);
            const sent = await ctx.respond(
              stopped ? '✅ Spam stopped' : 'ℹ️ No active spam to stop',
              { parseMode: 'html' },
            );
            if (stopped) ctx.log('INFO', `Spam stopped in chat ${ctx.chatId}`);
            scheduleDelete(
              ctx,
              ctx.actorIsOwner ? [ctx.message.id] : sent.map((m) => m.id),
              2_000,
            );
            return;
          }

          if (cmd === 'spam_help') {
            const helpText = [
              '<b>📨 Spam Command Help</b>',
              '',
              '<b>Usage:</b>',
              `<code>${p}spam [flags] &lt;count&gt; &lt;text&gt;</code>`,
              `<code>${p}spam [flags]</code> (reply to message)`,
              '',
              '<b>Flags:</b>',
              '<code>-c, --count &lt;num&gt;</code> - Specify count',
              '<code>-d, --delay &lt;time&gt;</code> - Delay (10s, 5m, 1h)',
              '<code>-del, --delete</code> - Auto-delete after 2.5s',
              '<code>-r, --reply</code> - Reply to replied message',
              '<code>-ignore, --ignore-limit</code> - Bypass max count limit',
              '',
              '<b>Other Commands:</b>',
              `• <code>${p}spam_stop</code> - Stop active spam`,
              `• <code>${p}spam_stat</code> - Show spam progress`,
              `• <code>${p}spam_help</code> - Show this help`,
              '',
              `<b>Note:</b> Max count is <b>${ctx.config.maxSpamCount}</b> (use <code>-ignore</code> to bypass)`,
            ].join('\n');

            const sent = await ctx.respond(helpText, { parseMode: 'html' });
            scheduleDelete(
              ctx,
              ctx.actorIsOwner ? [ctx.message.id] : sent.map((m) => m.id),
              30_000,
            );
            return;
          }

          let parsed: SpamRunArgs;
          try {
            parsed = resolveSpamArgs(ctx.options, ctx.config.spamDelay);
          } catch (parseErr) {
            await ctx.respond(`❌ ${escapeHtml(errorMessage(parseErr))}`, { parseMode: 'html' });
            return;
          }

          if (parsed.count === null) {
            await ctx.respond('Error: No count provided', { parseMode: 'html' });
            return;
          }
          if (parsed.count < 1) {
            await ctx.respond('Error: Count must be at least 1', { parseMode: 'html' });
            return;
          }
          if (!parsed.ignoreLimit && parsed.count > ctx.config.maxSpamCount) {
            await ctx.respond(
              `Error: Maximum spam count is ${ctx.config.maxSpamCount}\nUse <code>-ignore</code> flag to bypass`,
              { parseMode: 'html' },
            );
            return;
          }

          const reply = await ctx.getReply();
          const copyMode = parsed.messageText === null;
          if (copyMode && !reply) {
            await ctx.respond('Error: No text provided and no message to reply to', {
              parseMode: 'html',
            });
            return;
          }

          if (ctx.actorIsOwner) {
            await ctx.delete().catch(() => undefined);
          }

          // Cancel any existing run in this chat
          stopChatSpam(ctx.chatId);

          const controller = new AbortController();
          const taskKey = `spam:${ctx.chatId}:${ctx.message.id}`;
          const state: ActiveSpamState = {
            controller,
            current: 0,
            total: parsed.count,
            taskKey,
          };
          activeSpams.set(ctx.chatId, state);

          ctx.engine.registerTask({
            key: taskKey,
            chatId: ctx.chatId,
            messageId: ctx.message.id,
            type: 'SPAM',
            label: copyMode
              ? `copy x${parsed.count}`
              : `${truncate(parsed.messageText!, 40)} x${parsed.count}`,
            startedAt: Date.now(),
            cancel: () => {
              if (activeSpams.get(ctx.chatId) === state) {
                activeSpams.delete(ctx.chatId);
              }
              controller.abort();
            },
          });

          const runLoop = async () => {
            try {
              for (let i = 0; i < parsed.count!; i++) {
                if (controller.signal.aborted || activeSpams.get(ctx.chatId) !== state) {
                  break;
                }
                const sent = copyMode
                  ? await ctx.client.copyMessage(ctx.chatId, ctx.chatId, reply!)
                  : parsed.replyMode && reply
                    ? await ctx.client.replyText(reply, parsed.messageText!, {
                        parseMode: 'disabled',
                      })
                    : await ctx.client.sendText(ctx.chatId, parsed.messageText!, {
                        parseMode: 'disabled',
                      });

                state.current = i + 1;

                if (parsed.deleteAfterMs !== null) {
                  scheduleDelete(ctx, [sent.id], parsed.deleteAfterMs);
                }

                if (i < parsed.count! - 1 && parsed.delaySeconds > 0) {
                  await sleep(parsed.delaySeconds * 1000, controller.signal);
                }
              }
              ctx.log('INFO', `Spam finished in chat ${ctx.chatId}: ${state.current}/${state.total}`);
            } catch (err) {
              if (!isAbortError(err)) {
                ctx.log('ERROR', `Error during spam loop: ${errorMessage(err)}`);
              }
            } finally {
              if (activeSpams.get(ctx.chatId) === state) {
                activeSpams.delete(ctx.chatId);
              }
              ctx.engine.unregisterTask(taskKey);
            }
          };

          void runLoop();
        } catch (err) {
          await ctx.respond(`Error in spam command: ${escapeHtml(errorMessage(err))}`, {
            parseMode: 'html',
          });
          ctx.log('ERROR', `Error in spam command: ${errorMessage(err)}`);
        }
      },
    },
  ],
};
