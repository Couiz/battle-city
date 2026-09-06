import { readFileSync } from 'node:fs';
import init from '../../pkg/tank_core.js';

let ready;

export function loadCore() {
  // Target web wymaga w Node jawnego przekazania bajtów modułu WASM.
  ready ??= init({
    module_or_path: readFileSync(new URL('../../pkg/tank_core_bg.wasm', import.meta.url)),
  });
  return ready;
}
