const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Required for @mtcute/core, @noble/ciphers, and @noble/hashes package.json "exports" subpaths
config.resolver.unstable_enablePackageExports = true;

module.exports = config;
