import test from 'node:test';
import assert from 'node:assert/strict';

import { stateHash } from '../tools/hash-state.mjs';

function zeroState(value = 0) {
  return {
    score: 0,
    lives: 0,
    eagleAlive: false,
    phase: 'playing',
    elapsedMs: value,
    phaseMs: value,
    freezeMs: value,
    shovelMs: value,
    pendingPowerup: false,
    respawnMs: value,
    level: { cells: new Uint8Array(26 * 26) },
    kills: { basic: 0, fast: 0, power: 0, armor: 0 },
    tanks: [],
    bullets: [],
    powerups: [],
    effects: [],
    sounds: [],
    spawner: {
      spawnedCount: 0,
      cooldownMs: value,
      queue: [],
    },
  };
}

test('stateHash keeps the canonical all-zero byte layout', () => {
  assert.equal(stateHash(zeroState()), '0x6b733f93a0dd2097');
});

test('stateHash normalizes negative zero in floating-point fields', () => {
  assert.equal(stateHash(zeroState(-0)), stateHash(zeroState(0)));
});
