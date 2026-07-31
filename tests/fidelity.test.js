// tests/fidelity.test.js — zamrożenie danych graficznych zweryfikowanych
// względem oryginału. Rozbieżność = przypadkowa zmiana pikseli; jeśli zmiana
// jest zamierzona i zweryfikowana wzrokowo, przegeneruj manifest generatorem
// (node tests/gen-fidelity-manifest.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PALETTE, BITMAPS, DIRECTIONAL } from '../js/sprites.js';
import { STAGE_MAPS } from '../js/levels-data.js';

const manifest = JSON.parse(readFileSync(new URL('./fidelity-manifest.json', import.meta.url)));
const sha = (text) => createHash('sha256').update(text).digest('hex');

test('paleta zgodna z manifestem wierności', () => {
  assert.deepEqual(PALETTE, manifest.palette);
});

test('każda bitmapa zgodna z manifestem wierności', () => {
  assert.deepEqual(Object.keys(BITMAPS).sort(), Object.keys(manifest.bitmaps).sort());
  for (const [name, rows] of Object.entries(BITMAPS)) {
    assert.equal(sha(rows.join('\n')), manifest.bitmaps[name], name);
  }
});

test('każdy sprite kierunkowy zgodny z manifestem wierności', () => {
  assert.deepEqual(Object.keys(DIRECTIONAL).sort(), Object.keys(manifest.directional).sort());
  for (const [name, variants] of Object.entries(DIRECTIONAL)) {
    assert.equal(variants.length, manifest.directional[name].length, name);
    variants.forEach((rows, i) => assert.equal(sha(rows.join('\n')), manifest.directional[name][i], `${name}#${i}`));
  }
});

test('wszystkie 35 map zgodne z manifestem wierności', () => {
  assert.equal(STAGE_MAPS.length, 35);
  assert.equal(manifest.maps.length, 35);
  STAGE_MAPS.forEach((map, i) => assert.equal(sha(map), manifest.maps[i], `plansza ${i + 1}`));
});
