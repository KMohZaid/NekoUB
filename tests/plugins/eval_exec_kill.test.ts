import { describe, expect, it, vi } from 'vitest';
import type {
  INekoPythonBridge,
  INekoShellBridge,
  PythonEvalContext,
  PythonEvalResult,
} from '../../src/native/types';
import { evalPlugin, formatPythonEvalHtml } from '../../src/plugins/utility/eval';
import { execPlugin } from '../../src/plugins/utility/exec';
import { killPlugin } from '../../src/plugins/utility/kill';
import { mockContext } from './helpers/mock';

function createMockPythonBridge(
  handler?: (
    taskId: string,
    code: string,
    context?: PythonEvalContext,
  ) => Promise<PythonEvalResult>,
): INekoPythonBridge {
  return {
    isAvailable: true,
    getVersion: vi.fn(async () => 'Python 3.12.15 (aarch64)'),
    eval: vi.fn(
      handler ??
        (async (_taskId, code) => ({
          stdout: `ran: ${code}`,
          stderr: '',
          killed: false,
          durationMs: 7,
          pythonVersion: 'Python 3.12.15 (aarch64)',
        })),
    ),
    kill: vi.fn(async () => true),
    killAll: vi.fn(async () => 0),
  };
}

describe('eval plugin (Chaquopy Python)', () => {
  it('formats Python eval output with language-python code blocks', () => {
    const okHtml = formatPythonEvalHtml('2 + 3 * 4', {
      stdout: '14',
      stderr: '',
      killed: false,
      durationMs: 4,
    });
    expect(okHtml).toContain('<code class="language-python">2 + 3 * 4</code>');
    expect(okHtml).toContain('<b>OUTPUT:</b>\n<pre>14</pre>');

    const errHtml = formatPythonEvalHtml('1 / 0', {
      stdout: '',
      stderr: 'ZeroDivisionError: division by zero',
      killed: false,
      durationMs: 3,
    });
    expect(errHtml).toContain('<b>ERROR:</b>\n<pre>ZeroDivisionError: division by zero</pre>');

    const killedHtml = formatPythonEvalHtml('while True: pass', {
      stdout: '',
      stderr: '',
      killed: true,
      durationMs: 50,
    });
    expect(killedHtml).toContain('EVAL killed by user');
  });

  it('shows unavailable message when Chaquopy Python bridge is absent', async () => {
    const m = mockContext({ argsText: '1 + 1', trigger: 'eval' });
    m.raw.native = {} as never;

    await evalPlugin.commands[0].handler(m.ctx);
    expect(m.responses[0]).toContain('Embedded Python (Chaquopy) is not available');
  });

  it('executes Python code via native bridge and forwards Telegram context', async () => {
    const python = createMockPythonBridge(async (_taskId, _code, context) => ({
      stdout: `chat=${context?.chatId} args=${context?.argsText}`,
      stderr: '',
      killed: false,
      durationMs: 11,
    }));

    const m = mockContext({ argsText: 'print(chat_id)', trigger: 'eval' });
    m.raw.native = { python } as never;

    await evalPlugin.commands[0].handler(m.ctx);
    expect(python.eval).toHaveBeenCalledOnce();
    const lastEdit = String(m.client.editMessage.mock.calls.at(-1)?.[0]?.text);
    expect(lastEdit).toContain('language-python');
    expect(lastEdit).toContain('chat=-1001234567890');
    expect(lastEdit).toContain('args=print(chat_id)');
    expect(m.tasks.size).toBe(0);
  });

  it('supports cancelling an active Python eval via .kill', async () => {
    let resolveEval!: (res: PythonEvalResult) => void;
    const python = createMockPythonBridge(
      () =>
        new Promise<PythonEvalResult>((resolve) => {
          resolveEval = resolve;
        }),
    );
    python.kill = vi.fn(async () => {
      resolveEval({ stdout: '', stderr: '', killed: true, durationMs: 25 });
      return true;
    });

    const m = mockContext({ argsText: 'import time; time.sleep(60)', trigger: 'eval' });
    m.raw.native = { python } as never;

    const evalPromise = evalPlugin.commands[0].handler(m.ctx);

    await vi.waitFor(() => {
      expect(m.tasks.size).toBe(1);
    });

    const killCtx = mockContext({ trigger: 'kill' });
    killCtx.engine.listRunningTasks.mockImplementation(() => [...m.tasks.values()]);
    killCtx.engine.killAllTasks.mockImplementation(async () => {
      const list = [...m.tasks.values()];
      m.tasks.clear();
      for (const t of list) await t.cancel();
      return list;
    });

    await killPlugin.commands[0].handler(killCtx.ctx);
    await evalPromise;

    expect(python.kill).toHaveBeenCalledOnce();
    expect(killCtx.responses[0]).toContain('Killed 1 task(s)');
    const lastEdit = String(m.client.editMessage.mock.calls.at(-1)?.[0]?.text);
    expect(lastEdit).toContain('EVAL killed by user');
  });
});

describe('exec plugin & kill service', () => {
  it('enforces allowShellExec config guard', async () => {
    const m = mockContext({
      argsText: 'echo hi',
      trigger: 'exec',
      config: { allowShellExec: false },
    });
    await execPlugin.commands[0].handler(m.ctx);
    expect(m.responses[0]).toContain('disabled in NekoUB Settings');
  });

  it('executes shell command via native shell bridge and formats output', async () => {
    const shell: INekoShellBridge = {
      isAvailable: true,
      exec: vi.fn(async () => ({
        stdout: 'Linux android\n',
        stderr: '',
        exitCode: 0,
        killed: false,
        timedOut: false,
        durationMs: 12,
      })),
      kill: vi.fn(async () => true),
      killAll: vi.fn(async () => 0),
    };

    const m = mockContext({ argsText: 'uname -a', trigger: 'exec' });
    m.raw.native = { shell } as never;

    await execPlugin.commands[0].handler(m.ctx);
    expect(shell.exec).toHaveBeenCalledOnce();
    const lastEdit = String(m.client.editMessage.mock.calls.at(-1)?.[0]?.text);
    expect(lastEdit).toContain('Linux android');
    expect(lastEdit).toContain('Return Code:</b> <code>0</code>');
    expect(m.tasks.size).toBe(0);
  });

  it('appends All Files Access hint when .exec hits Permission denied on shared storage', async () => {
    const shell: INekoShellBridge = {
      isAvailable: true,
      exec: vi.fn(async () => ({
        stdout: '',
        stderr: 'cat: /storage/emulated/0/temp.py: Permission denied\n',
        exitCode: 1,
        killed: false,
        timedOut: false,
        durationMs: 8,
      })),
      kill: vi.fn(async () => true),
      killAll: vi.fn(async () => 0),
    };

    const m = mockContext({ argsText: 'cat /storage/emulated/0/temp.py', trigger: 'exec' });
    m.raw.native = { shell } as never;

    await execPlugin.commands[0].handler(m.ctx);
    const lastEdit = String(m.client.editMessage.mock.calls.at(-1)?.[0]?.text);
    expect(lastEdit).toContain('Permission denied');
    expect(lastEdit).toContain('Optional Permissions');
    expect(lastEdit).toContain('All Files Access');
  });

  it('blocks non-owners from .kill service and allows owner to stop engine + FGS', async () => {
    const nonOwner = mockContext({ argsText: 'service', trigger: 'kill', actorIsOwner: false });
    await killPlugin.commands[0].handler(nonOwner.ctx);
    expect(nonOwner.responses[0]).toContain('Only the owner');

    const owner = mockContext({ argsText: 'service', trigger: 'kill', actorIsOwner: true });
    const stopEngine = vi.fn(async () => undefined);
    const stopFgs = vi.fn(async () => undefined);
    (owner.engine as Record<string, unknown>).stop = stopEngine;
    owner.raw.native = {
      foregroundService: { isAvailable: true, stop: stopFgs },
    } as never;

    await killPlugin.commands[0].handler(owner.ctx);
    expect(stopFgs).toHaveBeenCalledOnce();
    expect(stopEngine).toHaveBeenCalledOnce();
  });
});
