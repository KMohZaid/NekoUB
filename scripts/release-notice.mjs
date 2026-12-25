#!/usr/bin/env node
/**
 * Shared release disclaimer appended below changelogs across GitHub Releases,
 * in-app update changelogs (`release-metadata/latest.json`), and Telegram posts.
 *
 * Usage:
 *   node scripts/release-notice.mjs --format markdown|plain|telegram
 */

export const RELEASE_NOTICE_MARKDOWN = [
  '> [!WARNING]',
  '> **Notice — Use at Your Own Risk**',
  '>',
  '> You alone are responsible for any warning, restriction, ban, or account suspension you may receive from misusing or abusively using this app — no one else. Everything has been stated openly here and in the app, so please read carefully and use it at your own risk before blaming the developer.',
].join('\n');

export const RELEASE_NOTICE_PLAIN = [
  '⚠️ Notice — Use at Your Own Risk:',
  'You alone are responsible for any warning, restriction, ban, or account suspension you may receive from misusing or abusively using this app — no one else. Everything has been stated openly here and in the app, so please read carefully and use it at your own risk before blaming the developer.',
].join('\n');

export const RELEASE_NOTICE_TELEGRAM_HTML =
  '⚠️ <b>Notice — Use at Your Own Risk:</b> You alone are responsible for any warning, ban, or account suspension from abusive use of this app — no one else. Everything is stated openly, so read carefully before blaming the developer.';

if (import.meta.url === `file://${process.argv[1]}`) {
  let format = 'markdown';
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--format' && process.argv[i + 1]) {
      format = process.argv[++i];
    }
  }
  if (format === 'plain') {
    process.stdout.write(RELEASE_NOTICE_PLAIN);
  } else if (format === 'telegram') {
    process.stdout.write(RELEASE_NOTICE_TELEGRAM_HTML);
  } else {
    process.stdout.write(RELEASE_NOTICE_MARKDOWN);
  }
}
