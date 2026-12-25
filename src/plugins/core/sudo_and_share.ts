import type {
  AccessStore,
  CommandDef,
  IgnoredChatRecord,
  Plugin,
  PluginContext,
  ShareUserRecord,
  SudoerRecord,
  UserGrantSummary,
} from '../../engine/types';
import {
  allPrefixChars,
  errorMessage,
  escapeHtml,
  fullName,
  internalChannelId,
  userLink,
} from './helpers';

const COMMAND_NAME_RE = /^[a-z0-9_]+$/;
const USERNAME_RE = /^[A-Za-z0-9_]+$/;

export interface ResolvedTargetUser {
  id: number;
  firstName: string | null;
  lastName: string | null;
}

/**
 * Strip leading prefix characters (supporting all configured owner & delegated prefixes)
 * from comma-separated command names and validate each identifier.
 */
export function parseCommandNames(
  value: string,
  prefixChars: readonly string[] | string = '.$' + ',#?',
): string[] {
  const prefixSet = new Set(Array.isArray(prefixChars) ? prefixChars : [...prefixChars]);
  let normalized = value.trim();
  if (!normalized) {
    throw new Error('Provide comma-separated command names');
  }
  if (prefixSet.has(',')) {
    normalized = normalized.replace(/(^|,\s*),+(?=[A-Za-z0-9_])/g, '$1');
  }
  const parts = normalized.split(',');
  const out: string[] = [];
  const seen = new Set<string>();

  for (const rawPart of parts) {
    let part = rawPart.trim();
    while (part.length > 0 && prefixSet.has(part[0])) {
      part = part.slice(1);
    }
    const name = part.toLowerCase();
    if (!name || !COMMAND_NAME_RE.test(name)) {
      throw new Error('Provide comma-separated command names');
    }
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  if (out.length === 0) {
    throw new Error('Provide comma-separated command names');
  }
  return out;
}

/** Resolve command aliases to their declared canonical triggers for grant storage. */
export function canonicalizeCommandNames(
  names: readonly string[],
  commands: ReadonlyArray<Pick<CommandDef, 'trigger' | 'aliases'>>,
): string[] {
  const triggers = new Set<string>();
  const aliases = new Map<string, string>();

  for (const cmd of commands) {
    const trig = cmd.trigger.toLowerCase();
    triggers.add(trig);
    for (const alias of cmd.aliases ?? []) {
      aliases.set(alias.toLowerCase(), trig);
    }
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const lower = raw.toLowerCase();
    const resolved = triggers.has(lower) ? lower : (aliases.get(lower) ?? lower);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}

/** Resolve a target user from a replied message, numeric user ID, or @username. */
export async function resolveTargetUser(
  ctx: PluginContext,
  targetArg?: string | null,
): Promise<ResolvedTargetUser> {
  const reply = await ctx.getReply();
  if (reply?.sender && reply.sender.type === 'user' && typeof reply.sender.id === 'number') {
    return {
      id: reply.sender.id,
      firstName: reply.sender.firstName ?? null,
      lastName: reply.sender.lastName ?? null,
    };
  }

  const trimmed = (targetArg ?? '').trim();
  if (!trimmed) {
    throw new Error("Reply to a user's message or provide their username/user ID");
  }

  if (/^-?\d+$/.test(trimmed)) {
    const userId = Number(trimmed);
    if (!Number.isSafeInteger(userId)) {
      throw new Error('Invalid username or user ID');
    }
    try {
      const users = await ctx.client.getUsers([userId]);
      const found = users[0];
      if (found && typeof found.id === 'number') {
        return {
          id: found.id,
          firstName: found.firstName ?? null,
          lastName: found.lastName ?? null,
        };
      }
    } catch {
      // fall back to bare numeric user ID
    }
    return { id: userId, firstName: null, lastName: null };
  }

  const username = trimmed.replace(/^@/, '').trim();
  if (!username || !USERNAME_RE.test(username)) {
    throw new Error('Invalid username or user ID');
  }

  const users = await ctx.client.getUsers([username]);
  const found = users[0];
  if (!found || typeof found.id !== 'number') {
    throw new Error('Could not resolve that username');
  }
  return {
    id: found.id,
    firstName: found.firstName ?? null,
    lastName: found.lastName ?? null,
  };
}

function formatUserList(
  title: string,
  users: ReadonlyArray<SudoerRecord | ShareUserRecord>,
): string {
  if (users.length === 0) return `${escapeHtml(title)}: none`;
  const lines = [`${escapeHtml(title)}:`];
  for (const u of users) {
    const name = fullName(u.firstName, u.lastName);
    lines.push(`${userLink(u.userId, name || String(u.userId))} (ID: <code>${u.userId}</code>)`);
  }
  return lines.join('\n');
}

function formatIgnoredChatList(chats: ReadonlyArray<IgnoredChatRecord>): string {
  if (chats.length === 0) return 'Ignored chats: none';
  return chats
    .map((chat) => {
      const title = escapeHtml(chat.title || String(chat.chatId));
      const internal = internalChannelId(chat.chatId) ?? String(chat.chatId).replace(/^-100/, '');
      return (
        `<b>${title}</b> (ID: <code>${chat.chatId}</code>) ` +
        `(<a href="https://t.me/c/${escapeHtml(internal)}/1">First msg</a>)`
      );
    })
    .join('\n');
}

function formatGrantList(grants: ReadonlyArray<UserGrantSummary>): string {
  if (grants.length === 0) return 'Granted commands: none';
  const lines: string[] = [];
  for (const g of grants) {
    const name = fullName(g.firstName, g.lastName);
    lines.push(`${userLink(g.userId, name || String(g.userId))} (ID: <code>${g.userId}</code>)`);
    lines.push('- ' + g.commands.map((c) => escapeHtml(c)).join(', '));
  }
  return lines.join('\n');
}

async function getAccessStore(ctx: PluginContext): Promise<AccessStore | null> {
  const store = ctx.engine.stores?.access ?? null;
  if (!store) {
    await ctx.send('Access database is unavailable.', {
      replyTo: ctx.message,
      parseMode: 'html',
    });
  }
  return store;
}

async function changeGrants(ctx: PluginContext, revoke: boolean): Promise<void> {
  try {
    const reply = await ctx.getReply();
    const hasReplyUser =
      reply?.sender != null && reply.sender.type === 'user' && typeof reply.sender.id === 'number';

    const rawArgs = ctx.argsText.trim();
    let targetArg: string | null = null;
    let commandsRaw: string;

    if (hasReplyUser) {
      if (!rawArgs) {
        throw new Error('Usage: command user_id command[,command...]');
      }
      commandsRaw = rawArgs;
    } else {
      const match = rawArgs.match(/^(\S+)\s+([\s\S]+)$/);
      if (!match) {
        throw new Error('Usage: command user_id command[,command...]');
      }
      targetArg = match[1];
      commandsRaw = match[2];
    }

    const user = await resolveTargetUser(ctx, targetArg);
    const prefixes = allPrefixChars(ctx.config);
    const parsedNames = parseCommandNames(commandsRaw, prefixes);

    const registered = ctx.engine.getAllCommands().map((entry) => entry.command);
    const names = canonicalizeCommandNames(parsedNames, registered);

    if (!revoke) {
      const byName = new Map<string, CommandDef>();
      for (const cmd of registered) {
        byName.set(cmd.trigger.toLowerCase(), cmd);
        for (const alias of cmd.aliases ?? []) {
          byName.set(alias.toLowerCase(), cmd);
        }
      }
      const blocked = names.filter((name) => {
        const cmd = byName.get(name);
        return cmd != null && (cmd.ownerOnly === true || cmd.grantable === false);
      });
      if (blocked.length > 0) {
        throw new Error(`Commands are not grantable: ${blocked.join(', ')}`);
      }
    }

    const store = await getAccessStore(ctx);
    if (!store) return;

    const results: string[] = [];
    for (const name of names) {
      const changed = revoke
        ? await store.revokeCommand(user.id, name)
        : await store.grantCommand(user.id, name);
      if (revoke) {
        results.push(`${escapeHtml(name)}: ${changed ? 'revoked' : 'not granted'}`);
      } else {
        results.push(`${escapeHtml(name)}: ${changed ? 'granted' : 'already granted'}`);
      }
    }

    await ctx.send(results.join('\n'), { replyTo: ctx.message, parseMode: 'html' });
  } catch (err) {
    await ctx.send(
      `Could not ${revoke ? 'revoke' : 'grant'} commands: ${escapeHtml(errorMessage(err))}`,
      { replyTo: ctx.message, parseMode: 'html' },
    );
  }
}

export const sudoAndSharePlugin: Plugin = {
  id: 'sudo_and_share',
  displayName: 'Sudo & Share',
  category: 'Core',
  description: 'Manage sudo, share, per-command grants, and ignored chats.',
  defaultEnabled: false,
  requiresAccessSharing: true,
  disabledReason(config) {
    return config.accessSharingUnlocked
      ? null
      : 'Locked — unlock Sharing Account Access in Settings';
  },
  commands: [
    {
      trigger: 'addsudo',
      description: 'Add a sudo user.',
      usage: '{cmd} [user_id|@username] (or reply)',
      ownerOnly: true,
      sudo: false,
      share: false,
      grantable: false,
      async handler(ctx) {
        try {
          const user = await resolveTargetUser(ctx, ctx.argsText);
          const store = await getAccessStore(ctx);
          if (!store) return;
          const added = await store.addSudoer(user.id, user.firstName, user.lastName);
          await ctx.send(
            `${added ? 'Added' : 'Already a sudo user'}: <code>${user.id}</code>`,
            { replyTo: ctx.message, parseMode: 'html' },
          );
        } catch (err) {
          await ctx.send(`Could not add sudo user: ${escapeHtml(errorMessage(err))}`, {
            replyTo: ctx.message,
            parseMode: 'html',
          });
        }
      },
    },
    {
      trigger: 'rmsudo',
      description: 'Remove a sudo user.',
      usage: '{cmd} [user_id|@username] (or reply)',
      ownerOnly: true,
      sudo: false,
      share: false,
      grantable: false,
      async handler(ctx) {
        try {
          const user = await resolveTargetUser(ctx, ctx.argsText);
          const store = await getAccessStore(ctx);
          if (!store) return;
          const removed = await store.removeSudoer(user.id);
          await ctx.send(
            `${removed ? 'Removed' : 'Not a sudo user'}: <code>${user.id}</code>`,
            { replyTo: ctx.message, parseMode: 'html' },
          );
        } catch (err) {
          await ctx.send(`Could not remove sudo user: ${escapeHtml(errorMessage(err))}`, {
            replyTo: ctx.message,
            parseMode: 'html',
          });
        }
      },
    },
    {
      trigger: 'sudolist',
      description: 'List sudo users.',
      usage: '{cmd}',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        const store = await getAccessStore(ctx);
        if (!store) return;
        const users = await store.listSudoers();
        await ctx.respond(formatUserList('Sudo users', users), { parseMode: 'html' });
      },
    },
    {
      trigger: 'addshare',
      description: 'Add a share user.',
      usage: '{cmd} [user_id|@username] (or reply)',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        try {
          const user = await resolveTargetUser(ctx, ctx.argsText);
          const store = await getAccessStore(ctx);
          if (!store) return;
          const added = await store.addShareUser(user.id, user.firstName, user.lastName);
          await ctx.send(
            `${added ? 'Added' : 'Already a share user'}: <code>${user.id}</code>`,
            { replyTo: ctx.message, parseMode: 'html' },
          );
        } catch (err) {
          await ctx.send(`Could not add share user: ${escapeHtml(errorMessage(err))}`, {
            replyTo: ctx.message,
            parseMode: 'html',
          });
        }
      },
    },
    {
      trigger: 'rmshare',
      description: 'Remove a share user.',
      usage: '{cmd} [user_id|@username] (or reply)',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        try {
          const user = await resolveTargetUser(ctx, ctx.argsText);
          const store = await getAccessStore(ctx);
          if (!store) return;
          const removed = await store.removeShareUser(user.id);
          await ctx.send(
            `${removed ? 'Removed' : 'Not a share user'}: <code>${user.id}</code>`,
            { replyTo: ctx.message, parseMode: 'html' },
          );
        } catch (err) {
          await ctx.send(`Could not remove share user: ${escapeHtml(errorMessage(err))}`, {
            replyTo: ctx.message,
            parseMode: 'html',
          });
        }
      },
    },
    {
      trigger: 'sharelist',
      description: 'List share users.',
      usage: '{cmd}',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        const store = await getAccessStore(ctx);
        if (!store) return;
        const users = await store.listShareUsers();
        await ctx.respond(formatUserList('Share users', users), { parseMode: 'html' });
      },
    },
    {
      trigger: 'grant',
      description: 'Grant commands to a user.',
      usage: '{cmd} [user_id|@username] <cmd1,cmd2,...>',
      examples: [
        { command: '{cmd} 12345678 ping,tr', description: 'Grant ping and tr to a user.' },
        { command: '{cmd} info (reply)', description: 'Grant info to the replied user.' },
      ],
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        await changeGrants(ctx, false);
      },
    },
    {
      trigger: 'revoke',
      description: 'Revoke command grants from a user.',
      usage: '{cmd} [user_id|@username] <cmd1,cmd2,...>',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        await changeGrants(ctx, true);
      },
    },
    {
      trigger: 'resetgrant',
      description: 'Remove all explicit command grants for a user.',
      usage: '{cmd} [user_id|@username] (or reply)',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        try {
          const user = await resolveTargetUser(ctx, ctx.argsText);
          const store = await getAccessStore(ctx);
          if (!store) return;
          const count = await store.resetGrants(user.id);
          await ctx.send(
            `Removed ${count} explicit command grant(s) for <code>${user.id}</code>.`,
            { replyTo: ctx.message, parseMode: 'html' },
          );
        } catch (err) {
          await ctx.send(`Could not reset grants: ${escapeHtml(errorMessage(err))}`, {
            replyTo: ctx.message,
            parseMode: 'html',
          });
        }
      },
    },
    {
      trigger: 'grantlist',
      description: 'List users and their granted commands.',
      usage: '{cmd}',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        const store = await getAccessStore(ctx);
        if (!store) return;
        const grants = await store.listAllGrants();
        await ctx.respond(formatGrantList(grants), { parseMode: 'html' });
      },
    },
    {
      trigger: 'ignorechat',
      description: 'Ignore commands in this chat for share users and grants.',
      usage: '{cmd}',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        const store = await getAccessStore(ctx);
        if (!store) return;
        const chat = ctx.message.chat as { title?: string; displayName?: string } | undefined;
        const title = chat?.title ?? chat?.displayName ?? null;
        const added = await store.ignoreChat(ctx.chatId, title);
        await ctx.send(
          `${added ? 'Ignored' : 'Already ignored'}: <code>${ctx.chatId}</code>`,
          { replyTo: ctx.message, parseMode: 'html' },
        );
      },
    },
    {
      trigger: 'dontignorechat',
      description: 'Allow share users and grants in this chat again.',
      usage: '{cmd}',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        const store = await getAccessStore(ctx);
        if (!store) return;
        const removed = await store.unignoreChat(ctx.chatId);
        await ctx.send(
          `${removed ? 'No longer ignoring' : 'Chat was not ignored'}: <code>${ctx.chatId}</code>`,
          { replyTo: ctx.message, parseMode: 'html' },
        );
      },
    },
    {
      trigger: 'ignorechatlist',
      description: 'List ignored chats.',
      usage: '{cmd}',
      sudo: true,
      share: false,
      grantable: true,
      async handler(ctx) {
        const store = await getAccessStore(ctx);
        if (!store) return;
        const chats = await store.listIgnoredChats();
        await ctx.respond(formatIgnoredChatList(chats), { parseMode: 'html' });
      },
    },
  ],
};
