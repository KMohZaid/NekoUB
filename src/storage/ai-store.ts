import type { AiChatSettings, AiHistoryMessage, AiStore } from '../engine/types';
import type { NekoDatabase } from './database';

interface AiSettingsRow {
  chat_id: number;
  model: string | null;
  system_prompt: string | null;
  updated_at: number;
}

interface AiHistoryRow {
  id: number;
  chat_id: number;
  role: 'user' | 'assistant';
  content: string;
  created_at: number;
}

export class SqliteAiStore implements AiStore {
  constructor(private readonly db: NekoDatabase) {}

  async getChatSettings(chatId: number): Promise<AiChatSettings | null> {
    const row = await this.db.getFirst<AiSettingsRow>(
      'SELECT chat_id, model, system_prompt, updated_at FROM ai_chat_settings WHERE chat_id = ?',
      [chatId],
    );
    if (!row) return null;
    return {
      chatId: row.chat_id,
      model: row.model,
      systemPrompt: row.system_prompt,
      updatedAt: row.updated_at,
    };
  }

  async setChatModel(chatId: number, model: string | null): Promise<void> {
    const now = Date.now() / 1000;
    await this.db.run(
      `INSERT INTO ai_chat_settings (chat_id, model, system_prompt, updated_at)
       VALUES (?, ?, NULL, ?)
       ON CONFLICT(chat_id) DO UPDATE SET model = excluded.model, updated_at = excluded.updated_at`,
      [chatId, model, now],
    );
  }

  async setChatSystemPrompt(chatId: number, systemPrompt: string | null): Promise<void> {
    const now = Date.now() / 1000;
    await this.db.run(
      `INSERT INTO ai_chat_settings (chat_id, model, system_prompt, updated_at)
       VALUES (?, NULL, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET system_prompt = excluded.system_prompt, updated_at = excluded.updated_at`,
      [chatId, systemPrompt, now],
    );
  }

  async getHistory(chatId: number, limit = 16): Promise<AiHistoryMessage[]> {
    const rows = await this.db.getAll<AiHistoryRow>(
      `SELECT id, chat_id, role, content, created_at
       FROM ai_chat_history
       WHERE chat_id = ?
       ORDER BY id DESC
       LIMIT ?`,
      [chatId, limit],
    );
    rows.reverse();
    return rows.map((r) => ({
      id: r.id,
      chatId: r.chat_id,
      role: r.role,
      content: r.content,
      createdAt: r.created_at,
    }));
  }

  async appendHistory(
    chatId: number,
    role: 'user' | 'assistant',
    content: string,
    maxMessages = 16,
  ): Promise<void> {
    const now = Date.now() / 1000;
    await this.db.run(
      'INSERT INTO ai_chat_history (chat_id, role, content, created_at) VALUES (?, ?, ?, ?)',
      [chatId, role, content, now],
    );
    // Keep only the most recent `maxMessages` entries per chat
    await this.db.run(
      `DELETE FROM ai_chat_history
       WHERE chat_id = ? AND id NOT IN (
         SELECT id FROM ai_chat_history WHERE chat_id = ? ORDER BY id DESC LIMIT ?
       )`,
      [chatId, chatId, maxMessages],
    );
  }

  async clearHistory(chatId: number): Promise<void> {
    await this.db.run('DELETE FROM ai_chat_history WHERE chat_id = ?', [chatId]);
  }
}
