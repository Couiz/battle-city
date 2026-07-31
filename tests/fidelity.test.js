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
import {
  SPEED, BULLET_SPEED, BULLET_SPEED_FAST, SHIELD_MS, CLOCK_FREEZE_MS,
  SHOVEL_MS, SPAWN_SHIELD_MS, AI_SHOOT_CHANCE, spawnIntervalMs,
} from '../js/constants.js';

const manifest = JSON.parse(readFileSync(new URL('./fidelity-manifest.json', import.meta.url)));
const sha = (text) => createHash('sha256').update(text).digest('hex');
const closeTo = (actual, expected, name) => assert.ok(
  Math.abs(actual - expected) < 1e-6,
  `${name}: ${actual} ≠ ${expected} (manifest wierności)`,
);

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

test('stałe fizyki zgodne z manifestem wierności', () => {
  const p = manifest.physics;
  closeTo(SPEED.player, p.speedPlayer.value, 'speedPlayer');
  closeTo(SPEED.basic, p.speedBasic.value, 'speedBasic');
  closeTo(SPEED.fast, p.speedFast.value, 'speedFast');
  closeTo(SPEED.power, p.speedPower.value, 'speedPower');
  closeTo(SPEED.armor, p.speedArmor.value, 'speedArmor');
  closeTo(BULLET_SPEED, p.bulletSpeed.value, 'bulletSpeed');
  closeTo(BULLET_SPEED_FAST, p.bulletSpeedFast.value, 'bulletSpeedFast');
  closeTo(SHIELD_MS, p.shieldMs.value, 'shieldMs');
  closeTo(CLOCK_FREEZE_MS, p.clockFreezeMs.value, 'clockFreezeMs');
  closeTo(SHOVEL_MS, p.shovelMs.value, 'shovelMs');
  closeTo(SPAWN_SHIELD_MS, p.spawnShieldMs.value, 'spawnShieldMs');
  closeTo(AI_SHOOT_CHANCE, p.aiShootChance.value, 'aiShootChance');
  closeTo(spawnIntervalMs(1), p.spawnIntervalStage1Ms.value, 'spawnIntervalStage1Ms');
  closeTo(spawnIntervalMs(35), p.spawnIntervalStage35Ms.value, 'spawnIntervalStage35Ms');
});
