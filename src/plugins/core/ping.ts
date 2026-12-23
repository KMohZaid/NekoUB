import type { Plugin } from '../../engine/types';
import { escapeHtml, errorMessage } from './helpers';

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

export const pingPlugin: Plugin = {
  id: 'ping',
  displayName: 'Ping',
  category: 'Core',
  description: 'Check userbot latency.',
  commands: [
    {
      trigger: 'ping',
      description: 'Check userbot latency.',
      usage: '{cmd}',
      examples: [{ command: '{cmd}', description: 'Measure Telegram round-trip latency.' }],
      sudo: true,
      share: true,
      grantable: true,
      async handler(ctx) {
        try {
          const start = nowMs();
          const sent = await ctx.respond('🏓 Pong!', { parseMode: 'html' });
          const latencyMs = (nowMs() - start).toFixed(2);
          const result = `🏓 <b>Pong!</b>\n⚡ <b>Latency:</b> <code>${latencyMs}ms</code>`;

          if (ctx.actorIsOwner) {
            await ctx.edit(result, { parseMode: 'html' });
          } else if (sent[0]) {
            await ctx.client.editMessage({
              chatId: ctx.chatId,
              message: sent[0],
              text: result,
              parseMode: 'html',
            });
          } else {
            await ctx.send(result, { replyTo: ctx.message, parseMode: 'html' });
          }
          ctx.log('INFO', `Ping command executed - Latency: ${latencyMs}ms`);
        } catch (err) {
          const msg = `❌ Error in ping command: ${escapeHtml(errorMessage(err))}`;
          await ctx.respond(msg, { parseMode: 'html' });
          ctx.log('ERROR', `Error in ping command: ${errorMessage(err)}`);
        }
      },
    },
  ],
};
