import { describe, expect, it } from 'vitest';
import { authorizeCommand, normalizeCommandName } from '../../src/engine/access-policy';
import type { AccessStore } from '../../src/engine/types';

function makeMockAccessStore(opts: {
  sudoers?: number[];
  shareUsers?: number[];
  grants?: Array<[number, string]>;
  ignoredChats?: number[];
  throwOnCheck?: boolean;
} = {}): AccessStore {
  const sudoers = new Set(opts.sudoers ?? []);
  const shareUsers = new Set(opts.shareUsers ?? []);
  const grants = new Set((opts.grants ?? []).map(([u, c]) => `${u}:${c.toLowerCase()}`));
  const ignoredChats = new Set(opts.ignoredChats ?? []);

  const guard = () => {
    if (opts.throwOnCheck) throw new Error('DB unavailable');
  };

  return {
    isSudoer: async (id) => { guard(); return sudoers.has(id); },
    addSudoer: async () => true,
    removeSudoer: async () => true,
    listSudoers: async () => [],
    isShareUser: async (id) => { guard(); return shareUsers.has(id); },
    addShareUser: async () => true,
    removeShareUser: async () => true,
    listShareUsers: async () => [],
    hasGrant: async (id, cmd) => { guard(); return grants.has(`${id}:${cmd.toLowerCase()}`); },
    grantCommand: async () => true,
    revokeCommand: async () => true,
    resetGrants: async () => 0,
    listGrantsForUser: async () => [],
    listAllGrants: async () => [],
    isIgnoredChat: async (chatId) => { guard(); return ignoredChats.has(chatId); },
    ignoreChat: async () => true,
    unignoreChat: async () => true,
    listIgnoredChats: async () => [],
    getSavedProfileName: async () => null,
    saveProfileNameIfAbsent: async () => true,
    deleteSavedProfileName: async () => true,
  };
}

describe('access-policy', () => {
  const OWNER = 100;
  const SUDO = 200;
  const SHARE = 300;
  const GRANTEE = 400;
  const STRANGER = 999;
  const IGNORED_CHAT = -100555;

  it('normalizes command names by stripping ALL owner and delegated prefix characters', () => {
    expect(normalizeCommandName('.ping')).toBe('ping');
    expect(normalizeCommandName('$eval')).toBe('eval');
    expect(normalizeCommandName(',ai@bot')).toBe('ai');
    expect(normalizeCommandName('#?say')).toBe('say');
  });

  it('allows owner only on owner prefixes and bypasses ignored chats', async () => {
    const store = makeMockAccessStore({ ignoredChats: [IGNORED_CHAT] });

    const ok = await authorizeCommand({
      store,
      userId: OWNER,
      ownerId: OWNER,
      prefix: '.',
      command: 'name',
      chatId: IGNORED_CHAT,
      policy: { ownerOnly: true },
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(ok).toEqual({ allowed: true, route: 'owner', isOwner: true });

    const wrongPrefix = await authorizeCommand({
      store,
      userId: OWNER,
      ownerId: OWNER,
      prefix: ',',
      command: 'ping',
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(wrongPrefix).toEqual({ allowed: false, route: 'owner', isOwner: true });
  });

  it('exempts sudoers from ignored chats while blocking share and grant users', async () => {
    const store = makeMockAccessStore({
      sudoers: [SUDO],
      shareUsers: [SHARE],
      grants: [[GRANTEE, 'ping']],
      ignoredChats: [IGNORED_CHAT],
    });

    const sudoDecision = await authorizeCommand({
      store,
      userId: SUDO,
      ownerId: OWNER,
      prefix: ',',
      command: 'ping',
      chatId: IGNORED_CHAT,
      policy: { sudo: true, share: true, grantable: true },
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(sudoDecision).toEqual({ allowed: true, route: 'sudo', isOwner: false });

    const shareBlocked = await authorizeCommand({
      store,
      userId: SHARE,
      ownerId: OWNER,
      prefix: '#',
      command: 'ping',
      chatId: IGNORED_CHAT,
      policy: { sudo: true, share: true, grantable: true },
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(shareBlocked.allowed).toBe(false);

    const grantBlocked = await authorizeCommand({
      store,
      userId: GRANTEE,
      ownerId: OWNER,
      prefix: '?',
      command: 'ping',
      chatId: IGNORED_CHAT,
      policy: { sudo: true, share: true, grantable: true },
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(grantBlocked.allowed).toBe(false);
  });

  it('enforces route precedence sudo > share > grant and fails closed on errors', async () => {
    const store = makeMockAccessStore({
      sudoers: [SUDO],
      shareUsers: [SUDO, SHARE],
      grants: [
        [SUDO, 'ping'],
        [SHARE, 'ping'],
        [GRANTEE, 'eval'],
        [GRANTEE, 'spam'],
      ],
    });

    // Sudo beats share/grant
    const d1 = await authorizeCommand({
      store,
      userId: SUDO,
      ownerId: OWNER,
      prefix: ',',
      command: 'ping',
      policy: { sudo: true, share: true, grantable: true },
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(d1).toEqual({ allowed: true, route: 'sudo', isOwner: false });

    // Non-grantable command denies explicit grant
    const d2 = await authorizeCommand({
      store,
      userId: GRANTEE,
      ownerId: OWNER,
      prefix: ',',
      command: 'eval',
      policy: { sudo: true, share: false, grantable: false },
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(d2.allowed).toBe(false);

    // Grantable command allows explicit grant
    const d3 = await authorizeCommand({
      store,
      userId: GRANTEE,
      ownerId: OWNER,
      prefix: '?',
      command: 'spam',
      policy: { sudo: true, share: false, grantable: true },
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(d3).toEqual({ allowed: true, route: 'grant', isOwner: false });

    // Stranger denied
    const d4 = await authorizeCommand({
      store,
      userId: STRANGER,
      ownerId: OWNER,
      prefix: ',',
      command: 'ping',
      policy: { sudo: true, share: true, grantable: true },
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(d4.allowed).toBe(false);

    // Fail closed on DB failure
    const broken = makeMockAccessStore({ sudoers: [SUDO], throwOnCheck: true });
    const d5 = await authorizeCommand({
      store: broken,
      userId: SUDO,
      ownerId: OWNER,
      prefix: ',',
      command: 'ping',
      policy: { sudo: true, share: true, grantable: true },
      ownerPrefixes: '.$',
      delegatedPrefixes: ',#?',
    });
    expect(d5.allowed).toBe(false);
  });
});
