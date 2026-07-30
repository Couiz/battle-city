import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGE_COUNT, CELL, DIR, KILL_POINTS, POWERUP_POINTS,
  MAX_TIER, PLAYER_SPAWN, SPAWN_SHIELD_MS, SHIELD_MS,
} from '../js/constants.js';
import { STAGE_MAPS } from '../js/levels-data.js';
import { createTank } from '../js/entities/tank.js';
import { applyPowerup } from '../js/entities/powerup.js';
import {
  createGameState, tick, isStageCleared, isGameOver, startStage,
  stageNumber, stageTally, totalPoints, hitTank, respawnPlayer,
} from '../js/game.js';

// Doprowadza planszę do stanu „wszyscy wrogowie zniszczeni”.
function clearAllEnemies(state) {
  state.spawner.spawnedCount = state.spawner.queue.length;
  for (const tank of state.tanks) if (tank.side === 'enemy') tank.dead = true;
}

test('plansza nie jest zaliczona, dopóki zostają wrogowie', () => {
  const state = createGameState({ stageIndex: 0 });
  assert.equal(isStageCleared(state), false);
});

test('plansza jest zaliczona po zniszczeniu wszystkich 20 wrogów', () => {
  const state = createGameState({ stageIndex: 0 });
  clearAllEnemies(state);
  assert.equal(isStageCleared(state), true);
});

test('faza zmienia się na cleared, gdy plansza zostanie zaliczona', () => {
  const state = createGameState({ stageIndex: 0 });
  clearAllEnemies(state);
  tick(state, 16);
  assert.equal(state.phase, 'cleared');
});

test('brak żyć kończy grę', () => {
  const state = createGameState({ stageIndex: 0 });
  state.lives = 1;
  state.player.shieldMs = 0;
  hitTank(state, state.player);
  assert.equal(isGameOver(state), true);
  tick(state, 16);
  assert.equal(state.phase, 'gameover');
});

test('zniszczenie bazy kończy grę niezależnie od żyć', () => {
  const state = createGameState({ stageIndex: 0 });
  assert.equal(state.lives > 1, true);
  state.eagleAlive = false;
  assert.equal(isGameOver(state), true);
  tick(state, 16);
  assert.equal(state.phase, 'gameover');
});

test('zaliczona plansza nie przechodzi w gameover przy żywej bazie', () => {
  const state = createGameState({ stageIndex: 0 });
  clearAllEnemies(state);
  tick(state, 16);
  tick(state, 16);
  assert.equal(state.phase, 'cleared');
});

test('startStage przenosi na kolejną planszę, zachowując wynik, życia i ulepszenia', () => {
  const state = createGameState({ stageIndex: 0 });
  state.score = 4200;
  state.lives = 2;
  state.player.tier = 2;
  startStage(state, 1);
  assert.equal(state.stageIndex, 1);
  assert.equal(state.score, 4200, 'wynik przenosi się na kolejną planszę');
  assert.equal(state.lives, 2, 'życia przenoszą się');
  assert.equal(state.phase, 'playing');
  assert.deepEqual(state.kills, { basic: 0, fast: 0, power: 0, armor: 0 });
  assert.deepEqual(state.bullets, []);
  assert.deepEqual(state.powerups, []);
  assert.equal(state.player.tier, 2, 'stopień ulepszenia przenosi się na nową planszę');
  assert.equal(state.eagleAlive, true);
});

test('gwiazdki przeżywają zmianę planszy, ale nie stratę życia', () => {
  const state = createGameState({ stageIndex: 0 });
  state.player.tier = MAX_TIER;
  startStage(state, 1);
  assert.equal(state.player.tier, MAX_TIER, 'zaliczenie planszy nie kasuje ulepszeń');
  // Dopiero śmierć zabiera gwiazdki.
  state.player.shieldMs = 0;
  hitTank(state, state.player);
  respawnPlayer(state);
  assert.equal(state.player.tier, 0, 'strata życia kasuje ulepszenia');
});

test('startStage stawia gracza na pozycji startowej z tarczą powitalną', () => {
  const state = createGameState({ stageIndex: 0 });
  state.player.rect.x = 0;
  state.player.rect.y = 0;
  state.player.dir = DIR.LEFT;
  state.player.moveDir = DIR.LEFT;
  state.player.slide = { dir: DIR.LEFT, msLeft: 200 };
  state.player.dead = true;
  startStage(state, 1);
  assert.deepEqual([state.player.rect.x, state.player.rect.y], [PLAYER_SPAWN.x, PLAYER_SPAWN.y]);
  assert.equal(state.player.dir, DIR.UP);
  assert.equal(state.player.moveDir, null);
  assert.equal(state.player.slide, null);
  assert.equal(state.player.dead, false);
  assert.equal(state.player.shieldMs, SPAWN_SHIELD_MS);
});

test('hełm z poprzedniej planszy nie przedłuża tarczy powitalnej na nowej', () => {
  const state = createGameState({ stageIndex: 0 });
  applyPowerup(state, 'helmet');
  assert.equal(state.player.shieldMs, SHIELD_MS, 'test setup: hełm dłuższy niż tarcza startowa');
  startStage(state, 1);
  assert.equal(state.player.shieldMs, SPAWN_SHIELD_MS,
    'nowa plansza daje dokładnie tarczę startową, bez resztki hełmu');
});

test('numer planszy zapętla się po 35', () => {
  const state = createGameState({ stageIndex: STAGE_COUNT - 1 });
  assert.equal(stageNumber(state), STAGE_COUNT);
  startStage(state, STAGE_COUNT);
  assert.equal(stageNumber(state), 1, 'po planszy 35 wracamy do 1');
  assert.equal(state.stageIndex, STAGE_COUNT);
});

test('nowa gra od planszy za ostatnią też dostaje numer z zakresu 1..35', () => {
  const state = createGameState({ stageIndex: STAGE_COUNT });
  assert.equal(stageNumber(state), 1);
  assert.equal(state.level.stage, 1, 'numer planszy w danych zgadza się ze stageNumber');
});

test('totalPoints liczy tylko zestrzelenia i pomija punkty za bonusy', () => {
  const state = createGameState({ stageIndex: 0 });
  state.kills = { basic: 1, fast: 0, power: 0, armor: 0 };
  state.score = KILL_POINTS.basic;
  applyPowerup(state, 'helmet');
  assert.equal(state.score, KILL_POINTS.basic + POWERUP_POINTS);
  assert.equal(totalPoints(state), KILL_POINTS.basic, 'bonus nie wchodzi do podsumowania');
});

test('podsumowanie planszy zawiera liczbę i wartość zestrzeleń każdego typu', () => {
  const state = createGameState({ stageIndex: 0 });
  state.kills = { basic: 3, fast: 1, power: 0, armor: 2 };
  assert.deepEqual(stageTally(state), [
    { kind: 'basic', count: 3, points: 3 * KILL_POINTS.basic },
    { kind: 'fast', count: 1, points: 1 * KILL_POINTS.fast },
    { kind: 'power', count: 0, points: 0 },
    { kind: 'armor', count: 2, points: 2 * KILL_POINTS.armor },
  ]);
  assert.equal(totalPoints(state), 3 * 100 + 1 * 200 + 2 * 400);
});

test('każda plansza z danych daje się rozpocząć', () => {
  const state = createGameState({ stageIndex: 0 });
  for (let i = 0; i < STAGE_MAPS.length; i += 1) {
    startStage(state, i);
    assert.equal(state.level.stage, i + 1);
  }
});

test('licznik czasu fazy rośnie po zmianie fazy', () => {
  const state = createGameState({ stageIndex: 0 });
  clearAllEnemies(state);
  tick(state, 16);
  const first = state.phaseMs;
  tick(state, 16);
  assert.ok(state.phaseMs > first);
});
