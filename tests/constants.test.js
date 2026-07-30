import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CELL, GRID, FIELD_PX, HUD_W, CANVAS_W, CANVAS_H, TANK_PX,
  TILE, DIR, DIR_VEC, PLAYER_SPAWN, ENEMY_SPAWNS, KILL_POINTS,
} from '../js/constants.js';

test('wymiary pola gry wynikają z rozmiaru komórki i siatki', () => {
  assert.equal(FIELD_PX, CELL * GRID);
  assert.equal(CANVAS_W, FIELD_PX + HUD_W);
  assert.equal(CANVAS_H, FIELD_PX);
  assert.equal(TANK_PX, CELL * 2, 'czołg zajmuje 2×2 komórki');
});

test('każdy kierunek ma wektor jednostkowy', () => {
  for (const dir of Object.values(DIR)) {
    const v = DIR_VEC[dir];
    assert.equal(Math.abs(v.x) + Math.abs(v.y), 1, `kierunek ${dir}`);
  }
});

test('pozycje startowe leżą w polu gry i są wyrównane do siatki', () => {
  for (const p of [PLAYER_SPAWN, ...ENEMY_SPAWNS]) {
    assert.equal(p.x % CELL, 0);
    assert.equal(p.y % CELL, 0);
    assert.ok(p.x >= 0 && p.x + TANK_PX <= FIELD_PX);
    assert.ok(p.y >= 0 && p.y + TANK_PX <= FIELD_PX);
  }
});

test('punktacja za typy wrogów zgodna ze specyfikacją', () => {
  assert.deepEqual(KILL_POINTS, { basic: 100, fast: 200, power: 300, armor: 400 });
});

test('enumeracja kafli ma unikalne wartości', () => {
  const values = Object.values(TILE);
  assert.equal(new Set(values).size, values.length);
});
