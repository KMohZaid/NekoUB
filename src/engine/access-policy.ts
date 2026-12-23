import type { AccessRoute, AccessStore, CommandAccessPolicy } from './types';

export interface AccessDecision {
  readonly allowed: boolean;
  readonly route: AccessRoute | 'delegated' | '';
  readonly isOwner: boolean;
}

export interface AuthorizeCommandParams {
  store: AccessStore | null;
  userId: number | null;
  ownerId: number | null;
  prefix: string;
  command: string;
  chatId?: number | null;
  policy?: CommandAccessPolicy;
  ownerPrefixes: string | readonly string[];
  delegatedPrefixes: string | readonly string[];
}

function toPrefixSet(prefixes: string | readonly string[]): Set<string> {
  if (typeof prefixes === 'string') {
    return new Set([...prefixes].filter((ch) => ch.length > 0));
  }
  return new Set(prefixes.filter((p) => p.length > 0));
}

/**
 * Strip ALL configured owner & delegated prefix characters when normalizing
 * command names (for `.grant`, `.revoke`, and help lookups).
 */
export function normalizeCommandName(
  rawName: string,
  ownerPrefixes = '.$',
  delegatedPrefixes = ',#?',
): string {
  const allPrefixes = new Set([...ownerPrefixes, ...delegatedPrefixes]);
  let cleaned = rawName.trim();
  while (cleaned.length > 0 && allPrefixes.has(cleaned[0])) {
    cleaned = cleaned.slice(1);
  }
  return cleaned.split('@', 1)[0].trim().toLowerCase();
}

/**
 * Centralized command authorization policy shared by runtime dispatch and `.help`.
 *
 * Exact rules (matching NekoUB `core/access/policy.py`):
 *  1. Missing `userId` -> deny.
 *  2. Owner (`userId === ownerId`) -> allow iff `prefix ∈ ownerPrefixes` (never ignored).
 *  3. Non-owner must use `prefix ∈ delegatedPrefixes` and have a live `store`.
 *  4. Ignored chats block `share` and `grant` users, but sudoers are EXEMPT.
 *  5. Precedence: `sudo` > `share` > `grant`.
 *  6. On any store/DB error -> fail closed (deny silently).
 */
export async function authorizeCommand(
  params: AuthorizeCommandParams,
): Promise<AccessDecision> {
  const {
    store,
    userId,
    ownerId,
    prefix,
    command,
    chatId = null,
    policy,
    ownerPrefixes,
    delegatedPrefixes,
  } = params;

  if (userId === null || userId === undefined) {
    return { allowed: false, route: '', isOwner: false };
  }

  const ownerSet = toPrefixSet(ownerPrefixes);
  if (ownerId !== null && userId === ownerId) {
    return {
      allowed: ownerSet.has(prefix),
      route: 'owner',
      isOwner: true,
    };
  }

  const delegatedSet = toPrefixSet(delegatedPrefixes);
  if (!delegatedSet.has(prefix) || !store) {
    return { allowed: false, route: '', isOwner: false };
  }

  const ownerOnly = Boolean(policy?.ownerOnly);
  const allowSudo = !ownerOnly && (policy?.sudo ?? true);
  const allowShare = !ownerOnly && (policy?.share ?? false);
  const allowGrant = !ownerOnly && (policy?.grantable ?? true);

  try {
    const isSudoer = await store.isSudoer(userId);
    if (chatId !== null && !isSudoer) {
      const ignored = await store.isIgnoredChat(chatId);
      if (ignored) {
        return { allowed: false, route: 'delegated', isOwner: false };
      }
    }

    const canSudo = allowSudo && isSudoer;
    const canShare = allowShare && (await store.isShareUser(userId));
    const canGrant = allowGrant && (await store.hasGrant(userId, command.toLowerCase()));
    const allowed = canSudo || canShare || canGrant;

    const route: AccessDecision['route'] = canSudo
      ? 'sudo'
      : canShare
        ? 'share'
        : canGrant
          ? 'grant'
          : 'delegated';

    return { allowed, route, isOwner: false };
  } catch {
    // Fail closed on any storage error
    return { allowed: false, route: 'delegated', isOwner: false };
  }
}
