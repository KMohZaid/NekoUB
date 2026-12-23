import type { Plugin } from '../../engine/types';
import { automessagesPlugin } from './automessages';
import { todoistPlugin } from './todoist';

export { automessagesPlugin } from './automessages';
export { todoistPlugin } from './todoist';

export function getProductivityPlugins(): Plugin[] {
  return [automessagesPlugin, todoistPlugin];
}
