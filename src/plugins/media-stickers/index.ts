/**
 * Media & Sticker plugins barrel export.
 * Exports `getMediaStickerPlugins(): Plugin[]` for clean registration in `src/plugins/index.ts`.
 */
import type { Plugin } from '../../engine/types';
import { createStickerPlugin } from './sticker';
import { createTtsPlugin } from './tts';
import { createVoiceNotePlugin } from './voice_note';

export { createStickerPlugin } from './sticker';
export { createTtsPlugin } from './tts';
export { createVoiceNotePlugin } from './voice_note';

export function getMediaStickerPlugins(): Plugin[] {
  return [
    createStickerPlugin(),
    createTtsPlugin(),
    createVoiceNotePlugin(),
  ];
}
