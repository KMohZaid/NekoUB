import type { Plugin } from '../../engine/types';
import { escapeHtml, errorMessage, formatUptime } from './helpers';

const moduleStartedAt = Date.now();

function detectRuntime(): string {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.HermesInternal !== 'undefined') return 'React Native / Hermes';
  const proc = g.process as { versions?: { node?: string } } | undefined;
  if (proc?.versions?.node) return `Node.js ${proc.versions.node}`;
  return 'JavaScript (ES2022)';
}

function detectPlatform(): string {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.HermesInternal !== 'undefined') return 'Android';
  const proc = g.process as { platform?: string } | undefined;
  if (proc?.platform) return proc.platform;
  return 'Android';
}

export const alivePlugin: Plugin = {
  id: 'alive',
  displayName: 'Alive',
  category: 'Core',
  description: 'Show userbot status, uptime, plugins and system info.',
  commands: [
    {
      trigger: 'alive',
      description: 'Show userbot status, uptime, plugins and system info.',
      usage: '{cmd}',
      examples: [{ command: '{cmd}', description: 'Display NekoUB status card.' }],
      sudo: true,
      share: true,
      grantable: true,
      async handler(ctx) {
        try {
          const me = await ctx.client.getMe();
          const username = me.username ? `@${me.username}` : 'No username';
          const snapshot = ctx.engine.getSnapshot();
          const uptimeMs =
            snapshot.uptimeMs > 0
              ? snapshot.uptimeMs
              : snapshot.startedAt
                ? Math.max(0, Date.now() - snapshot.startedAt)
                : Math.max(0, Date.now() - moduleStartedAt);

          const clientName = ctx.config.clientName?.trim() || 'NekoUB';

          const header = [
            '╔═══════════════════╗',
            '║       NekoUB Userbot       ║',
            '╚═══════════════════╝',
          ].join('\n');

          const aliveMsg = [
            header,
            '',
            "<b>🐱 Nya~ I'm alive and ready!</b>",
            '',
            '<b>┌─ Owner Info ─┐</b>',
            `│ 👤 <b>Name:</b> ${escapeHtml(me.firstName)}`,
            `│ 🆔 <b>ID:</b> <code>${me.id}</code>`,
            `│ 📝 <b>Username:</b> ${escapeHtml(username)}`,
            '└───────────────┘',
            '',
            '<b>┌─ System Info ─┐</b>',
            `│ ⏰ <b>Uptime:</b> ${escapeHtml(formatUptime(uptimeMs))}`,
            `│ 🔌 <b>Plugins:</b> ${snapshot.loadedPluginCount}`,
            '│ 📚 <b>MTProto:</b> @mtcute/core',
            `│ ⚡ <b>Runtime:</b> ${escapeHtml(detectRuntime())}`,
            `│ 💻 <b>Platform:</b> ${escapeHtml(detectPlatform())}`,
            '└───────────────┘',
            '',
            `<b>✨ Prefix:</b> <code>${escapeHtml(ctx.config.cmdPrefix)}</code>`,
            `<b>💝 Made with love by ${escapeHtml(clientName)}</b>`,
          ].join('\n');

          await ctx.respond(aliveMsg, { parseMode: 'html' });
          ctx.log('INFO', 'Alive command executed');
        } catch (err) {
          const msg = `❌ Error in alive command:\n${escapeHtml(errorMessage(err))}`;
          await ctx.respond(msg, { parseMode: 'html' });
          ctx.log('ERROR', `Error in alive command: ${errorMessage(err)}`);
        }
      },
    },
  ],
};
