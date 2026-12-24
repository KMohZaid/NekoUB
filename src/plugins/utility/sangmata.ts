import type { Message } from '@mtcute/core';
import type { Plugin, PluginContext } from '../../engine/types';
import {
  actorPrefix,
  errorMessage,
  escapeHtml,
  fullName,
  nextUtcMidnight,
  sleep,
  tgTime,
  userLink,
} from '../core/helpers';

const POLL_INTERVAL_MS = 2_000;
const RESPONSE_TIMEOUT_MS = 30_000;

export const SANGMATA_DONE_MARKERS = [
  'no records',
  'no data available',
  'used up your quota for today',
  'name history',
  'username history',
] as const;

export function isFinalSangmataText(text: string): boolean {
  const low = text.toLowerCase();
  return SANGMATA_DONE_MARKERS.some((marker) => low.includes(marker));
}

export function nextQuotaResetMarkup(now: Date = new Date()): string {
  return tgTime(nextUtcMidnight(now), 'dt', '00:00 UTC');
}

export function quotaResetMessage(text: string, now: Date = new Date()): string | null {
  if (!text.toLowerCase().includes('used up your quota for today')) return null;
  return `SangMata's daily lookup quota is used up. It resets at ${nextQuotaResetMarkup(now)}.`;
}

function replyUserId(reply: Message | null): number | null {
  if (!reply) return null;
  if (reply.sender && reply.sender.type === 'user' && !reply.sender.isBot) {
    return reply.sender.id;
  }
  return null;
}

async function resolveTarget(ctx: PluginContext, reply: Message | null): Promise<number | null> {
  const fromReply = replyUserId(reply);
  if (fromReply !== null) return fromReply;
  if (reply) return null;

  const ref = ctx.argsText.trim();
  if (!ref) return null;
  if (/^-?\d+$/.test(ref)) {
    const id = Number(ref);
    return Number.isSafeInteger(id) ? id : null;
  }

  try {
    const users = await ctx.client.getUsers([ref.replace(/^@/, '')]);
    const user = users[0];
    if (!user || user.isBot) return null;
    return user.id;
  } catch {
    return null;
  }
}

async function querySangmata(ctx: PluginContext, userId: number): Promise<string> {
  const bot = (ctx.config.sangmataBot || 'SangMata_BOT').replace(/^@/, '');
  ctx.log('INFO', `[SANGMATA] Sending lookup for user_id=${userId} to @${bot}`);

  const sent = await ctx.client.sendText(bot, String(userId), { parseMode: 'disabled' });
  let text = '';
  let seenIds: number[] = [];

  try {
    const deadline = Date.now() + RESPONSE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(POLL_INTERVAL_MS);
      const history = await ctx.client.getHistory(bot, { limit: 8 });
      const replies = history
        .filter((m) => m.id > sent.id && Boolean(m.text))
        .sort((a, b) => a.id - b.id);
      if (replies.length === 0) continue;

      seenIds = replies.map((m) => m.id);
      text = replies.map((m) => m.text).join('\n');
      if (isFinalSangmataText(text)) break;
    }
  } finally {
    await ctx.client.deleteMessages(bot, [sent.id, ...seenIds], true).catch(() => undefined);
  }

  return text;
}

export const sangmataPlugin: Plugin = {
  id: 'sangmata',
  displayName: 'SangMata',
  category: 'Utility',
  description: "Look up a user's past names and usernames via SangMata.",
  defaultEnabled: false,
  commands: [
    {
      trigger: 'sg',
      aliases: ['sangmata'],
      description: "Look up a user's past names and usernames.",
      usage: '{cmd} [user_id|@username] (or reply to a user)',
      examples: [
        { command: '{cmd} (reply to a user)', description: 'Look up replied user history.' },
        { command: '{cmd} @username', description: 'Look up history by username.' },
        { command: '{cmd} 12345678', description: 'Look up history by numeric user ID.' },
      ],
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        let statusMsg: Message | null = ctx.actorIsOwner ? ctx.message : null;
        const updateStatus = async (text: string) => {
          if (statusMsg) {
            try {
              await ctx.client.editMessage({
                chatId: ctx.chatId,
                message: statusMsg,
                text,
                parseMode: 'html',
              });
              return;
            } catch {
              // fall through
            }
          }
          const sent = await ctx.respond(text, { parseMode: 'html' });
          if (sent[0]) statusMsg = sent[0];
        };

        try {
          const sent = await ctx.respond(
            `🔎 Searching name history...\nDaily quota resets at ${nextQuotaResetMarkup()}.`,
            { parseMode: 'html' },
          );
          if (sent[0]) statusMsg = sent[0];
        } catch {
          const sent = await ctx.respond('🔎 Searching name history...', { parseMode: 'html' });
          if (sent[0]) statusMsg = sent[0];
        }

        const reply = await ctx.getReply();
        if (reply && replyUserId(reply) === null) {
          await updateStatus('SangMata lookup only works for users, not bots or chats.');
          return;
        }

        const userId = await resolveTarget(ctx, reply);
        if (userId === null) {
          const p = actorPrefix(ctx);
          await updateStatus(
            `Reply to a user's message, or use <code>${escapeHtml(p)}sg &lt;user_id|@username&gt;</code>.`,
          );
          return;
        }

        let targetName = '';
        try {
          const users = await ctx.client.getUsers([userId]);
          if (users[0]) {
            targetName = fullName(users[0].firstName, users[0].lastName);
          }
        } catch {
          // optional display name
        }

        let text: string;
        try {
          text = await querySangmata(ctx, userId);
        } catch (err) {
          ctx.log('ERROR', `[SANGMATA] Lookup failed: ${errorMessage(err)}`);
          const errName = err instanceof Error ? err.name : 'Error';
          await updateStatus(`SangMata lookup failed: ${escapeHtml(errName)}`);
          return;
        }

        if (!text.trim()) {
          await updateStatus('SangMata did not respond. Try again later.');
          return;
        }

        const quotaMsg = quotaResetMessage(text);
        if (quotaMsg) {
          await updateStatus(quotaMsg);
          return;
        }

        const low = text.toLowerCase();
        if (low.includes('no records') || low.includes('no data available')) {
          if (targetName) {
            await updateStatus(`No name history found for ${userLink(userId, targetName)}.`);
          } else {
            await updateStatus(`No name history found for <code>${userId}</code>.`);
          }
          return;
        }

        await updateStatus(
          `<b>SangMata — history for <code>${userId}</code></b>\n\n${escapeHtml(text)}`,
        );
      },
    },
  ],
};
