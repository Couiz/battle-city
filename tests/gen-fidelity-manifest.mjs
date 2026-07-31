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
  // Stałe fizyki zweryfikowane względem disassembly oryginału
  // (docs/nes-physics-reference.md). Wartości w jednostkach silnika,
  // obok źródło w klatkach NES i adres procedury w ROM.
  physics: {
    speedPlayer: { value: 0.045, nesPxPerFrame: 0.75, rom: '$DC09' },
    speedBasic: { value: 0.03, nesPxPerFrame: 0.5, rom: '$DC2D' },
    speedFast: { value: 0.06, nesPxPerFrame: 1, rom: '$DC29' },
    speedPower: { value: 0.03, nesPxPerFrame: 0.5, rom: '$DC2D' },
    speedArmor: { value: 0.03, nesPxPerFrame: 0.5, rom: '$DC2D' },
    bulletSpeed: { value: 0.12, nesPxPerFrame: 2, rom: '$E063' },
    bulletSpeedFast: { value: 0.24, nesPxPerFrame: 4, rom: '$E051' },
    shieldMs: { value: 10666.666667, nesFrames: 640, rom: '$E9F0' },
    clockFreezeMs: { value: 10666.666667, nesFrames: 640, rom: '$E9F5' },
    shovelMs: { value: 21333.333333, nesFrames: 1280, rom: '$E9FB' },
    spawnShieldMs: { value: 3200, nesFrames: 192, rom: '$E3C1' },
    aiShootChance: { value: 0.03125, nesNote: '1/32 na klatkę', rom: '$E174' },
    spawnIntervalStage1Ms: { value: 3100, nesFormula: '190-4*stage', rom: '$C39C' },
    spawnIntervalStage35Ms: { value: 833.333333, nesFormula: '190-4*stage', rom: '$C39C' },
  },
};
writeFileSync(new URL('./fidelity-manifest.json', import.meta.url),
  `${JSON.stringify(manifest, null, 2)}\n`);
console.log('zapisano tests/fidelity-manifest.json');
