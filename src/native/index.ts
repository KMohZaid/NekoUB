export * from './types';
export { createMediaBridge } from './media-bridge';
export { createShellBridge } from './shell-bridge';
export {
  createForegroundServiceBridge,
  syncAutoStartOnBootPreference,
} from './foreground-service';

import type { INekoNativeBridge } from './types';
import { createMediaBridge } from './media-bridge';
import { createShellBridge } from './shell-bridge';
import { createForegroundServiceBridge } from './foreground-service';

export function createNativeBridge(): INekoNativeBridge {
  return {
    media: createMediaBridge(),
    shell: createShellBridge(),
    foregroundService: createForegroundServiceBridge(),
  };
}
