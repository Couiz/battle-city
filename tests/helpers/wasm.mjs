// The web target needs the .wasm bytes passed explicitly when initialized in Node.
import { readFileSync } from 'node:fs';
import { initCore } from '../../js/core.js';

let ready;

export function loadCore() {
  ready ??= initCore(readFileSync(new URL('../../pkg/tank_core_bg.wasm', import.meta.url)));
  return ready;
}
