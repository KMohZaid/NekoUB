import { describe, expect, it } from 'vitest';
import { OptionParseError, parseOptions, shlexSplit } from '../../src/engine/option-parser';
import type { OptionDef } from '../../src/engine/types';

describe('option-parser', () => {
  it('tokenizes single quotes, double quotes, and escapes like shlex', () => {
    expect(shlexSplit(`.am "hello world" 'with "quotes"' escaped\\ space`)).toEqual([
      '.am',
      'hello world',
      'with "quotes"',
      'escaped space',
    ]);
    expect(() => shlexSplit('.am "unclosed quote')).toThrow(OptionParseError);
  });

  it('preserves rawTail verbatim for commands with no declared options', () => {
    const parsed = parseOptions('.eval   const x = 1;\n  return x + 2;', undefined, 'eval', '.$');
    expect(parsed.rawTail).toBe('const x = 1;\n  return x + 2;');
    expect(parsed.positional).toEqual(['const x = 1;\n  return x + 2;']);
  });

  it('parses short clusters, long flags, single-dash aliases, types, and -- terminator', () => {
    const defs: OptionDef[] = [
      { name: 'count', short: 'c', aliases: ['-count'], type: 'int', default: 1 },
      { name: 'delay', short: 'd', aliases: ['-delay'], type: 'float', default: 0.5 },
      { name: 'delete', short: 'x', aliases: ['-del'], action: 'store_true' },
      { name: 'reply', short: 'r', action: 'store_true' },
      { name: 'tag', short: 't', append: true },
    ];

    const res = parseOptions(
      '.spam -xr -count 10 -delay=1.25 -t alpha -t beta -- -literal-arg hello',
      defs,
      ['spam'],
      '.$',
    );

    expect(res.getNumber('count')).toBe(10);
    expect(res.getNumber('delay')).toBe(1.25);
    expect(res.getBoolean('delete')).toBe(true);
    expect(res.getBoolean('reply')).toBe(true);
    expect(res.getArray('tag')).toEqual(['alpha', 'beta']);
    expect(res.positional).toEqual(['-literal-arg', 'hello']);
  });

  it('handles boolean typed options and formats errors safely as HTML', () => {
    const defs: OptionDef[] = [
      { name: 'enabled', long: 'enabled', type: 'bool', required: true },
    ];

    const ok = parseOptions('$cfg --enabled=yes', defs, 'cfg', '.$');
    expect(ok.getBoolean('enabled')).toBe(true);

    try {
      parseOptions('$cfg --enabled=maybe', defs, 'cfg', '.$');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(OptionParseError);
      const html = (err as OptionParseError).asHtml();
      expect(html).toContain('<b>Error</b>:');
      expect(html).toContain('<code>--enabled</code>');
    }

    expect(() => parseOptions('$cfg', defs, 'cfg', '.$')).toThrow(/Missing required/);
  });

  it('strips @bot suffix on command tokens case-insensitively', () => {
    const defs: OptionDef[] = [{ name: 'name', long: 'name', default: 'there' }];
    const parsed = parseOptions('.HELLO@mybot --name=Neko', defs, ['hello', 'hi'], '.$');
    expect(parsed.getString('name')).toBe('Neko');
  });
});
