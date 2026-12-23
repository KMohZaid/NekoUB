import type {
  CredentialPresetId,
  CredentialPresetOption,
  CustomApiConfig,
  ResolvedCredentials,
} from './types';

export const CREDENTIAL_PRESETS: readonly CredentialPresetOption[] = [
  {
    id: 'telegram-desktop',
    label: 'Telegram Desktop',
    description: 'Uses Telegram’s open-source Desktop client keys. Recommended for userbots.',
    recommended: true,
    apiId: 2040,
    apiHash: 'b18441a1ff607e10a989891a5462e627',
    initConnectionOptions: {
      deviceModel: 'Desktop',
      systemVersion: 'Linux',
      appVersion: '5.10.0',
      langPack: 'tdesktop',
      langCode: 'en',
      systemLangCode: 'en',
    },
  },
  {
    id: 'telegram-web',
    label: 'Telegram Web',
    description: 'Uses Telegram’s open-source Web client keys. Smooth QR and phone login.',
    apiId: 2496,
    apiHash: '8da85b0d5bfe62527e5b244c209159c3',
    initConnectionOptions: {
      deviceModel: 'Chrome',
      systemVersion: 'Web',
      appVersion: '10.9.0 A',
      langPack: 'weba',
      langCode: 'en',
      systemLangCode: 'en',
    },
  },
  {
    id: 'custom',
    label: 'Custom API ID & Hash',
    note: 'Use custom if you want to be safe',
    description: 'Enter your own keys from my.telegram.org for full control.',
  },
];

export function getAvailablePresets(): readonly CredentialPresetOption[] {
  return CREDENTIAL_PRESETS;
}

export function getDefaultPresetId(): CredentialPresetId {
  return 'telegram-desktop';
}

export function resolveClientCredentials(
  presetId: CredentialPresetId,
  customApi?: CustomApiConfig,
): ResolvedCredentials {
  if (presetId === 'custom') {
    const rawId = customApi?.apiId.trim() ?? '';
    const rawHash = customApi?.apiHash.trim() ?? '';
    const apiId = Number(rawId);

    if (!Number.isInteger(apiId) || apiId <= 0) {
      throw new Error('Please enter a valid numeric API ID from my.telegram.org.');
    }
    if (!/^[a-fA-F0-9]{16,64}$/.test(rawHash) && rawHash.length < 16) {
      throw new Error('Please enter a valid API Hash from my.telegram.org.');
    }

    const initConnectionOptions: ResolvedCredentials['initConnectionOptions'] = {};
    if (customApi?.deviceModel?.trim()) initConnectionOptions.deviceModel = customApi.deviceModel.trim();
    if (customApi?.systemVersion?.trim()) initConnectionOptions.systemVersion = customApi.systemVersion.trim();
    if (customApi?.appVersion?.trim()) initConnectionOptions.appVersion = customApi.appVersion.trim();
    if (customApi?.langCode?.trim()) initConnectionOptions.langCode = customApi.langCode.trim();
    if (customApi?.langPack?.trim()) initConnectionOptions.langPack = customApi.langPack.trim();
    if (customApi?.systemLangCode?.trim()) initConnectionOptions.systemLangCode = customApi.systemLangCode.trim();

    return {
      apiId,
      apiHash: rawHash,
      initConnectionOptions:
        Object.keys(initConnectionOptions).length > 0 ? initConnectionOptions : undefined,
    };
  }

  const found =
    CREDENTIAL_PRESETS.find((item) => item.id === presetId) ?? CREDENTIAL_PRESETS[0];

  return {
    apiId: found.apiId!,
    apiHash: found.apiHash!,
    initConnectionOptions: found.initConnectionOptions,
  };
}
