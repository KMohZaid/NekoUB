#!/usr/bin/env node
/**
 * Sends a rich Telegram release message (+ APK document when <= 49 MB)
 * inspired by @entinyGramCI, using the Telegram Bot API.
 *
 * Required env:
 *   TELEGRAM_BOT_TOKEN
 *   TELEGRAM_CHAT_ID
 *   APK_PATH
 *   VERSION_NAME
 *   VERSION_CODE
 * Optional env:
 *   APK_SHA256
 *   CERT_SHA256
 *   RELEASE_NOTES       (raw markdown; falls back to CHANGELOG.md)
 *   RELEASE_URL         (GitHub Release URL)
 *   COMPARE_URL         (GitHub compare diff URL)
 *   REPO_URL            (default: https://github.com/KMohZaid/NekoUB)
 *   PRERELEASE          ('true' | 'false')
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  escapeHtml,
  extractChangelogSection,
  markdownBulletsToTelegramHtml,
} from './extract-changelog.mjs';
import { RELEASE_NOTICE_TELEGRAM_HTML } from './release-notice.mjs';

const MAX_CAPTION_LEN = 1020;
const BOT_API_MAX_BYTES = 49 * 1024 * 1024;

function plainTextLength(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&').length;
}

function formatBytesMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildCaption({
  versionName,
  versionCode,
  prerelease,
  notesHtml,
  sizeLabel,
  sha256,
  certSha256,
  releaseUrl,
  compareUrl,
  repoUrl,
}) {
  const tagLabel = prerelease ? 'pre-release' : 'release';
  const header = `<b>🐱 NekoUB v${escapeHtml(versionName)}</b> · <code>${escapeHtml(versionCode)}</code> (${tagLabel})`;

  const links = [];
  if (releaseUrl) links.push(`<a href="${escapeHtml(releaseUrl)}">GitHub Release</a>`);
  if (compareUrl) links.push(`<a href="${escapeHtml(compareUrl)}">Full Diff</a>`);
  if (repoUrl) links.push(`<a href="${escapeHtml(repoUrl)}">Repository</a>`);

  const metaLines = [
    `<b>Package:</b> <code>dev.kmohzaid.nekoub</code> · arm64-v8a · ${escapeHtml(sizeLabel)}`,
  ];
  if (sha256) {
    metaLines.push(`<b>SHA-256:</b> <code>${escapeHtml(sha256.slice(0, 16))}…</code>`);
  }
  if (certSha256) {
    metaLines.push(`<b>Cert:</b> <code>${escapeHtml(certSha256.slice(0, 23))}…</code>`);
  }
  if (links.length > 0) {
    metaLines.push(links.join(' · '));
  }
  metaLines.push(prerelease ? '#prerelease #NekoUB' : '#release #NekoUB');

  const footer = metaLines.join('\n');
  const notesPrefix = '<b>What’s New</b>\n<blockquote expandable>';
  const notesSuffix = '</blockquote>';
  const noticeBlock = RELEASE_NOTICE_TELEGRAM_HTML;

  const fixedPlainLen = plainTextLength(
    `${header}\n\n${notesPrefix}${notesSuffix}\n\n${noticeBlock}\n\n${footer}`,
  );
  const budget = Math.max(80, MAX_CAPTION_LEN - fixedPlainLen);

  let body = notesHtml || '– Maintenance release &amp; stability improvements';
  if (plainTextLength(body) > budget) {
    // Truncate cleanly at a line boundary without breaking HTML tags
    const kept = [];
    let used = 0;
    for (const line of body.split('\n')) {
      const lineLen = plainTextLength(line);
      if (used + lineLen + 3 > budget) break;
      kept.push(line);
      used += lineLen + 1;
    }
    body =
      kept.length > 0
        ? `${kept.join('\n')}\n…`
        : `${escapeHtml(body.replace(/<[^>]+>/g, '').slice(0, budget - 2))}…`;
  }

  return `${header}\n\n${notesPrefix}${body}${notesSuffix}\n\n${noticeBlock}\n\n${footer}`;
}

async function callTelegram(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    body,
  });
  const json = await res.json();
  if (!res.ok || !json.ok) {
    throw new Error(`Telegram ${method} failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return json.result;
}

async function main() {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  const apkPath = (process.env.APK_PATH || '').trim();
  const versionName = (process.env.VERSION_NAME || '').trim();
  const versionCode = (process.env.VERSION_CODE || '').trim();
  const sha256 = (process.env.APK_SHA256 || '').trim();
  const certSha256 = (process.env.CERT_SHA256 || '').trim();
  const releaseUrl = (process.env.RELEASE_URL || '').trim();
  const compareUrl = (process.env.COMPARE_URL || '').trim();
  const repoUrl = (process.env.REPO_URL || 'https://github.com/KMohZaid/NekoUB').trim();
  const prerelease = process.env.PRERELEASE === 'true';

  if (!token || !chatId) {
    throw new Error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must be set.');
  }
  if (!apkPath || !fs.existsSync(apkPath)) {
    throw new Error(`APK not found at APK_PATH=${apkPath}`);
  }

  let rawNotes = (process.env.RELEASE_NOTES || '').trim();
  if (!rawNotes && fs.existsSync('CHANGELOG.md')) {
    rawNotes = extractChangelogSection(fs.readFileSync('CHANGELOG.md', 'utf8'), versionName);
  }
  const notesHtml = markdownBulletsToTelegramHtml(rawNotes);

  const stat = fs.statSync(apkPath);
  const caption = buildCaption({
    versionName,
    versionCode,
    prerelease,
    notesHtml,
    sizeLabel: formatBytesMb(stat.size),
    sha256,
    certSha256,
    releaseUrl,
    compareUrl,
    repoUrl,
  });

  const buttons = [];
  if (releaseUrl) {
    buttons.push({ text: '📦 GitHub Release', url: releaseUrl });
  }
  if (compareUrl) {
    buttons.push({ text: '🔍 Diff', url: compareUrl });
  }
  const replyMarkup =
    buttons.length > 0 ? JSON.stringify({ inline_keyboard: [buttons] }) : null;

  if (stat.size <= BOT_API_MAX_BYTES) {
    const fileBytes = fs.readFileSync(apkPath);
    const fileName = path.basename(apkPath);
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('caption', caption);
    form.append('parse_mode', 'HTML');
    if (replyMarkup) form.append('reply_markup', replyMarkup);
    form.append(
      'document',
      new Blob([fileBytes], { type: 'application/vnd.android.package-archive' }),
      fileName,
    );

    const msg = await callTelegram(token, 'sendDocument', form);
    console.log(`Telegram sendDocument succeeded: message_id=${msg.message_id} (${fileName}, ${formatBytesMb(stat.size)})`);
  } else {
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append(
      'text',
      `${caption}\n\n<i>APK (${formatBytesMb(stat.size)}) exceeds the 50 MB Bot API upload limit — download directly from GitHub Release above.</i>`,
    );
    form.append('parse_mode', 'HTML');
    form.append('disable_web_page_preview', 'true');
    if (replyMarkup) form.append('reply_markup', replyMarkup);

    const msg = await callTelegram(token, 'sendMessage', form);
    console.log(`Telegram sendMessage fallback succeeded: message_id=${msg.message_id}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
