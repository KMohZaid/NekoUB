import type { Plugin } from '../../engine/types';
import { errorMessage, escapeHtml } from '../core/helpers';

export const killPlugin: Plugin = {
  id: 'kill',
  displayName: 'Kill Tasks',
  category: 'Utility',
  description: 'Stop running eval/exec tasks, or stop the background userbot service.',
  commands: [
    {
      trigger: 'kill',
      description: 'Stop all running eval/exec tasks (or `.kill service` to stop the userbot service).',
      usage: '{cmd} [service|-s]',
      examples: [
        { command: '{cmd}', description: 'Kill all running .eval and .exec tasks.' },
        { command: '{cmd} service', description: 'Gracefully stop the background userbot service.' },
      ],
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        try {
          const arg = ctx.argsText.trim().toLowerCase();
          if (arg === 'service' || arg === '-s' || arg === '--service') {
            if (!ctx.actorIsOwner) {
              await ctx.respond('❌ Only the owner can stop the userbot service.', {
                parseMode: 'html',
              });
              return;
            }
            await ctx.respond('🛑 <b>Stopping NekoUB userbot service...</b>', {
              parseMode: 'html',
            });
            ctx.log('INFO', 'Service stop requested via .kill service');
            await ctx.engine.killAllTasks();
            if (ctx.native?.foregroundService?.isAvailable) {
              await ctx.native.foregroundService.stop().catch(() => undefined);
            }
            await ctx.engine.stop();
            return;
          }

          const running = ctx.engine.listRunningTasks();
          if (running.length === 0) {
            await ctx.respond('❌ No running tasks to kill', { parseMode: 'html' });
            return;
          }

          const killed = await ctx.engine.killAllTasks();
          const lines: string[] = [];

          for (const task of killed) {
            lines.push(
              `• <code>${escapeHtml(task.type.toLowerCase())}</code> in chat <code>${task.chatId}</code>`,
            );
            ctx.log('INFO', `Killed ${task.type} task in chat ${task.chatId}`);

            if (task.chatId !== ctx.chatId || task.messageId !== ctx.message.id) {
              ctx.client
                .editMessage({
                  chatId: task.chatId,
                  message: task.messageId,
                  text: `❌ <b>${escapeHtml(task.type.toUpperCase())} killed by user</b>`,
                  parseMode: 'html',
                })
                .catch(() => undefined);
            }
          }

          if (lines.length > 0) {
            await ctx.respond(
              `🔪 <b>Killed ${lines.length} task(s):</b>\n\n${lines.join('\n')}`,
              { parseMode: 'html' },
            );
          } else {
            await ctx.respond('ℹ️ All tasks were already completed', { parseMode: 'html' });
          }
        } catch (err) {
          await ctx.respond(`❌ Error killing tasks:\n${escapeHtml(errorMessage(err))}`, {
            parseMode: 'html',
          });
          ctx.log('ERROR', `Error in kill command: ${errorMessage(err)}`);
        }
      },
    },
  ],
};
