import type { Message } from '@mtcute/core';
import type { Plugin } from '../../engine/types';
import { escapeHtml, errorMessage } from './helpers';

const pendingDeleteTimers = new Set<ReturnType<typeof setTimeout>>();

export const reloadPlugin: Plugin = {
  id: 'reload',
  displayName: 'Reload',
  category: 'Core',
  description: 'Hot-reload public plugins and configuration without restarting.',
  onDisable() {
    for (const timer of pendingDeleteTimers) {
      clearTimeout(timer);
    }
    pendingDeleteTimers.clear();
  },
  commands: [
    {
      trigger: 'reload',
      description: 'Hot-reload public plugins and configuration without restarting.',
      usage: '{cmd}',
      examples: [{ command: '{cmd}', description: 'Reload settings and all enabled plugins.' }],
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        let statusMsg: Message | null = ctx.actorIsOwner ? ctx.message : null;
        try {
          const sent = await ctx.respond('🔄 Reloading plugins...', { parseMode: 'html' });
          if (sent[0]) statusMsg = sent[0];

          const editStatus = async (text: string) => {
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
                // fall through to respond
              }
            }
            await ctx.respond(text, { parseMode: 'html' });
          };

          try {
            if (typeof ctx.engine.stores?.settings?.load === 'function') {
              await ctx.engine.stores.settings.load();
            }
            const { previous, current } = await ctx.engine.reloadPlugins();
            await editStatus(
              [
                '✅ <b>Plugins reloaded!</b>',
                `Previous: <code>${previous}</code> plugins`,
                `Current: <code>${current}</code> plugins`,
              ].join('\n'),
            );
            ctx.log('INFO', `Plugins reloaded (${previous} -> ${current})`);

            const toDelete = statusMsg ? statusMsg.id : ctx.message.id;
            const timer = setTimeout(() => {
              pendingDeleteTimers.delete(timer);
              ctx.client.deleteMessages(ctx.chatId, [toDelete], true).catch(() => undefined);
            }, 10_000);
            pendingDeleteTimers.add(timer);
          } catch (reloadErr) {
            await editStatus(
              `❌ <b>Error during reload:</b>\n<pre>${escapeHtml(errorMessage(reloadErr))}</pre>`,
            );
            ctx.log('ERROR', `Error in reloadPlugins: ${errorMessage(reloadErr)}`);
          }
        } catch (err) {
          await ctx.respond(
            `❌ <b>Error in reload command:</b>\n<pre>${escapeHtml(errorMessage(err))}</pre>`,
            { parseMode: 'html' },
          );
          ctx.log('ERROR', `Error in reload command: ${errorMessage(err)}`);
        }
      },
    },
  ],
};
