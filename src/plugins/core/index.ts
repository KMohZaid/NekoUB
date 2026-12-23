import type { Plugin } from '../../engine/types';
import { alivePlugin } from './alive';
import { helpPlugin } from './help';
import { pingPlugin } from './ping';
import { reloadPlugin } from './reload';
import { sudoAndSharePlugin } from './sudo_and_share';
import { getUtilityPlugins } from '../utility';
import { getProductivityPlugins } from '../productivity';
import { getAiWebPlugins } from '../ai-web';

export { alivePlugin } from './alive';
export { helpPlugin } from './help';
export { pingPlugin } from './ping';
export { reloadPlugin } from './reload';
export { sudoAndSharePlugin } from './sudo_and_share';

export function getCorePlugins(): Plugin[] {
  return [alivePlugin, pingPlugin, reloadPlugin, helpPlugin, sudoAndSharePlugin];
}

/**
 * Convenience aggregator returning all 21 Core, Utility, Productivity, and AI/Web
 * plugins implemented in Phase 3c so `src/plugins/index.ts` can wire them cleanly.
 */
export function getCoreToolsPlugins(): Plugin[] {
  return [
    ...getCorePlugins(),
    ...getUtilityPlugins(),
    ...getProductivityPlugins(),
    ...getAiWebPlugins(),
  ];
}
