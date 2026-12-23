import type {
  AutomationKind,
  AutomationRule,
  AutomationsStore,
  NewAutomationRule,
} from '../engine/types';
import type { NekoDatabase } from './database';

interface AutomationRow {
  chat_id: number;
  id: number;
  kind: string;
  match_text: string;
  output: string;
  flag_tag: number;
  flag_reply: number;
  flag_exact: number;
  enabled: number;
  interval_s: number | null;
  delay_s: number | null;
  at_hhmm: string | null;
  next_run: number | null;
  last_fired: number | null;
  created_at: number;
}

const MESSAGE_KINDS = new Set<AutomationKind>(['keyword', 'reply', 'tag']);

function mapRow(row: AutomationRow): AutomationRule {
  return {
    chatId: row.chat_id,
    id: row.id,
    kind: row.kind as AutomationKind,
    matchText: row.match_text,
    output: row.output,
    flagTag: row.flag_tag === 1,
    flagReply: row.flag_reply === 1,
    flagExact: row.flag_exact === 1,
    enabled: row.enabled === 1,
    intervalS: row.interval_s,
    delayS: row.delay_s,
    atHhmm: row.at_hhmm,
    nextRun: row.next_run,
    lastFired: row.last_fired,
    createdAt: row.created_at,
  };
}

export class SqliteAutomationsStore implements AutomationsStore {
  /** Per-chat in-memory cache of active incoming-message triggers (zero-I/O message path). */
  private readonly activeMsgCache = new Map<number, AutomationRule[]>();

  constructor(private readonly db: NekoDatabase) {}

  async add(rule: NewAutomationRule): Promise<AutomationRule> {
    const createdAt = Math.floor(Date.now() / 1000);
    const maxRow = await this.db.getFirst<{ max_id: number | null }>(
      'SELECT MAX(id) AS max_id FROM automations WHERE chat_id = ?',
      [rule.chatId],
    );
    const nextId = (maxRow?.max_id ?? 0) + 1;
    const enabled = rule.enabled ?? true;

    await this.db.run(
      `INSERT INTO automations (
         chat_id, id, kind, match_text, output,
         flag_tag, flag_reply, flag_exact, enabled,
         interval_s, delay_s, at_hhmm, next_run, last_fired, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      [
        rule.chatId,
        nextId,
        rule.kind,
        rule.matchText,
        rule.output,
        rule.flagTag ? 1 : 0,
        rule.flagReply ? 1 : 0,
        rule.flagExact ? 1 : 0,
        enabled ? 1 : 0,
        rule.intervalS ?? null,
        rule.delayS ?? null,
        rule.atHhmm ?? null,
        rule.nextRun ?? null,
        createdAt,
      ],
    );

    this.activeMsgCache.delete(rule.chatId);

    return {
      chatId: rule.chatId,
      id: nextId,
      kind: rule.kind,
      matchText: rule.matchText,
      output: rule.output,
      flagTag: rule.flagTag,
      flagReply: rule.flagReply,
      flagExact: rule.flagExact,
      enabled,
      intervalS: rule.intervalS ?? null,
      delayS: rule.delayS ?? null,
      atHhmm: rule.atHhmm ?? null,
      nextRun: rule.nextRun ?? null,
      lastFired: null,
      createdAt,
    };
  }

  async listForChat(chatId: number): Promise<AutomationRule[]> {
    const rows = await this.db.getAll<AutomationRow>(
      'SELECT * FROM automations WHERE chat_id = ? ORDER BY id ASC',
      [chatId],
    );
    return rows.map(mapRow);
  }

  async listActiveMessageRules(chatId: number): Promise<AutomationRule[]> {
    const cached = this.activeMsgCache.get(chatId);
    if (cached) return cached;

    const rows = await this.db.getAll<AutomationRow>(
      `SELECT * FROM automations
       WHERE chat_id = ? AND enabled = 1 AND kind IN ('keyword', 'reply', 'tag')
       ORDER BY id ASC`,
      [chatId],
    );
    const rules = rows.map(mapRow).filter((r) => MESSAGE_KINDS.has(r.kind));
    this.activeMsgCache.set(chatId, rules);
    return rules;
  }

  async listDueScheduled(nowUnixSeconds: number): Promise<AutomationRule[]> {
    const rows = await this.db.getAll<AutomationRow>(
      `SELECT * FROM automations
       WHERE enabled = 1 AND kind IN ('every', 'at', 'in')
         AND next_run IS NOT NULL AND next_run <= ?
       ORDER BY next_run ASC`,
      [nowUnixSeconds],
    );
    return rows.map(mapRow);
  }

  async setEnabled(chatId: number, id: number, enabled: boolean): Promise<boolean> {
    const res = await this.db.run(
      'UPDATE automations SET enabled = ? WHERE chat_id = ? AND id = ?',
      [enabled ? 1 : 0, chatId, id],
    );
    if (res.changes > 0) this.activeMsgCache.delete(chatId);
    return res.changes > 0;
  }

  async updateSchedule(
    chatId: number,
    id: number,
    nextRun: number | null,
    lastFired: number,
  ): Promise<void> {
    await this.db.run(
      'UPDATE automations SET next_run = ?, last_fired = ? WHERE chat_id = ? AND id = ?',
      [nextRun, lastFired, chatId, id],
    );
  }

  async remove(chatId: number, id: number): Promise<boolean> {
    const res = await this.db.run(
      'DELETE FROM automations WHERE chat_id = ? AND id = ?',
      [chatId, id],
    );
    if (res.changes > 0) this.activeMsgCache.delete(chatId);
    return res.changes > 0;
  }

  async clearChat(chatId: number): Promise<number> {
    const res = await this.db.run('DELETE FROM automations WHERE chat_id = ?', [chatId]);
    this.activeMsgCache.delete(chatId);
    return res.changes;
  }
}
