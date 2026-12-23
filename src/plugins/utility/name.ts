import type { Plugin } from '../../engine/types';
import { errorMessage, escapeHtml, fullName } from '../core/helpers';

let lockChain: Promise<void> = Promise.resolve();

function withNameLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = lockChain;
  let release!: () => void;
  lockChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  return prev.then(fn).finally(() => release());
}

/**
 * Validate a Telegram first name:
 * - 1..64 Unicode code points
 * - No control (Cc), surrogate (Cs), line separator (Zl), or paragraph separator (Zp) chars
 * - Not composed solely of format (Cf) / space separator (Zs) chars
 */
export function isValidFirstName(name: string): boolean {
  if (!name) return false;
  const codePoints = Array.from(name);
  if (codePoints.length < 1 || codePoints.length > 64) return false;

  // Reject lone surrogates
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = name.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      } else {
        return false;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }

  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) return false;
  if (/^[\p{Cf}\p{Zs}]+$/u.test(name)) return false;
  return true;
}

export const namePlugin: Plugin = {
  id: 'name',
  displayName: 'Profile Name',
  category: 'Utility',
  description: 'Set or restore your Telegram profile name.',
  commands: [
    {
      trigger: 'name',
      description:
        'Set your first name temporarily. Run without arguments to restore your saved first and last names. Use -p to set a permanent first name and clear the backup.',
      usage: '{cmd} [-p] [first name]',
      examples: [
        { command: '{cmd} Zaidu 🛸', description: 'Temporarily change first name (backs up original).' },
        { command: '{cmd}', description: 'Restore your backed-up original first and last name.' },
        { command: '{cmd} -p Zaidu 🛸', description: 'Set first name permanently and clear backup.' },
      ],
      ownerOnly: true,
      sudo: false,
      share: false,
      grantable: false,
      async handler(ctx) {
        if (!ctx.actorIsOwner || ctx.senderId == null) return;

        const rawName = ctx.argsText.trim();
        const match = rawName.match(/^(\S+)(?:\s+([\s\S]*))?$/);
        const permanent = match != null && match[1] === '-p';
        if (permanent && (!match[2] || !match[2].trim())) {
          await ctx.edit('Usage: .name -p <first name>', { parseMode: 'disabled' });
          return;
        }
        const firstName = permanent ? match[2].trim() : rawName;

        if (firstName && !isValidFirstName(firstName)) {
          await ctx.edit('Enter a first name with 1–64 characters on one line.', {
            parseMode: 'disabled',
          });
          return;
        }

        const store = ctx.engine.stores?.access;
        if (!store) {
          await ctx.edit('Could not access your saved name. Retry the command.', {
            parseMode: 'disabled',
          });
          return;
        }

        let errMsg: string | null = null;
        let restoredName: string | null = null;

        await withNameLock(async () => {
          try {
            if (!firstName) {
              const saved = await store.getSavedProfileName(ctx.senderId!);
              if (!saved) {
                errMsg = 'No saved name to restore.';
                return;
              }
              await ctx.client.updateProfile({
                firstName: saved.firstName,
                lastName: saved.lastName ?? '',
              });
              restoredName = fullName(saved.firstName, saved.lastName);
            } else {
              const current = await ctx.client.getMe(true);
              if (!permanent) {
                await store.saveProfileNameIfAbsent(
                  current.id,
                  current.firstName,
                  current.lastName,
                );
              }
              if (current.firstName !== firstName) {
                await ctx.client.updateProfile({ firstName });
              }
              if (permanent) {
                await store.deleteSavedProfileName(current.id);
              }
            }
          } catch (err) {
            ctx.log('ERROR', `Profile name update failed: ${errorMessage(err)}`);
            errMsg = `Telegram could not update your profile. ${errorMessage(err)}`;
          }
        });

        if (errMsg !== null) {
          await ctx.edit(errMsg, { parseMode: 'disabled' });
          return;
        }

        const response =
          restoredName !== null
            ? `Restored name: <code>${escapeHtml(restoredName)}</code>`
            : permanent
              ? `Set your first name permanently to ${firstName}.`
              : `Set your first name to ${firstName}.`;
        const parseMode = restoredName !== null ? 'html' : 'disabled';

        const reacted = await ctx.react('👍').catch(() => false);
        if (reacted) {
          if (restoredName !== null) {
            await ctx.send(response, { replyTo: ctx.message, parseMode });
          }
          return;
        }

        await ctx.edit(response, { parseMode });
      },
    },
  ],
};
