const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function readEnvFallback(key) {
  if (process.env[key]) return process.env[key];
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return '';
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      if (k !== key) continue;
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      return val;
    }
  } catch {
    return '';
  }
  return '';
}

module.exports = () => {
  const base = require('./app.json');
  const passphrase = readEnvFallback('NEKOUB_LOCKED_PLUGIN_PASSPHRASE').trim();
  const lockedPluginPassphraseHash = passphrase
    ? crypto.createHash('sha256').update(passphrase, 'utf8').digest('hex')
    : '';
  const restrictedChatsPassphrase = readEnvFallback('NEKOUB_RESTRICTED_CHATS_PASSPHRASE').trim();
  const restrictedChatsPassphraseHash = restrictedChatsPassphrase
    ? crypto.createHash('sha256').update(restrictedChatsPassphrase, 'utf8').digest('hex')
    : '';
  const accessSharingPassphrase = readEnvFallback('NEKOUB_ACCESS_SHARING_PASSPHRASE').trim();
  const accessSharingPassphraseHash = accessSharingPassphrase
    ? crypto.createHash('sha256').update(accessSharingPassphrase, 'utf8').digest('hex')
    : '';

  return {
    ...base.expo,
    extra: {
      ...(base.expo.extra || {}),
      lockedPluginPassphraseHash,
      restrictedChatsPassphraseHash,
      accessSharingPassphraseHash,
    },
  };
};
