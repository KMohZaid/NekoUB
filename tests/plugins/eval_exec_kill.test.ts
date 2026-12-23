import { describe, expect, it, vi } from 'vitest';
import type { INekoShellBridge } from '../../src/native/types';
import { evalPlugin, evaluateJsCode } from '../../src/plugins/utility/eval';
import { execPlugin } from '../../src/plugins/utility/exec';
import { killPlugin } from '../../src/plugins/utility/kill';
import { mockContext } from './helpers/mock';

describe('eval sandbox', () => {
  it('evaluates expressions, statements, async code, and captures print/console', async () => {
    const expr = await evaluateJsCode('2 + 3 * 4', {});
    expect(expr.stdout).toBe('14');
    expect(expr.stderr).toBe('');

    const stmt = await evaluateJsCode(
      'const x = await Promise.resolve(21); print("val", x * 2); console.warn("careful");',
      {},
    );
    expect(stmt.stdout).toBe('val 42');
    expect(stmt.stderr).toBe('careful');
  });

  it('captures runtime errors cleanly without throwing', async () => {
    const res = await evaluateJsCode('throw new Error("boom")', {});
    expect(res.stderr).toContain('boom');
  });

  it('supports cooperative abort cancellation via AbortSignal and .kill', async () => {
    const m = mockContext({ argsText: 'await sleep(60_000)', trigger: 'eval' });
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

    expect(killCtx.responses[0]).toContain('Killed 1 task(s)');
    const lastEdit = m.client.editMessage.mock.calls.at(-1)?.[0]?.text;
    expect(String(lastEdit)).toContain('EVAL killed by user');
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
