import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  initCore, createGameState, tick, startStage, stageNumber, stageTally, totalPoints,
} from '../js/core.js';
import { DIR } from '../js/constants.js';
import { loadCore } from './helpers/wasm.mjs';

test('core module exposes the former game.js facade', async () => {
  const core = await import('../js/core.js').catch(() => null);

  assert.ok(core, 'js/core.js must be importable');
  assert.deepEqual(
    ['initCore', 'createGameState', 'tick', 'startStage', 'stageNumber', 'stageTally', 'totalPoints']
      .map((name) => [name, typeof core[name]]),
    [
      ['initCore', 'function'],
      ['createGameState', 'function'],
      ['tick', 'function'],
      ['startStage', 'function'],
      ['stageNumber', 'function'],
      ['stageTally', 'function'],
      ['totalPoints', 'function'],
    ],
  );
});

test('initCore shares one initialization across concurrent callers', async () => {
  const bytes = readFileSync(new URL('../pkg/tank_core_bg.wasm', import.meta.url));
  const first = initCore(bytes);
  const second = initCore(bytes);

  assert.strictEqual(second, first);
  await first;
});

test('createGameState exposes the complete render-facing snapshot facade', async () => {
  await loadCore();
  const state = createGameState({ stageIndex: 35, seed: 42 });

  assert.deepEqual(
    {
      stageIndex: state.stageIndex,
      stageNumber: state.stageNumber,
      score: state.score,
      lives: state.lives,
      eagleAlive: state.eagleAlive,
      elapsedMs: state.elapsedMs,
      phase: state.phase,
      remainingEnemies: state.remainingEnemies,
      pendingPowerup: state.pendingPowerup,
    },
    {
      stageIndex: 35,
      stageNumber: 1,
      score: 0,
      lives: 3,
      eagleAlive: true,
      elapsedMs: 0,
      phase: 'playing',
      remainingEnemies: 20,
      pendingPowerup: false,
    },
  );
  assert.deepEqual(state.controls, { dir: null, shoot: false });
  assert.deepEqual(state.kills, { basic: 0, fast: 0, power: 0, armor: 0 });
  assert.equal(state.level.stage, 1);
  assert.equal(state.level.cells instanceof Uint8Array, true);
  assert.equal(state.level.cells.length, 26 * 26);
  assert.strictEqual(state.player, state.tanks.find((tank) => tank.side === 'player'));
  assert.deepEqual(state.bullets, []);
  assert.deepEqual(state.powerups, []);
  assert.deepEqual(state.effects, []);
  assert.deepEqual(state.sounds, []);
  assert.equal(stageNumber(state), 1);
  assert.deepEqual(stageTally(state), [
    { kind: 'basic', count: 0, points: 0 },
    { kind: 'fast', count: 0, points: 0 },
    { kind: 'power', count: 0, points: 0 },
    { kind: 'armor', count: 0, points: 0 },
  ]);
  assert.equal(totalPoints(state), 0);
});

test('tick and startStage refresh the facade without replacing mutable controls or sounds', async () => {
  await loadCore();
  const state = createGameState({ stageIndex: 0, seed: 0x80000000 });
  const controls = state.controls;
  const sounds = state.sounds;

  state.controls.dir = DIR.UP;
  state.controls.shoot = true;
  tick(state, 16);

  assert.strictEqual(state.controls, controls);
  assert.strictEqual(state.sounds, sounds);
  assert.equal(state.elapsedMs, 16);
  assert.equal(state.player.moving, true);
  assert.equal(state.bullets.length, 1);
  assert.deepEqual(state.sounds, ['shoot']);
  assert.strictEqual(state.player, state.tanks.find((tank) => tank.side === 'player'));

  startStage(state, 35);

  assert.strictEqual(state.controls, controls);
  assert.strictEqual(state.sounds, sounds);
  assert.equal(state.stageIndex, 35);
  assert.equal(state.stageNumber, 1);
  assert.equal(state.level.stage, 1);
  assert.equal(state.remainingEnemies, 20);
  assert.equal(state.pendingPowerup, false);
  assert.equal(state.phase, 'playing');
  assert.deepEqual(state.sounds, ['stage-start']);
  assert.strictEqual(state.player, state.tanks.find((tank) => tank.side === 'player'));
});

test('shoot is a one-tick facade event without replacing controls', async () => {
  await loadCore();
  const state = createGameState({ stageIndex: 0, seed: 0x80000000 });
  const controls = state.controls;

  state.controls.dir = DIR.UP;
  state.controls.shoot = true;
  tick(state, 16);

  assert.strictEqual(state.controls, controls);
  assert.equal(state.controls.shoot, false, 'forwarded shoot must be consumed on the facade');
  assert.equal(state.bullets.length, 1);

  let replayedShots = 0;
  for (let i = 0; i < 50; i += 1) {
    tick(state, 16);
    replayedShots += state.sounds.filter((sound) => sound === 'shoot').length;
  }

  assert.equal(replayedShots, 0, 'later ticks must not replay the consumed shot');
  assert.strictEqual(state.controls, controls);
  assert.equal(state.controls.shoot, false);
});

test('tick keeps renderer-visible effect values from the WASM snapshot', async () => {
  await loadCore();
  const state = createGameState({ stageIndex: 0, seed: 0x80000000 });

  for (let i = 0; i < 120 && state.effects.length === 0; i += 1) {
    state.controls.dir = DIR.UP;
    state.controls.shoot = true;
    tick(state, 16);
  }

  assert.ok(state.effects.length > 0, 'deterministic run must reach a bullet impact');
  assert.deepEqual(
    { kind: state.effects[0].kind, value: state.effects[0].value },
    { kind: 'boom', value: 0 },
  );
});

test('browser bootstrap initializes WASM before constructing the app', () => {
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const initialization = source.indexOf('await initCore();');
  const appConstruction = source.indexOf('const app = createApp(');

  assert.match(source, /import \{ initCore \} from '\.\/core\.js';/);
  assert.ok(initialization >= 0, 'main.js must await WASM initialization');
  assert.ok(initialization < appConstruction, 'WASM must be ready before createApp can build GameCore');
});
