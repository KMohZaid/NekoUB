import React, { useMemo } from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { createAuthClient, createMobileEngine, importSessionString } from './src/engine';
import { createNativeBridge } from './src/native';
import { getAllPublicPlugins } from './src/plugins';
import { AppNavigator, EngineProvider, colors } from './src/ui';

/**
 * NekoUB Android root entry point ("Twilight Neko" Edition).
 *
 * Wires the portable MTProto/plugin engine, Android native bridge,
 * and all 24 public plugins into the reactive mobile UI.
 */
export default function App(): React.JSX.Element {
  const engine = useMemo(() => {
    const nativeBridge = createNativeBridge();
    const plugins = getAllPublicPlugins();
    return createMobileEngine(nativeBridge, plugins);
  }, []);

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
