import type { Plugin } from '../../engine/types';
import { aiPlugin } from './ai';
import { translatePlugin } from './translate';
import { webPlugin } from './web';

export { aiPlugin } from './ai';
export { translatePlugin } from './translate';
export { webPlugin } from './web';

export function getAiWebPlugins(): Plugin[] {
  return [aiPlugin, webPlugin, translatePlugin];
}
