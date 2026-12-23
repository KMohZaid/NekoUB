// Polyfills MUST execute before any React Native, Expo, or @mtcute/* module is imported
import './src/platform/rn/polyfills';
// Install native Android background-safe timers before @mtcute/core / App imports
import './src/platform/rn/install-bg-timers';

import { AppRegistry, Platform } from 'react-native';
import { registerRootComponent } from 'expo';
import App, { getSharedMobileEngine } from './App';

// Persistent HeadlessJS task invoked by NekoForegroundModule while the userbot service runs
// so React Native's JavaTimerManager never suspends JS execution when MainActivity is backgrounded.
AppRegistry.registerHeadlessTask('NekoUBKeepAlive', () => () => new Promise(() => {}));

// If Android relaunched the process headlessly (e.g. START_STICKY after OOM or BOOT_COMPLETED
// auto-start) while NekoForegroundService is already running, boot the singleton engine
// automatically even before the user opens MainActivity.
if (Platform.OS === 'android') {
  setTimeout(() => {
    void (async () => {
      try {
        const engine = getSharedMobileEngine();
        if (engine.state !== 'stopped') return;
        const fgRunning = await engine.native.foregroundService.isRunning().catch(() => false);
        if (!fgRunning) return;
        const cfg = await engine.stores.settings.load();
        if (cfg.sessionString.trim() && engine.state === 'stopped') {
          await engine.start('device rebooted');
        }
      } catch {
        // Non-fatal; UI mount will handle startup cleanly
      }
    })();
  }, 400);
}

registerRootComponent(App);
