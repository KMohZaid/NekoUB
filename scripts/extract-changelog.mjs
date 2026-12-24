#!/usr/bin/env node
/**
 * Extracts a version's changelog bullets from CHANGELOG.md.
 *
 * Usage:
 *   node scripts/extract-changelog.mjs --version 2.2.0 [--format markdown|html]
 */
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const out = { version: '', format: 'markdown', file: 'CHANGELOG.md' };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--version' && argv[i + 1]) out.version = argv[++i];
    else if (arg === '--format' && argv[i + 1]) out.format = argv[++i];
    else if (arg === '--file' && argv[i + 1]) out.file = argv[++i];
  }
  return out;
}

export function extractChangelogSection(changelogText, version) {
  const cleanVer = (version || '').replace(/^v/i, '').trim();
  const lines = changelogText.split(/\r?\n/);

  let collecting = false;
  const collected = [];

  for (const line of lines) {
    const headerMatch = /^##\s+\[?([^\]\s]+)\]?/.exec(line.trim());
    if (headerMatch) {
      const headingVer = headerMatch[1].replace(/^v/i, '').trim();
      if (collecting) break;
      if (!cleanVer || headingVer === cleanVer) {
        collecting = true;
        continue;
      }
    } else if (collecting) {
      collected.push(line);
    }
  }

  // Fallback to the first `## [...]` section if exact version wasn't found
  if (collected.length === 0 && cleanVer) {
    return extractChangelogSection(changelogText, '');
  }

  return collected.join('\n').trim();
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function markdownBulletsToTelegramHtml(md) {
  return md
    .split(/\r?\n/)
    .map((raw) => raw.trim())
    .filter(Boolean)
    .map((line) => {
      const cleaned = line.replace(/^[-*•]\s+/, '– ');
      // Escape HTML first, then convert inline `code` and **bold**
      let html = escapeHtml(cleaned);
      html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
      html = html.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
      return html;
    })
    .join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv);
  const changelogPath = path.resolve(process.cwd(), args.file);
  const text = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '';
  const section = extractChangelogSection(text, args.version);

  if (args.format === 'html') {
    process.stdout.write(markdownBulletsToTelegramHtml(section));
  } else {
    process.stdout.write(section);
  }
}
