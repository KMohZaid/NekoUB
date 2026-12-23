import type { Message } from '@mtcute/core';
import type { Plugin } from '../../engine/types';
import { errorMessage, escapeHtml } from '../core/helpers';

interface MediaDescriptor {
  label: string;
  fileId: string;
  uniqueFileId: string;
}

function extractMediaDescriptor(msg: Message): MediaDescriptor | null {
  const media = msg.media;
  if (!media) return null;

  const withIds = media as {
    type?: string;
    fileId?: string;
    uniqueFileId?: string;
    fileUniqueId?: string;
    isRound?: boolean;
    isAnimation?: boolean;
  };

  const fileId = withIds.fileId;
  const uniqueFileId = withIds.uniqueFileId ?? withIds.fileUniqueId;
  if (!fileId && !uniqueFileId) return null;

  let label: string;
  switch (withIds.type) {
    case 'photo':
      label = 'Photo';
      break;
    case 'video':
      if (withIds.isRound) label = 'Video Note';
      else if (withIds.isAnimation) label = 'Animation';
      else label = 'Video';
      break;
    case 'document':
      label = 'Document';
      break;
    case 'audio':
      label = 'Audio';
      break;
    case 'voice':
      label = 'Voice';
      break;
    case 'sticker':
      label = 'Sticker';
      break;
    default:
      label = withIds.type
        ? withIds.type.charAt(0).toUpperCase() + withIds.type.slice(1)
        : 'Media';
      break;
  }

  return {
    label,
    fileId: fileId ?? 'N/A',
    uniqueFileId: uniqueFileId ?? 'N/A',
  };
}

export const idPlugin: Plugin = {
  id: 'id',
  displayName: 'ID',
  category: 'Utility',
  description: 'Show chat, user, and media identifiers.',
  commands: [
    {
      trigger: 'id',
      description: 'Show chat, user, forwarded chat, and media file IDs.',
      usage: '{cmd} [reply to message]',
      examples: [
        { command: '{cmd}', description: 'Show current chat ID.' },
        { command: '{cmd} (reply to media)', description: 'Show sender, message, and media IDs.' },
      ],
      sudo: true,
      share: true,
      grantable: true,
      async handler(ctx) {
        try {
          const output: string[] = [`<b>Chat ID:</b> <code>${ctx.chatId}</code>`];

          const reply = await ctx.getReply();
          if (reply) {
            if (reply.sender && reply.sender.type === 'user') {
              output.push(`<b>User ID:</b> <code>${reply.sender.id}</code>`);
              if (reply.sender.username) {
                output.push(`<b>Username:</b> @${escapeHtml(reply.sender.username)}`);
              }
              output.push(`<b>First Name:</b> ${escapeHtml(reply.sender.firstName)}`);
              if (reply.sender.lastName) {
                output.push(`<b>Last Name:</b> ${escapeHtml(reply.sender.lastName)}`);
              }
            }

            const fwdChat = reply.forward?.fromChat?.() ?? null;
            if (fwdChat) {
              output.push('\n<b>Forwarded From Chat:</b>');
              output.push(`<b>Chat ID:</b> <code>${fwdChat.id}</code>`);
              const fwdTitle =
                fwdChat.type === 'chat' ? fwdChat.title : fwdChat.displayName;
              if (fwdTitle) {
                output.push(`<b>Chat Title:</b> ${escapeHtml(fwdTitle)}`);
              }
              if (fwdChat.username) {
                output.push(`<b>Username:</b> @${escapeHtml(fwdChat.username)}`);
              }
            }

            const mediaInfo = extractMediaDescriptor(reply);
            if (mediaInfo) {
              output.push(`\n<b>${escapeHtml(mediaInfo.label)}:</b>`);
              output.push(`<b>File ID:</b> <code>${escapeHtml(mediaInfo.fileId)}</code>`);
              output.push(`<b>Unique ID:</b> <code>${escapeHtml(mediaInfo.uniqueFileId)}</code>`);
            }

            output.push(`\n<b>Message ID:</b> <code>${reply.id}</code>`);
          }

          await ctx.respond(output.join('\n'), { parseMode: 'html' });
          ctx.log('INFO', `Showed ID info for chat ${ctx.chatId}`);
        } catch (err) {
          await ctx.respond(`❌ Error getting IDs: ${escapeHtml(errorMessage(err))}`, {
            parseMode: 'html',
          });
          ctx.log('ERROR', `Error in id command: ${errorMessage(err)}`);
        }
      },
    },
  ],
};
