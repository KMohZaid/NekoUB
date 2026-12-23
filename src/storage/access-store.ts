import type {
  AccessStore,
  IgnoredChatRecord,
  SavedProfileNameRecord,
  ShareUserRecord,
  SudoerRecord,
  UserGrantSummary,
} from '../engine/types';
import type { NekoDatabase } from './database';

interface UserRow {
  user_id: number;
  first_name: string | null;
  last_name: string | null;
}

interface IgnoredChatRow {
  chat_id: number;
  title: string | null;
}

interface SavedNameRow {
  user_id: number;
  first_name: string;
  last_name: string | null;
}

interface GrantJoinRow {
  user_id: number;
  command: string;
  first_name: string | null;
  last_name: string | null;
}

export class SqliteAccessStore implements AccessStore {
  constructor(private readonly db: NekoDatabase) {}

  async isSudoer(userId: number): Promise<boolean> {
    const row = await this.db.getFirst<{ user_id: number }>(
      'SELECT user_id FROM sudoers WHERE user_id = ?',
      [userId],
    );
    return row !== null;
  }

  async addSudoer(
    userId: number,
    firstName: string | null = null,
    lastName: string | null = null,
  ): Promise<boolean> {
    const existing = await this.isSudoer(userId);
    await this.db.run(
      `INSERT INTO sudoers (user_id, first_name, last_name)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         first_name = COALESCE(excluded.first_name, sudoers.first_name),
         last_name = COALESCE(excluded.last_name, sudoers.last_name)`,
      [userId, firstName, lastName],
    );
    return !existing;
  }

  async removeSudoer(userId: number): Promise<boolean> {
    const res = await this.db.run('DELETE FROM sudoers WHERE user_id = ?', [userId]);
    return res.changes > 0;
  }

  async listSudoers(): Promise<SudoerRecord[]> {
    const rows = await this.db.getAll<UserRow>(
      'SELECT user_id, first_name, last_name FROM sudoers ORDER BY user_id ASC',
    );
    return rows.map((r) => ({
      userId: r.user_id,
      firstName: r.first_name,
      lastName: r.last_name,
    }));
  }

  async isShareUser(userId: number): Promise<boolean> {
    const row = await this.db.getFirst<{ user_id: number }>(
      'SELECT user_id FROM share_users WHERE user_id = ?',
      [userId],
    );
    return row !== null;
  }

  async addShareUser(
    userId: number,
    firstName: string | null = null,
    lastName: string | null = null,
  ): Promise<boolean> {
    const existing = await this.isShareUser(userId);
    await this.db.run(
      `INSERT INTO share_users (user_id, first_name, last_name)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         first_name = COALESCE(excluded.first_name, share_users.first_name),
         last_name = COALESCE(excluded.last_name, share_users.last_name)`,
      [userId, firstName, lastName],
    );
    return !existing;
  }

  async removeShareUser(userId: number): Promise<boolean> {
    const res = await this.db.run('DELETE FROM share_users WHERE user_id = ?', [userId]);
    return res.changes > 0;
  }

  async listShareUsers(): Promise<ShareUserRecord[]> {
    const rows = await this.db.getAll<UserRow>(
      'SELECT user_id, first_name, last_name FROM share_users ORDER BY user_id ASC',
    );
    return rows.map((r) => ({
      userId: r.user_id,
      firstName: r.first_name,
      lastName: r.last_name,
    }));
  }

  async hasGrant(userId: number, command: string): Promise<boolean> {
    const normalized = command.trim().toLowerCase();
    const row = await this.db.getFirst<{ command: string }>(
      'SELECT command FROM allowed_cmds WHERE user_id = ? AND command = ?',
      [userId, normalized],
    );
    return row !== null;
  }

  async grantCommand(userId: number, command: string): Promise<boolean> {
    const normalized = command.trim().toLowerCase();
    const res = await this.db.run(
      'INSERT OR IGNORE INTO allowed_cmds (user_id, command) VALUES (?, ?)',
      [userId, normalized],
    );
    return res.changes > 0;
  }

  async revokeCommand(userId: number, command: string): Promise<boolean> {
    const normalized = command.trim().toLowerCase();
    const res = await this.db.run(
      'DELETE FROM allowed_cmds WHERE user_id = ? AND command = ?',
      [userId, normalized],
    );
    return res.changes > 0;
  }

  async resetGrants(userId: number): Promise<number> {
    const res = await this.db.run('DELETE FROM allowed_cmds WHERE user_id = ?', [userId]);
    return res.changes;
  }

  async listGrantsForUser(userId: number): Promise<string[]> {
    const rows = await this.db.getAll<{ command: string }>(
      'SELECT command FROM allowed_cmds WHERE user_id = ? ORDER BY command ASC',
      [userId],
    );
    return rows.map((r) => r.command);
  }

  async listAllGrants(): Promise<UserGrantSummary[]> {
    const rows = await this.db.getAll<GrantJoinRow>(
      `SELECT a.user_id, a.command,
              COALESCE(sh.first_name, su.first_name) AS first_name,
              COALESCE(sh.last_name, su.last_name) AS last_name
       FROM allowed_cmds a
       LEFT JOIN share_users sh ON sh.user_id = a.user_id
       LEFT JOIN sudoers su ON su.user_id = a.user_id
       ORDER BY a.user_id ASC, a.command ASC`,
    );

    const byUser = new Map<number, UserGrantSummary>();
    for (const row of rows) {
      let summary = byUser.get(row.user_id);
      if (!summary) {
        summary = {
          userId: row.user_id,
          firstName: row.first_name,
          lastName: row.last_name,
          commands: [],
        };
        byUser.set(row.user_id, summary);
      }
      summary.commands.push(row.command);
    }
    return Array.from(byUser.values());
  }

  async isIgnoredChat(chatId: number): Promise<boolean> {
    const row = await this.db.getFirst<{ chat_id: number }>(
      'SELECT chat_id FROM ignored_chats WHERE chat_id = ?',
      [chatId],
    );
    return row !== null;
  }

  async ignoreChat(chatId: number, title: string | null = null): Promise<boolean> {
    const existing = await this.isIgnoredChat(chatId);
    await this.db.run(
      `INSERT INTO ignored_chats (chat_id, title)
       VALUES (?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET title = COALESCE(excluded.title, ignored_chats.title)`,
      [chatId, title],
    );
    return !existing;
  }

  async unignoreChat(chatId: number): Promise<boolean> {
    const res = await this.db.run('DELETE FROM ignored_chats WHERE chat_id = ?', [chatId]);
    return res.changes > 0;
  }

  async listIgnoredChats(): Promise<IgnoredChatRecord[]> {
    const rows = await this.db.getAll<IgnoredChatRow>(
      'SELECT chat_id, title FROM ignored_chats ORDER BY chat_id ASC',
    );
    return rows.map((r) => ({ chatId: r.chat_id, title: r.title }));
  }

  async getSavedProfileName(userId: number): Promise<SavedProfileNameRecord | null> {
    const row = await this.db.getFirst<SavedNameRow>(
      'SELECT user_id, first_name, last_name FROM saved_profile_names WHERE user_id = ?',
      [userId],
    );
    if (!row) return null;
    return {
      userId: row.user_id,
      firstName: row.first_name,
      lastName: row.last_name,
    };
  }

  async saveProfileNameIfAbsent(
    userId: number,
    firstName: string,
    lastName: string | null = null,
  ): Promise<boolean> {
    const res = await this.db.run(
      'INSERT OR IGNORE INTO saved_profile_names (user_id, first_name, last_name) VALUES (?, ?, ?)',
      [userId, firstName, lastName],
    );
    return res.changes > 0;
  }

  async deleteSavedProfileName(userId: number): Promise<boolean> {
    const res = await this.db.run(
      'DELETE FROM saved_profile_names WHERE user_id = ?',
      [userId],
    );
    return res.changes > 0;
  }
}
