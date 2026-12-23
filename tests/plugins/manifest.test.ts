import { describe, expect, it } from 'vitest';
import { DEFAULT_NEKO_CONFIG } from '../../src/engine/types';
import { getAiWebPlugins } from '../../src/plugins/ai-web';
import { getCorePlugins, getCoreToolsPlugins } from '../../src/plugins/core';
import { getProductivityPlugins } from '../../src/plugins/productivity';
import { getUtilityPlugins } from '../../src/plugins/utility';

describe('Phase 3c 21-plugin manifest integrity', () => {
  it('exports all 21 plugins across Core, Utility, Productivity, and AI/Web', () => {
    expect(getCorePlugins()).toHaveLength(5);
    expect(getUtilityPlugins()).toHaveLength(11);
    expect(getProductivityPlugins()).toHaveLength(2);
    expect(getAiWebPlugins()).toHaveLength(3);

    const all = getCoreToolsPlugins();
    expect(all).toHaveLength(21);

    const ids = all.map((p) => p.id);
    expect(new Set(ids).size).toBe(21);
    expect(ids.sort()).toEqual([
      'ai',
      'alive',
      'automessages',
      'demo',
      'eval',
      'exec',
      'help',
      'id',
      'info',
      'json',
      'kill',
      'name',
      'ping',
      'reload',
      'sangmata',
      'save',
      'spam',
      'sudo_and_share',
      'todoist',
      'translate',
      'web',
    ]);
  });

  it('has unique valid command triggers and aliases across all 21 plugins', () => {
    const all = getCoreToolsPlugins();
    const seen = new Map<string, string>();
    for (const plugin of all) {
      expect(plugin.commands.length).toBeGreaterThan(0);
      for (const cmd of plugin.commands) {
        const names = [cmd.trigger, ...(cmd.aliases ?? [])];
        for (const name of names) {
          expect(name).toMatch(/^[a-z0-9_]+$/);
          const owner = seen.get(name);
          expect(owner, `Duplicate command "${name}" between ${owner} and ${plugin.id}`).toBeUndefined();
          seen.set(name, plugin.id);
        }
      }
    }
  });

  it('enforces demo defaultEnabled=false, todoist disabledReason, and clean onDisable', async () => {
    const all = getCoreToolsPlugins();
    const demo = all.find((p) => p.id === 'demo')!;
    expect(demo.defaultEnabled).toBe(false);

    const todoist = all.find((p) => p.id === 'todoist')!;
    expect(todoist.disabledReason?.(DEFAULT_NEKO_CONFIG)).toBeTruthy();
    expect(
      todoist.disabledReason?.({ ...DEFAULT_NEKO_CONFIG, todoistApiToken: 'tok_test' }),
    ).toBeNull();

    for (const plugin of all) {
      await plugin.onDisable?.();
    }
  });
});
