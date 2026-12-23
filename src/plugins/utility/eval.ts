import type { Message } from '@mtcute/core';
import type { Plugin, PluginContext } from '../../engine/types';
import type {
  INekoPythonBridge,
  PythonEvalContext,
  PythonEvalResult,
} from '../../native/types';
import { actorPrefix, errorMessage, escapeHtml, truncate } from '../core/helpers';

const activePythonTasks = new Map<string, INekoPythonBridge>();

function resolvePythonBridge(ctx: PluginContext): INekoPythonBridge | null {
  return ctx.native?.python ?? null;
}

function buildPythonContext(
  ctx: PluginContext,
  reply: Message | null,
): PythonEvalContext {
  const acc =
    (typeof ctx.engine.getSnapshot === 'function' ? ctx.engine.getSnapshot().account : null) ??
    ctx.config.accountProfile ??
    null;
  return {
    chatId: ctx.chatId,
    senderId: ctx.senderId,
    messageId: ctx.message.id,
    text: ctx.rawText,
    argsText: ctx.argsText,
    isOutgoing: Boolean(ctx.message.isOutgoing),
    reply: reply
      ? {
          id: reply.id,
          chatId: reply.chat.id,
          senderId: reply.sender?.id ?? null,
          text: reply.text ?? '',
        }
      : null,
    me: acc
      ? {
          id: acc.id,
          firstName: acc.firstName,
          lastName: acc.lastName,
          username: acc.username,
          displayName: acc.displayName,
        }
      : null,
  };
}

export function formatPythonEvalHtml(code: string, result: PythonEvalResult): string {
  if (result.killed) {
    return (
      `❌ <b>EVAL killed by user</b>\n\n` +
      `<b>Code:</b>\n<pre><code class="language-python">${escapeHtml(truncate(code, 500))}</code></pre>`
    );
  }

  const parts: string[] = [
    `<b>Code:</b>\n<pre><code class="language-python">${escapeHtml(truncate(code, 1000))}</code></pre>`,
  ];

  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();

  if (stdout) {
    parts.push(`<b>OUTPUT:</b>\n<pre>${escapeHtml(truncate(stdout, 2400))}</pre>`);
  }
  if (stderr) {
    parts.push(`<b>ERROR:</b>\n<pre>${escapeHtml(truncate(stderr, 2400))}</pre>`);
  }
  if (!stdout && !stderr) {
    parts.push('<i>Code executed successfully (no output)</i>');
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

export const evalPlugin: Plugin = {
  id: 'eval',
  displayName: 'Python Eval',
  category: 'Utility',
  description: 'Evaluate Python 3.12 code (sync & async) using the embedded Chaquopy engine.',
  async onDisable() {
    const entries = Array.from(activePythonTasks.entries());
    activePythonTasks.clear();
    await Promise.allSettled(entries.map(([taskId, py]) => py.kill(taskId)));
  },
  commands: [
    {
      trigger: 'eval',
      description: 'Evaluate Python code (sync or async) using Chaquopy and show output.',
      usage: '{cmd} <python code>',
      examples: [
        { command: '{cmd} print("hello")', description: 'Run a short Python statement.' },
        { command: '{cmd} sys.version', description: 'Inspect embedded Python version.' },
        { command: '{cmd} await asyncio.sleep(0.2); print("done")', description: 'Run async Python code.' },
      ],
      sudo: true,
      share: false,
      grantable: false,
      async handler(ctx) {
        const code = ctx.argsText.trim();
        if (!code) {
          const p = actorPrefix(ctx);
          await ctx.respond(`Usage: <code>${escapeHtml(p)}eval &lt;python code&gt;</code>`, {
            parseMode: 'html',
          });
          return;
        }

        const python = resolvePythonBridge(ctx);
        if (!python || !python.isAvailable) {
          await ctx.respond(
            '❌ Embedded Python (Chaquopy) is not available on this platform.',
            { parseMode: 'html' },
          );
          return;
        }

        let statusMsg: Message | null = ctx.actorIsOwner ? ctx.message : null;
        try {
          const sent = await ctx.respond(
            `Evaluating:\n<pre><code class="language-python">${escapeHtml(truncate(code, 1000))}</code></pre>`,
            { parseMode: 'html' },
          );
          if (sent[0]) statusMsg = sent[0];
        } catch (err) {
          ctx.log('WARNING', `Could not display eval status: ${errorMessage(err)}`);
        }

        const reply = await ctx.getReply().catch(() => null);
        const pyCtx = buildPythonContext(ctx, reply);
        const taskKey = `${ctx.chatId}:${ctx.message.id}`;
        let killedByUser = false;

        activePythonTasks.set(taskKey, python);
        ctx.engine.registerTask({
          key: taskKey,
          chatId: ctx.chatId,
          messageId: statusMsg?.id ?? ctx.message.id,
          type: 'EVAL',
          label: truncate(code.replace(/\s+/g, ' '), 80),
          startedAt: Date.now(),
          cancel: async () => {
            killedByUser = true;
            await python.kill(taskKey);
          },
        });

        try {
          const result = await python.eval(taskKey, code, pyCtx);
          const finalResult: PythonEvalResult = killedByUser
            ? { ...result, killed: true }
            : result;
          await editOrSendStatus(ctx, statusMsg, formatPythonEvalHtml(code, finalResult));
          ctx.log('INFO', `Evaluated Python code: ${truncate(code, 50)}`);
        } catch (err) {
          if (killedByUser) {
            await editOrSendStatus(
              ctx,
              statusMsg,
              `❌ <b>EVAL killed by user</b>\n\n` +
                `<b>Code:</b>\n<pre><code class="language-python">${escapeHtml(truncate(code, 500))}</code></pre>`,
            );
            ctx.log('INFO', 'Eval command was cancelled');
          } else {
            await editOrSendStatus(
              ctx,
              statusMsg,
              `<pre>${escapeHtml(`Error evaluating Python code:\n${errorMessage(err)}`)}</pre>`,
            );
            ctx.log('ERROR', `Error in eval command: ${errorMessage(err)}`);
          }
        } finally {
          activePythonTasks.delete(taskKey);
          ctx.engine.unregisterTask(taskKey);
        }
      },
    },
  ],
};
