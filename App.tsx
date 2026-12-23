import React from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  createAuthClient,
  createMobileEngine,
  getOrCreateSingletonEngine,
  importSessionString,
  type INekoEngine,
} from './src/engine';
import { createNativeBridge } from './src/native';
import { getAllPublicPlugins } from './src/plugins';
import { AppNavigator, EngineProvider, colors } from './src/ui';

/**
 * Return the process-wide NekoUB engine singleton so swiping NekoUB from
 * Android Recents and reopening it re-attaches seamlessly to the live
 * background userbot with zero reconnect or state reset.
 */
export function getSharedMobileEngine(): INekoEngine {
  return getOrCreateSingletonEngine(() => {
    const nativeBridge = createNativeBridge();
    const plugins = getAllPublicPlugins();
    return createMobileEngine(nativeBridge, plugins);
  });
}

/**
 * NekoUB Android root entry point ("Twilight Neko" Edition).
 */
export default function App(): React.JSX.Element {
  const engine = getSharedMobileEngine();

  return (
    <SafeAreaProvider>
      <StatusBar style="light" backgroundColor={colors.canvas} />
      <EngineProvider
        engine={engine}
        createAuthClient={createAuthClient}
        importSessionString={importSessionString}
      >
        <AppNavigator />
      </EngineProvider>
    </SafeAreaProvider>
  );
}
