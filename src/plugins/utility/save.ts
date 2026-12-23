import type { FileDownloadLocation, Message } from '@mtcute/core';
import type { Plugin, PluginContext } from '../../engine/types';
import { errorMessage, escapeHtml } from '../core/helpers';

const pendingDeleteTimers = new Set<ReturnType<typeof setTimeout>>();

async function fallbackReuploadToSaved(ctx: PluginContext, reply: Message): Promise<boolean> {
  const media = reply.media;
  if (!media) {
    if (reply.text) {
      await ctx.client.sendText('me', reply.text, { parseMode: 'disabled' });
      return true;
    }
    return false;
  }

  const downloadable = media as unknown as FileDownloadLocation & {
    fileName?: string | null;
    mimeType?: string | null;
    type?: string;
  };
  const bytes = await ctx.client.downloadAsBuffer(downloadable);
  const fileName =
    downloadable.fileName ||
    (downloadable.type === 'photo'
      ? `saved_${reply.id}.jpg`
      : downloadable.type === 'video'
        ? `saved_${reply.id}.mp4`
        : `saved_${reply.id}.bin`);

  await ctx.client.sendDocument('me', {
    file: bytes,
    fileName,
    fileMime: downloadable.mimeType ?? undefined,
    caption: reply.text || undefined,
    parseMode: 'disabled',
  });
  return true;
}

export const savePlugin: Plugin = {
  id: 'save',
  displayName: 'Save Message',
  category: 'Utility',
  description: 'Save a replied message to Saved Messages (forward or copy fallback).',
  onDisable() {
    for (const timer of pendingDeleteTimers) {
      clearTimeout(timer);
    }
    pendingDeleteTimers.clear();
  },
  commands: [
    {
      trigger: 'save',
      description: 'Forward or copy a replied message to Saved Messages.',
      usage: '{cmd} (reply to a message)',
      examples: [
        { command: '{cmd} (reply to a message)', description: 'Save message to Saved Messages.' },
      ],
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        try {
          const reply = await ctx.getReply();
          if (!reply) {
            await ctx.respond('❌ Please reply to a message to save it!', { parseMode: 'html' });
            return;
          }

          let saved = false;
          let methodUsed = '';

          try {
            await ctx.client.forwardMessages(ctx.chatId, 'me', [reply.id]);
            saved = true;
            methodUsed = 'forwarded';
            ctx.log('INFO', 'Message forwarded to Saved Messages');
          } catch (fwdErr) {
            ctx.log('WARNING', `Forward failed: ${errorMessage(fwdErr)}, trying copy...`);
            try {
              await ctx.client.copyMessage(ctx.chatId, 'me', reply);
              saved = true;
              methodUsed = 'copied';
              ctx.log('INFO', 'Message copied to Saved Messages');
            } catch (copyErr) {
              ctx.log('WARNING', `Copy failed: ${errorMessage(copyErr)}, trying download/re-upload...`);
              try {
                if (await fallbackReuploadToSaved(ctx, reply)) {
                  saved = true;
                  methodUsed = 'copied';
                  ctx.log('INFO', 'Message re-uploaded to Saved Messages');
                }
              } catch (reuploadErr) {
                ctx.log('ERROR', `Re-upload fallback failed: ${errorMessage(reuploadErr)}`);
              }
            }
          }

          if (saved) {
            const sent = await ctx.respond(
              `✅ Saved to Saved Messages (${escapeHtml(methodUsed)})!`,
              { parseMode: 'html' },
            );
            const idsToDelete = ctx.actorIsOwner
              ? [ctx.message.id]
              : sent.map((m) => m.id);
            if (idsToDelete.length > 0) {
              const timer = setTimeout(() => {
                pendingDeleteTimers.delete(timer);
                ctx.client.deleteMessages(ctx.chatId, idsToDelete, true).catch(() => undefined);
              }, 2_000);
              pendingDeleteTimers.add(timer);
            }
          } else {
            await ctx.respond(
              '❌ Something went wrong and save failed!\nTry manually copying the message.',
              { parseMode: 'html' },
            );
          }
        } catch (err) {
          await ctx.respond(`❌ Error saving message: ${escapeHtml(errorMessage(err))}`, {
            parseMode: 'html',
          });
          ctx.log('ERROR', `Error in save command: ${errorMessage(err)}`);
        }
      },
    },
  ],
};
