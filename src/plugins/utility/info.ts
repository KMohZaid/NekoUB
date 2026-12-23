import type { Chat, Peer, User } from '@mtcute/core';
import type { Plugin } from '../../engine/types';
import { errorMessage, escapeHtml, formatUtc, fullName, truncate } from '../core/helpers';

export function formatUserInfo(user: User): string {
  const name = fullName(user.firstName, user.lastName);
  const lines: string[] = [
    '<b>👤 User Information</b>',
    '',
    `<b>Name:</b> ${escapeHtml(name)}`,
    `<b>User ID:</b> <code>${user.id}</code>`,
  ];
  if (user.username) {
    lines.push(`<b>Username:</b> @${escapeHtml(user.username)}`);
  }
  lines.push(`<b>Is Bot:</b> ${user.isBot ? 'Yes' : 'No'}`);
  if (user.isVerified) {
    lines.push('<b>Verified:</b> ✅');
  }
  if (user.isPremium) {
    lines.push('<b>Premium:</b> ⭐');
  }
  if (user.dcId) {
    lines.push(`<b>DC ID:</b> ${user.dcId}`);
  }
  return lines.join('\n');
}

export function formatChatInfo(chat: Chat | Peer): string {
  const lines: string[] = [];

  if (chat.type === 'user') {
    lines.push('<b>💬 Private Chat</b>', '');
    lines.push(`<b>Title:</b> ${escapeHtml(chat.displayName || 'N/A')}`);
    lines.push(`<b>Chat ID:</b> <code>${chat.id}</code>`);
    if (chat.username) {
      lines.push(`<b>Username:</b> @${escapeHtml(chat.username)}`);
    }
    if (chat.dcId) {
      lines.push(`<b>DC ID:</b> ${chat.dcId}`);
    }
    return lines.join('\n');
  }

  switch (chat.chatType) {
    case 'group':
      lines.push('<b>👥 Group Chat</b>', '');
      break;
    case 'supergroup':
    case 'gigagroup':
      lines.push('<b>🏢 Supergroup</b>', '');
      break;
    case 'channel':
      lines.push('<b>📢 Channel</b>', '');
      break;
    default:
      lines.push('<b>💬 Chat</b>', '');
      break;
  }

  lines.push(`<b>Title:</b> ${escapeHtml(chat.title || 'N/A')}`);
  lines.push(`<b>Chat ID:</b> <code>${chat.id}</code>`);

  if (chat.username) {
    lines.push(`<b>Username:</b> @${escapeHtml(chat.username)}`);
  }
  if (chat.membersCount) {
    lines.push(`<b>Members:</b> ${chat.membersCount}`);
  }
  const maybeDesc = (chat as unknown as { description?: string | null }).description;
  if (maybeDesc) {
    lines.push(`<b>Description:</b> ${escapeHtml(truncate(maybeDesc, 103))}`);
  }
  const maybeDc = (chat as unknown as { dcId?: number | null }).dcId;
  if (maybeDc) {
    lines.push(`<b>DC ID:</b> ${maybeDc}`);
  }

  return lines.join('\n');
}

export const infoPlugin: Plugin = {
  id: 'info',
  displayName: 'Info',
  category: 'Utility',
  description: 'Show information about a chat, user, or replied message.',
  commands: [
    {
      trigger: 'info',
      description: 'Show information about the current chat or replied message sender.',
      usage: '{cmd} [reply to message]',
      examples: [
        { command: '{cmd}', description: 'Get current chat information.' },
        { command: '{cmd} (reply to a message)', description: 'Get sender & message information.' },
      ],
      sudo: true,
      share: true,
      grantable: true,
      async handler(ctx) {
        try {
          const reply = await ctx.getReply();

          if (reply) {
            if (reply.sender && reply.sender.type === 'user') {
              let fullUser: User = reply.sender;
              try {
                const fetched = await ctx.client.getUsers([reply.sender.id]);
                if (fetched[0]) fullUser = fetched[0];
              } catch {
                // use reply.sender fallback
              }

              const parts: string[] = [formatUserInfo(fullUser), '', '<b>📨 Message Info</b>'];
              parts.push(`<b>Message ID:</b> <code>${reply.id}</code>`);
              if (reply.date) {
                parts.push(`<b>Date:</b> ${escapeHtml(formatUtc(reply.date))}`);
              }
              if (reply.editDate) {
                parts.push(`<b>Edited:</b> ${escapeHtml(formatUtc(reply.editDate))}`);
              }

              const fwdChat = reply.forward?.fromChat?.() ?? null;
              if (fwdChat) {
                parts.push('', '<b>🔄 Forwarded From Chat:</b>');
                parts.push(`<b>Chat ID:</b> <code>${fwdChat.id}</code>`);
                const fwdTitle = fwdChat.type === 'chat' ? fwdChat.title : fwdChat.displayName;
                if (fwdTitle) {
                  parts.push(`<b>Chat Title:</b> ${escapeHtml(fwdTitle)}`);
                }
                if (fwdChat.username) {
                  parts.push(`<b>Username:</b> @${escapeHtml(fwdChat.username)}`);
                }
                const fwdType = fwdChat.type === 'chat' ? fwdChat.chatType.toUpperCase() : 'PRIVATE';
                parts.push(`<b>Type:</b> ${escapeHtml(fwdType)}`);
              }

              await ctx.respond(parts.join('\n'), { parseMode: 'html' });
            } else {
              await ctx.respond('❌ Could not get user information from replied message', {
                parseMode: 'html',
              });
            }
          } else {
            let targetPeer: Chat | Peer;
            try {
              targetPeer = await ctx.client.getChat(ctx.chatId);
            } catch {
              targetPeer = await ctx.client.getPeer(ctx.chatId);
            }
            await ctx.respond(formatChatInfo(targetPeer), { parseMode: 'html' });
          }

          ctx.log('INFO', 'Info command executed');
        } catch (err) {
          await ctx.respond(`❌ Error getting info:\n${escapeHtml(errorMessage(err))}`, {
            parseMode: 'html',
          });
          ctx.log('ERROR', `Error in info command: ${errorMessage(err)}`);
        }
      },
    },
  ],
};
