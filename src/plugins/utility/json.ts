import type { Message } from '@mtcute/core';
import type { Plugin } from '../../engine/types';
import { errorMessage, escapeHtml, safeJson } from '../core/helpers';

function buildMessageExportPayload(reply: Message): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: reply.id,
    chatId: reply.chat?.id ?? null,
    date: reply.date?.toISOString?.() ?? null,
    editDate: reply.editDate?.toISOString?.() ?? null,
    isOutgoing: reply.isOutgoing,
    isService: reply.isService,
    text: reply.text,
    sender: reply.sender
      ? {
          type: reply.sender.type,
          id: reply.sender.id,
          username: reply.sender.username ?? null,
          displayName: reply.sender.displayName ?? null,
        }
      : null,
    chat: reply.chat
      ? {
          type: reply.chat.type,
          id: reply.chat.id,
          displayName: reply.chat.displayName ?? null,
          username: reply.chat.username ?? null,
        }
      : null,
    replyToMessageId: reply.replyToMessage?.id ?? null,
    mediaType: reply.media?.type ?? null,
    raw: reply.raw ?? null,
  };
  return payload;
}

export const jsonPlugin: Plugin = {
  id: 'json',
  displayName: 'JSON Export',
  category: 'Utility',
  description: 'Export a replied message as a JSON file.',
  commands: [
    {
      trigger: 'json',
      description: 'Export a replied message as a formatted JSON document.',
      usage: '{cmd} (reply to a message)',
      examples: [{ command: '{cmd} (reply to a message)', description: 'Upload message JSON.' }],
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        try {
          const reply = await ctx.getReply();
          if (!reply) {
            await ctx.respond('❌ Reply to a message to export it as JSON', {
              parseMode: 'html',
            });
            return;
          }

          const jsonContent = safeJson(buildMessageExportPayload(reply), 4);
          const bytes = new TextEncoder().encode(jsonContent);
          const replyChatId = reply.chat?.id ?? ctx.chatId;

          await ctx.client.sendDocument(ctx.chatId, {
            file: bytes,
            fileName: `message_${replyChatId}_${reply.id}.json`,
            fileMime: 'application/json',
            caption:
              `📄 Message JSON Export\n` +
              `<b>Chat ID:</b> <code>${replyChatId}</code>\n` +
              `<b>Message ID:</b> <code>${reply.id}</code>`,
            parseMode: 'html',
            replyTo: ctx.actorIsOwner ? undefined : ctx.message,
          });

          if (ctx.actorIsOwner) {
            await ctx.delete().catch(() => undefined);
          }
          ctx.log('INFO', `Exported message ${reply.id} to JSON`);
        } catch (err) {
          await ctx.respond(`❌ Error exporting JSON: ${escapeHtml(errorMessage(err))}`, {
            parseMode: 'html',
          });
          ctx.log('ERROR', `Error in json command: ${errorMessage(err)}`);
        }
      },
    },
  ],
};
