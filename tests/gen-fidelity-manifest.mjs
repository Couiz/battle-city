// tests/gen-fidelity-manifest.mjs — regeneruje manifest wierności.
// Uruchamiaj WYŁĄCZNIE po wzrokowej weryfikacji danych względem oryginału:
//   node tests/gen-fidelity-manifest.mjs
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { PALETTE, BITMAPS, DIRECTIONAL } from '../js/sprites.js';
import { STAGE_MAPS } from '../js/levels-data.js';

const sha = (text) => createHash('sha256').update(text).digest('hex');

// UNROTATED świadomie poza manifestem: to zbiór wyliczany z kluczy TITLE_BITMAPS,
// czyli podzbiór kluczy BITMAPS, a te są w manifeście porównywane co do nazwy.
// Zamrażanie go dublowałoby tę samą informację, nie wnosząc żadnych pikseli.
const manifest = {
  palette: PALETTE,
  bitmaps: Object.fromEntries(Object.entries(BITMAPS)
    .map(([name, rows]) => [name, sha(rows.join('\n'))])),
  directional: Object.fromEntries(Object.entries(DIRECTIONAL)
    .map(([name, variants]) => [name, variants.map((rows) => sha(rows.join('\n')))])),
  maps: STAGE_MAPS.map((map) => sha(map)),
};
writeFileSync(new URL('./fidelity-manifest.json', import.meta.url),
  `${JSON.stringify(manifest, null, 2)}\n`);
console.log('zapisano tests/fidelity-manifest.json');
