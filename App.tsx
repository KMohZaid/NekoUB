import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';

/**
 * Bootstrap placeholder root component.
 * Replaced by Worker 5 (rn-ui-branding) with full Twilight Neko navigation & screens.
 */
export default function App(): React.JSX.Element {
  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      <Text style={styles.title}>NekoUB</Text>
      <Text style={styles.subtitle}>Nya~ Initializing userbot engine...</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0E0C16',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  title: {
    color: '#F472B6',
    fontSize: 28,
    fontWeight: '700',
    marginBottom: 8,
  },
  subtitle: {
    color: '#C4B5FD',
    fontSize: 15,
  },
});
