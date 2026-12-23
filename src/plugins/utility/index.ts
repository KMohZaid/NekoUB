import type { Plugin } from '../../engine/types';
import { demoPlugin } from './demo';
import { evalPlugin } from './eval';
import { execPlugin } from './exec';
import { idPlugin } from './id';
import { infoPlugin } from './info';
import { jsonPlugin } from './json';
import { killPlugin } from './kill';
import { namePlugin } from './name';
import { sangmataPlugin } from './sangmata';
import { savePlugin } from './save';
import { spamPlugin } from './spam';

export { demoPlugin } from './demo';
export { evalPlugin } from './eval';
export { execPlugin } from './exec';
export { idPlugin } from './id';
export { infoPlugin } from './info';
export { jsonPlugin } from './json';
export { killPlugin } from './kill';
export { namePlugin } from './name';
export { sangmataPlugin } from './sangmata';
export { savePlugin } from './save';
export { spamPlugin } from './spam';

export function getUtilityPlugins(): Plugin[] {
  return [
    evalPlugin,
    execPlugin,
    killPlugin,
    idPlugin,
    infoPlugin,
    jsonPlugin,
    namePlugin,
    sangmataPlugin,
    savePlugin,
    spamPlugin,
    demoPlugin,
  ];
}
