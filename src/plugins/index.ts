import type { Plugin } from '../engine/types';
import { getCoreToolsPlugins } from './core';
import { getMediaStickerPlugins } from './media-stickers';

/**
 * Returns all 24 public NekoUB plugins (21 core/utility/productivity/AI-web + 3 media/sticker).
 * Private plugins are intentionally excluded.
 */
export function getAllPublicPlugins(): Plugin[] {
  return [...getCoreToolsPlugins(), ...getMediaStickerPlugins()];
}

export const ALL_PUBLIC_PLUGINS: readonly Plugin[] = getAllPublicPlugins();
