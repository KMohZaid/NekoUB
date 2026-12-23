// Polyfills MUST execute before any React Native, Expo, or @mtcute/* module is imported
import './src/platform/rn/polyfills';

import { registerRootComponent } from 'expo';
import App from './App';

registerRootComponent(App);
