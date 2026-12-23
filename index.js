// Polyfills MUST execute before any React Native, Expo, or @mtcute/* module is imported
import './src/platform/rn/polyfills';
// Install native Android background-safe timers before @mtcute/core / App imports
import './src/platform/rn/install-bg-timers';

import { AppRegistry } from 'react-native';
import { registerRootComponent } from 'expo';
import App from './App';

// Persistent HeadlessJS task invoked by NekoForegroundModule while the userbot service runs
// so React Native's JavaTimerManager never suspends JS execution when MainActivity is backgrounded.
AppRegistry.registerHeadlessTask('NekoUBKeepAlive', () => () => new Promise(() => {}));

registerRootComponent(App);
