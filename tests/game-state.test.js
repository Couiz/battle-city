import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAYER_LIVES, TILE } from '../js/constants.js';
import { tileAt } from '../js/level.js';
import { createGameState, tick } from '../js/game.js';

test('nowy stan gry startuje na wskazanej planszy z pełnym zestawem pól', () => {
  const state = createGameState({ stageIndex: 0 });
  assert.equal(state.stageIndex, 0);
  assert.equal(state.level.stage, 1);
  assert.equal(state.score, 0);
  assert.equal(state.lives, PLAYER_LIVES);
  assert.equal(state.eagleAlive, true);
  assert.equal(state.phase, 'playing');
  assert.deepEqual(state.kills, { basic: 0, fast: 0, power: 0, armor: 0 });
  assert.deepEqual(state.bullets, []);
  assert.deepEqual(state.powerups, []);
});

test('plansza jest kopią danych — modyfikacja nie psuje kolejnej rozgrywki', () => {
  const first = createGameState({ stageIndex: 0 });
  first.level.cells[0] = TILE.STEEL;
  const second = createGameState({ stageIndex: 0 });
  assert.equal(tileAt(second.level, 0, 0), TILE.EMPTY);
});

test('tick zwiększa licznik czasu o przekazany krok', () => {
  const state = createGameState({ stageIndex: 0 });
  tick(state, 16);
  tick(state, 16);
  assert.equal(state.elapsedMs, 32);
});
