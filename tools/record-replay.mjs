// Nagrywa złote replaye z implementacji JS. Uruchamiamy raz i commitujemy fixtures.
// Po skasowaniu js/game.js w Task 12 skrypt celowo przestaje działać: fixtures
// pozostają zamrożoną prawdą o zachowaniu tej wersji JS.
import { writeFileSync, mkdirSync } from 'node:fs';

import { createGameState, tick, startStage } from '../js/game.js';
import { TICK_MS } from '../js/constants.js';
import { mulberry32 } from './mulberry32.mjs';
import { stateHash } from './hash-state.mjs';

const SCENARIOS = [
  { seed: 1, stageIndex: 0, ticks: 3600 },
  { seed: 7, stageIndex: 4, ticks: 3600 },
  { seed: 42, stageIndex: 11, ticks: 3600 },
  { seed: 123456789, stageIndex: 30, ticks: 7200 },
  // Jedyny scenariusz, w którym gracz podnosi granat: w ticku 1257 wysadza nim
  // czterech wrogów naraz i dożywa końca nagrania. Hash z ticku 1260 łapie
  // jeszcze świeże pary Boom/Score, więc pilnuje ich kolejności.
  { seed: 18559, stageIndex: 12, ticks: 3600 },
];

mkdirSync(new URL('../tests/fixtures/replays/', import.meta.url), { recursive: true });
for (const { seed, stageIndex, ticks } of SCENARIOS) {
  const state = createGameState({ stageIndex, rng: mulberry32(seed) });
  const ctrl = mulberry32((seed ^ 0x9E3779B9) >>> 0);
  let dir = null;
  const hashes = [];
  for (let t = 0; t < ticks; t += 1) {
    if (t % 30 === 0) {
      const d = Math.floor(ctrl() * 5);
      dir = d === 4 ? null : d;
    }
    state.controls.dir = dir;
    state.controls.shoot = ctrl() < 0.25;
    tick(state, TICK_MS);
    if (state.phase === 'cleared') startStage(state, state.stageIndex + 1);
    if ((t + 1) % 60 === 0) hashes.push(stateHash(state));
  }
  const name = `replay-s${seed}-st${stageIndex}.json`;
  writeFileSync(
    new URL(`../tests/fixtures/replays/${name}`, import.meta.url),
    JSON.stringify({ seed, stageIndex, ticks, hashEvery: 60, hashes }, null, 2),
  );
  console.log(`${name}: ${hashes.length} hashes`);
}
