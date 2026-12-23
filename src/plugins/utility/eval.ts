import type { Message } from '@mtcute/core';
import type { Plugin, PluginContext } from '../../engine/types';
import {
  abortError,
  actorPrefix,
  errorMessage,
  escapeHtml,
  isAbortError,
  safeJson,
  sleep,
  truncate,
} from '../core/helpers';

const AsyncFunction: new (...args: string[]) => (...values: unknown[]) => Promise<unknown> =
  Object.getPrototypeOf(async function () {}).constructor;

const activeEvalControllers = new Set<AbortController>();

export interface EvalResult {
  stdout: string;
  stderr: string;
  returnValue: unknown;
  hasReturnValue: boolean;
}

function formatPrintArg(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  if (value === null || value === undefined || typeof value !== 'object') return String(value);
  return safeJson(value, 2);
}

/**
 * Evaluate JavaScript code asynchronously inside Hermes / V8 with captured output
 * and cooperative abort cancellation via `AbortSignal`.
 */
export async function evaluateJsCode(
  code: string,
  bindings: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<EvalResult> {
  if (signal?.aborted) {
    throw abortError('Eval aborted');
  }

  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];

  const print = (...args: unknown[]) => {
    stdoutLines.push(args.map(formatPrintArg).join(' '));
  };

  const capturedConsole = {
    log: (...args: unknown[]) => stdoutLines.push(args.map(formatPrintArg).join(' ')),
    info: (...args: unknown[]) => stdoutLines.push(args.map(formatPrintArg).join(' ')),
    debug: (...args: unknown[]) => stdoutLines.push(args.map(formatPrintArg).join(' ')),
    dir: (obj: unknown) => stdoutLines.push(formatPrintArg(obj)),
    warn: (...args: unknown[]) => stderrLines.push(args.map(formatPrintArg).join(' ')),
    error: (...args: unknown[]) => stderrLines.push(args.map(formatPrintArg).join(' ')),
  };

  const fullBindings: Record<string, unknown> = {
    ...bindings,
    print,
    console: capturedConsole,
    signal,
    sleep: (ms: number) => sleep(ms, signal),
  };

  const paramNames = Object.keys(fullBindings);
  const paramValues = paramNames.map((k) => fullBindings[k]);

  let fn: (...values: unknown[]) => Promise<unknown>;
  try {
    fn = new AsyncFunction(...paramNames, `return (\n${code}\n);`);
  } catch (err) {
    if (err instanceof SyntaxError) {
      fn = new AsyncFunction(...paramNames, code);
    } else {
      throw err;
    }
  }

  let abortCleanup: (() => void) | undefined;
  const runPromise = (async () => {
    try {
      const value = await fn(...paramValues);
      if (value !== undefined) {
        stdoutLines.push(formatPrintArg(value));
      }
      return { returnValue: value, hasReturnValue: value !== undefined };
    } catch (err) {
      if (isAbortError(err)) throw err;
      const trace = err instanceof Error ? err.stack || err.message : String(err);
      stderrLines.push(trace);
      return { returnValue: undefined, hasReturnValue: false };
    }
  })();

  let outcome: { returnValue: unknown; hasReturnValue: boolean };
  if (signal) {
    const abortPromise = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) {
        reject(abortError('Eval aborted'));
        return;
      }
      const onAbort = () => reject(abortError('Eval aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
      abortCleanup = () => signal.removeEventListener('abort', onAbort);
    });
    try {
      outcome = await Promise.race([runPromise, abortPromise]);
    } finally {
      abortCleanup?.();
    }
  } else {
    outcome = await runPromise;
  }

  return {
    stdout: stdoutLines.join('\n'),
    stderr: stderrLines.join('\n'),
    returnValue: outcome.returnValue,
    hasReturnValue: outcome.hasReturnValue,
  };
}

function formatEvalHtml(code: string, result: EvalResult): string {
  const parts: string[] = [
    `<b>Code:</b>\n<pre><code class="language-js">${escapeHtml(truncate(code, 1000))}</code></pre>`,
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
  displayName: 'Eval',
  category: 'Utility',
  description: 'Evaluate JavaScript code asynchronously inside the Hermes runtime.',
  onDisable() {
    for (const ctrl of activeEvalControllers) {
      ctrl.abort();
    }
    activeEvalControllers.clear();
  },
  commands: [
    {
      trigger: 'eval',
      description: 'Evaluate JavaScript code asynchronously and show output.',
      usage: '{cmd} <js code>',
      examples: [
        { command: '{cmd} print("hello")', description: 'Run a short JS statement.' },
        { command: '{cmd} await client.getMe()', description: 'Evaluate an async expression.' },
      ],
      sudo: true,
      share: false,
      grantable: false,
      async handler(ctx) {
        const code = ctx.argsText.trim();
        if (!code) {
          const p = actorPrefix(ctx);
          await ctx.respond(`Usage: <code>${escapeHtml(p)}eval &lt;js code&gt;</code>`, {
            parseMode: 'html',
          });
          return;
        }

        let statusMsg: Message | null = ctx.actorIsOwner ? ctx.message : null;
        try {
          const sent = await ctx.respond(
            `Evaluating:\n<pre><code class="language-js">${escapeHtml(truncate(code, 1000))}</code></pre>`,
            { parseMode: 'html' },
          );
          if (sent[0]) statusMsg = sent[0];
        } catch (err) {
          ctx.log('WARNING', `Could not display eval status: ${errorMessage(err)}`);
        }

        const reply = await ctx.getReply().catch(() => null);
        const controller = new AbortController();
        activeEvalControllers.add(controller);

        const taskKey = `${ctx.chatId}:${ctx.message.id}`;
        ctx.engine.registerTask({
          key: taskKey,
          chatId: ctx.chatId,
          messageId: statusMsg?.id ?? ctx.message.id,
          type: 'EVAL',
          label: truncate(code.replace(/\s+/g, ' '), 80),
          startedAt: Date.now(),
          cancel: () => {
            controller.abort();
          },
        });

        try {
          const result = await evaluateJsCode(
            code,
            {
              ctx,
              client: ctx.client,
              app: ctx.client,
              msg: ctx.message,
              message: ctx.message,
              reply,
              stores: ctx.engine.stores,
              config: ctx.config,
              engine: ctx.engine,
            },
            controller.signal,
          );

          await editOrSendStatus(ctx, statusMsg, formatEvalHtml(code, result));
          ctx.log('INFO', `Evaluated code: ${truncate(code, 50)}`);
        } catch (err) {
          if (isAbortError(err) || controller.signal.aborted) {
            const killedText =
              `❌ <b>EVAL killed by user</b>\n\n` +
              `<b>Code:</b>\n<pre><code class="language-js">${escapeHtml(truncate(code, 500))}</code></pre>`;
            await editOrSendStatus(ctx, statusMsg, killedText);
            ctx.log('INFO', 'Eval command was cancelled');
          } else {
            await editOrSendStatus(
              ctx,
              statusMsg,
              `<pre>${escapeHtml(`Error evaluating code:\n${errorMessage(err)}`)}</pre>`,
            );
            ctx.log('ERROR', `Error in eval command: ${errorMessage(err)}`);
          }
        } finally {
          activeEvalControllers.delete(controller);
          ctx.engine.unregisterTask(taskKey);
        }
      },
    },
  ],
};
