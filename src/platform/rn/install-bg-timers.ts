import { installAndroidBackgroundTimers } from './bg-timers';

// Side-effect module imported before App / @mtcute/core so native Android timers
// replace globalThis.setTimeout / setInterval before any module caches them.
installAndroidBackgroundTimers();
