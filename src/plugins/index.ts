import type { Plugin } from '../engine/types';

/**
 * Central static registry of all 24 public NekoUB plugins.
 * Populated during Phase 3 integration once plugin workers complete.
 */
export const ALL_PUBLIC_PLUGINS: readonly Plugin[] = [];
