import type { Message } from '@mtcute/core';
import type { Plugin, PluginContext } from '../../engine/types';
import type { INekoShellBridge, ShellExecResult } from '../../native/types';
import { actorPrefix, errorMessage, escapeHtml, truncate } from '../core/helpers';

const activeShellTasks = new Map<string, INekoShellBridge>();

function resolveShellBridge(ctx: PluginContext): INekoShellBridge | null {
  const fromNative = ctx.native?.shell;
  if (fromNative) return fromNative;
  const legacy = (ctx as unknown as { shell?: INekoShellBridge }).shell;
  return legacy ?? null;
}

export function formatExecHtml(command: string, result: ShellExecResult): string {
  if (result.killed) {
    return (
      `❌ <b>EXEC killed by user</b>\n\n` +
      `<b>Command:</b>\n<pre><code class="language-bash">${escapeHtml(truncate(command, 500))}</code></pre>`
    );
  }

  const parts: string[] = [
    `<b>Command:</b>\n<pre><code class="language-bash">${escapeHtml(truncate(command, 800))}</code></pre>`,
  ];

  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();

  if (stdout) {
    parts.push(`<b>STDOUT:</b>\n<pre>${escapeHtml(truncate(stdout, 2200))}</pre>`);
  }
  if (stderr) {
    parts.push(`<b>STDERR:</b>\n<pre>${escapeHtml(truncate(stderr, 1600))}</pre>`);
  }
  if (!stdout && !stderr) {
    parts.push('<i>Command executed successfully (no output)</i>');
  }

  const timedOutTag = result.timedOut ? ' (timed out)' : '';
  parts.push(`<b>Return Code:</b> <code>${result.exitCode}</code>${timedOutTag}`);

  if (
    /permission denied/i.test(stderr) &&
    (/\/storage\/|\/sdcard/i.test(command) || /\/storage\/|\/sdcard/i.test(stderr))
  ) {
    parts.push(
      '<i>Tip: Grant <b>All Files Access</b> in NekoUB → Settings → Optional Permissions to read/write shared storage.</i>',
    );
  }

  return truncate(parts.join('\n\n'), 4000);
}

async function editOrSendStatus(
  ctx: PluginContext,
  statusMsg: Message | null,
  text: string,
): Promise<void> {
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
  await ctx.respond(text, { parseMode: 'html' });
}

export const execPlugin: Plugin = {
  id: 'exec',
  displayName: 'Shell Exec',
  category: 'Utility',
  description: 'Run a shell command via /system/bin/sh and show stdout, stderr, and return code.',
  async onDisable() {
    const entries = Array.from(activeShellTasks.entries());
    activeShellTasks.clear();
    await Promise.allSettled(entries.map(([taskId, shell]) => shell.kill(taskId)));
  },
  commands: [
    {
      trigger: 'exec',
      description: 'Run a shell command and return stdout, stderr, and exit code.',
      usage: '{cmd} <shell command>',
      examples: [
        { command: '{cmd} uname -a', description: 'Print Android kernel information.' },
        { command: '{cmd} ls -la', description: 'List files in the app working directory.' },
      ],
      sudo: true,
      share: false,
      grantable: false,
      async handler(ctx) {
        if (!ctx.config.allowShellExec) {
          await ctx.respond('Shell execution is disabled in NekoUB Settings.', {
            parseMode: 'html',
          });
          return;
        }

        const command = ctx.argsText.trim();
        if (!command) {
          const p = actorPrefix(ctx);
          await ctx.respond(`Usage: <code>${escapeHtml(p)}exec &lt;command&gt;</code>`, {
            parseMode: 'html',
          });
          return;
        }

        const shell = resolveShellBridge(ctx);
        if (!shell || !shell.isAvailable) {
          await ctx.respond('❌ Shell execution is not available on this platform.', {
            parseMode: 'html',
          });
          return;
        }

        let statusMsg: Message | null = ctx.actorIsOwner ? ctx.message : null;
        try {
          const sent = await ctx.respond(
            `Executing: <code>${escapeHtml(truncate(command, 200))}</code>`,
            { parseMode: 'html' },
          );
          if (sent[0]) statusMsg = sent[0];
        } catch (err) {
          ctx.log('WARNING', `Could not display exec status: ${errorMessage(err)}`);
        }

        const taskKey = `${ctx.chatId}:${ctx.message.id}`;
        let killedByUser = false;

        activeShellTasks.set(taskKey, shell);
        ctx.engine.registerTask({
          key: taskKey,
          chatId: ctx.chatId,
          messageId: statusMsg?.id ?? ctx.message.id,
          type: 'EXEC',
          label: truncate(command.replace(/\s+/g, ' '), 80),
          startedAt: Date.now(),
          cancel: async () => {
            killedByUser = true;
            await shell.kill(taskKey);
          },
        });

        try {
          const result = await shell.exec(taskKey, command);
          const finalResult: ShellExecResult = killedByUser ? { ...result, killed: true } : result;
          await editOrSendStatus(ctx, statusMsg, formatExecHtml(command, finalResult));
          ctx.log('INFO', `Executed command: ${truncate(command, 80)}`);
        } catch (err) {
          if (killedByUser) {
            await editOrSendStatus(
              ctx,
              statusMsg,
              `❌ <b>EXEC killed by user</b>\n\n` +
                `<b>Command:</b>\n<pre><code class="language-bash">${escapeHtml(truncate(command, 500))}</code></pre>`,
            );
            ctx.log('INFO', 'Exec command was cancelled');
          } else {
            await editOrSendStatus(
              ctx,
              statusMsg,
              `<pre>${escapeHtml(`Error executing command:\n${errorMessage(err)}`)}</pre>`,
            );
            ctx.log('ERROR', `Error in exec command: ${errorMessage(err)}`);
          }
        } finally {
          activeShellTasks.delete(taskKey);
          ctx.engine.unregisterTask(taskKey);
        }
      },
    },
  ],
};
