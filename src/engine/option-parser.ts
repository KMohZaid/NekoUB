import { escapeHtml } from '../utils/html';
import type { OptionDef, ParsedOptions } from './types';

export class OptionParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OptionParseError';
  }

  asHtml(): string {
    const safe = escapeHtml(this.message)
      .replace(/&lt;code&gt;/g, '<code>')
      .replace(/&lt;\/code&gt;/g, '</code>');
    return `<b>Error</b>: ${safe}`;
  }
}

/**
 * Shell-like tokenizer matching Python's `shlex.split` (single & double quotes,
 * backslash escapes outside single quotes and for `"`/`\` inside double quotes).
 */
export function shlexSplit(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let hasToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < input.length) {
        const next = input[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    // Outside quotes
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    hasToken = true;
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '\\') {
      if (i + 1 >= input.length) {
        throw new OptionParseError('Invalid quoting in command arguments.');
      }
      current += input[++i];
    } else {
      current += ch;
    }
  }

  if (quote !== null) {
    throw new OptionParseError('Invalid quoting in command arguments.');
  }

  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

export function createParsedOptions(
  values: Record<string, unknown>,
  positional: string[],
  rawTail: string,
): ParsedOptions {
  const frozenValues = Object.freeze({ ...values });
  const frozenPositional = Object.freeze([...positional]);

  return {
    values: frozenValues,
    positional: frozenPositional,
    rawTail,
    getString(name: string, fallback?: string): string | undefined {
      const val = frozenValues[name];
      if (val === undefined || val === null) return fallback;
      return String(val);
    },
    getNumber(name: string, fallback?: number): number | undefined {
      const val = frozenValues[name];
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      return fallback;
    },
    getBoolean(name: string, fallback = false): boolean {
      const val = frozenValues[name];
      if (typeof val === 'boolean') return val;
      return fallback;
    },
    getArray<T = string>(name: string): T[] {
      const val = frozenValues[name];
      return Array.isArray(val) ? (val as T[]) : [];
    },
  };
}

function normalizeShort(short?: string): string | null {
  if (!short) return null;
  return short.startsWith('-') ? short : `-${short}`;
}

function normalizeLong(option: OptionDef): string {
  if (option.long) {
    return option.long.startsWith('--') ? option.long.toLowerCase() : `--${option.long.toLowerCase()}`;
  }
  return `--${option.name.replace(/_/g, '-').toLowerCase()}`;
}

function convertValue(option: OptionDef, raw: string, flagName: string): unknown {
  const type = option.type ?? 'string';
  if (type === 'string') return raw;
  if (type === 'bool') {
    const lowered = raw.toLowerCase();
    if (!['true', 'false', '1', '0', 'yes', 'no'].includes(lowered)) {
      throw new OptionParseError(`Option <code>${flagName}</code> must be a valid bool.`);
    }
    return lowered === 'true' || lowered === '1' || lowered === 'yes';
  }
  if (type === 'int') {
    if (!/^[+-]?\d+$/.test(raw.trim())) {
      throw new OptionParseError(`Option <code>${flagName}</code> must be a valid int.`);
    }
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isSafeInteger(parsed)) {
      throw new OptionParseError(`Option <code>${flagName}</code> must be a valid int.`);
    }
    return parsed;
  }
  if (type === 'float') {
    const parsed = Number(raw.trim());
    if (raw.trim() === '' || !Number.isFinite(parsed)) {
      throw new OptionParseError(`Option <code>${flagName}</code> must be a valid float.`);
    }
    return parsed;
  }
  return raw;
}

function storeValue(values: Record<string, unknown>, option: OptionDef, value: unknown): void {
  if (option.append) {
    const existing = values[option.name];
    if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      values[option.name] = [value];
    }
  } else {
    values[option.name] = value;
  }
}

/**
 * Strip the leading command token (`<prefix><trigger>[@bot]`) from raw message text
 * and return the untouched tail (preserving whitespace and newlines verbatim).
 */
export function extractRawTail(
  text: string,
  triggers: string | readonly string[],
  prefixes: string | readonly string[],
): string {
  const trimmedStart = text.trimStart();
  const prefixList = typeof prefixes === 'string' ? [...prefixes] : [...prefixes];
  const matchedPrefix = prefixList.find((p) => p.length > 0 && trimmedStart.startsWith(p));
  if (!matchedPrefix) return text;

  const afterPrefix = trimmedStart.slice(matchedPrefix.length);
  const wsMatch = afterPrefix.match(/^([^\s]+)/);
  if (!wsMatch) return text;

  const cmdToken = wsMatch[1];
  const bareName = cmdToken.split('@', 1)[0].toLowerCase();
  const triggerSet = new Set(
    (typeof triggers === 'string' ? [triggers] : triggers).map((t) => t.toLowerCase()),
  );
  if (!triggerSet.has(bareName)) return text;

  const rest = afterPrefix.slice(cmdToken.length);
  // Drop a single leading space/tab after command token while keeping newlines intact
  return rest.replace(/^[ \t]+/, '');
}

/**
 * Parse command arguments against declared `OptionDef[]`, faithfully mirroring
 * NekoUB Python's `core/plugins/errors.py::parse_options`.
 */
export function parseOptions(
  text: string,
  definitions: readonly OptionDef[] | undefined,
  triggers: string | readonly string[],
  prefixes: string | readonly string[] = '.',
): ParsedOptions {
  const rawTail = extractRawTail(text, triggers, prefixes);

  // Commands without declared options receive untouched rawTail verbatim
  if (!definitions || definitions.length === 0) {
    return createParsedOptions({}, rawTail.length > 0 ? [rawTail] : [], rawTail);
  }

  let tokens = shlexSplit(text);

  if (tokens.length > 0) {
    const cmdToken = tokens[0];
    const prefixList = typeof prefixes === 'string' ? [...prefixes] : [...prefixes];
    const matchedPrefix = prefixList.find((p) => p.length > 0 && cmdToken.startsWith(p));
    const triggerSet = new Set(
      (typeof triggers === 'string' ? [triggers] : triggers).map((t) => t.toLowerCase()),
    );
    if (matchedPrefix) {
      const actualName = cmdToken.slice(matchedPrefix.length).split('@', 1)[0].toLowerCase();
      if (triggerSet.has(actualName)) {
        tokens = tokens.slice(1);
      }
    }
  }

  const byLong = new Map<string, OptionDef>();
  const byShort = new Map<string, OptionDef>();

  for (const option of definitions) {
    const longName = normalizeLong(option);
    if (byLong.has(longName)) {
      throw new Error(`Duplicate option name: ${longName}`);
    }
    byLong.set(longName, option);

    const shortFlag = normalizeShort(option.short);
    const aliases: string[] = [];
    if (shortFlag) aliases.push(shortFlag);
    for (const alias of option.aliases ?? []) {
      const normalized = alias.startsWith('-') ? alias : `-${alias}`;
      aliases.push(normalized);
    }

    for (const alias of aliases) {
      const target = alias.startsWith('--') ? byLong : byShort;
      const existing = target.get(alias);
      if (existing && existing !== option) {
        throw new Error(`Duplicate option alias: ${alias}`);
      }
      target.set(alias, option);
    }
  }

  const values: Record<string, unknown> = {};
  for (const option of definitions) {
    const action = option.action ?? 'store';
    if (option.default !== undefined) {
      values[option.name] = Array.isArray(option.default) ? [...option.default] : option.default;
    } else if (action === 'store_true') {
      values[option.name] = false;
    } else if (action === 'store_false') {
      values[option.name] = true;
    } else {
      values[option.name] = option.append ? [] : undefined;
    }
  }

  const seen = new Set<string>();
  const positional: string[] = [];
  let index = 0;
  let optionsEnabled = true;

  while (index < tokens.length) {
    let token = tokens[index++];

    if (optionsEnabled && token === '--') {
      optionsEnabled = false;
      continue;
    }

    if (!optionsEnabled || token === '-' || !token.startsWith('-')) {
      positional.push(token);
      continue;
    }

    // Check exact short or single-dash long alias match (e.g. `-delay`, `-count`, `-show`)
    const eqIdx = token.indexOf('=');
    const rawFlagKey = eqIdx > 0 && !token.startsWith('--') ? token.slice(0, eqIdx) : token;
    const directShort = byShort.get(rawFlagKey);
    if (directShort && (rawFlagKey.length > 2 || directShort.action === 'store_true' || directShort.action === 'store_false')) {
      const action = directShort.action ?? 'store';
      if (seen.has(directShort.name) && !directShort.append) {
        throw new OptionParseError(`Option <code>${rawFlagKey}</code> was provided more than once.`);
      }
      if (action === 'store_true' || action === 'store_false') {
        if (eqIdx > 0) {
          throw new OptionParseError(`Option <code>${rawFlagKey}</code> does not take a value.`);
        }
        storeValue(values, directShort, action === 'store_true');
        seen.add(directShort.name);
        continue;
      }
      // Single-dash long value alias like `-delay 2s` or `-delay=2s`
      let rawVal: string;
      if (eqIdx > 0) {
        rawVal = token.slice(eqIdx + 1);
      } else {
        if (index >= tokens.length || tokens[index].startsWith('-')) {
          throw new OptionParseError(`Option <code>${rawFlagKey}</code> requires a value.`);
        }
        rawVal = tokens[index++];
      }
      storeValue(values, directShort, convertValue(directShort, rawVal, rawFlagKey));
      seen.add(directShort.name);
      continue;
    }

    if (token.startsWith('--')) {
      const sep = token.indexOf('=');
      const flagName = (sep >= 0 ? token.slice(0, sep) : token).toLowerCase();
      const attached = sep >= 0 ? token.slice(sep + 1) : '';
      const option = byLong.get(flagName);
      if (!option) {
        throw new OptionParseError(`Unknown option <code>${flagName}</code>.`);
      }
      if (seen.has(option.name) && !option.append) {
        throw new OptionParseError(`Option <code>${flagName}</code> was provided more than once.`);
      }
      const action = option.action ?? 'store';
      if (action === 'store_true' || action === 'store_false') {
        if (sep >= 0) {
          throw new OptionParseError(`Option <code>${flagName}</code> does not take a value.`);
        }
        storeValue(values, option, action === 'store_true');
      } else {
        let rawVal: string;
        if (sep >= 0) {
          rawVal = attached;
        } else {
          if (index >= tokens.length || tokens[index].startsWith('-')) {
            throw new OptionParseError(`Option <code>${flagName}</code> requires a value.`);
          }
          rawVal = tokens[index++];
        }
        storeValue(values, option, convertValue(option, rawVal, flagName));
      }
      seen.add(option.name);
      continue;
    }

    // Short flag cluster (e.g. `-as`, `-c10`, `-c=10`, `-c 10`)
    const cluster = token.slice(1);
    let offset = 0;
    while (offset < cluster.length) {
      const flagName = `-${cluster[offset]}`;
      const option = byShort.get(flagName);
      if (!option) {
        throw new OptionParseError(`Unknown option <code>${flagName}</code>.`);
      }
      if (seen.has(option.name) && !option.append) {
        throw new OptionParseError(`Option <code>${flagName}</code> was provided more than once.`);
      }
      const action = option.action ?? 'store';
      if (action === 'store_true' || action === 'store_false') {
        storeValue(values, option, action === 'store_true');
        offset += 1;
      } else {
        let attached = cluster.slice(offset + 1);
        if (attached.startsWith('=')) attached = attached.slice(1);
        let rawVal: string;
        if (attached.length > 0) {
          rawVal = attached;
          offset = cluster.length;
        } else {
          if (offset + 1 < cluster.length) {
            throw new OptionParseError(
              `Value option <code>${flagName}</code> must be last in a cluster and include its value.`,
            );
          }
          if (index >= tokens.length || tokens[index].startsWith('-')) {
            throw new OptionParseError(`Option <code>${flagName}</code> requires a value.`);
          }
          rawVal = tokens[index++];
          offset += 1;
        }
        storeValue(values, option, convertValue(option, rawVal, flagName));
      }
      seen.add(option.name);
    }
  }

  const missing: string[] = [];
  for (const option of definitions) {
    if (option.required) {
      const val = values[option.name];
      if (val === undefined || val === null || (option.append && Array.isArray(val) && val.length === 0)) {
        missing.push(normalizeLong(option));
      }
    }
  }
  if (missing.length > 0) {
    const rendered = missing.map((m) => `<code>${m}</code>`).join(', ');
    throw new OptionParseError(`Missing required options: ${rendered}.`);
  }

  return createParsedOptions(values, positional, rawTail);
}
