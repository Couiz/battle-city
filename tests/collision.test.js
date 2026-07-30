import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TILE, CELL, GRID, FIELD_PX, TANK_PX } from '../js/constants.js';
import { parseLevel, blocksTank, blocksBullet } from '../js/level.js';
import {
  rectsOverlap, insideField, cellsUnder, gridHits, tankBlocked, firstTankOverlap,
} from '../js/collision.js';

function mapText(overrides = {}) {
  const rows = Array.from({ length: GRID }, () => Array(GRID).fill(' '));
  rows[24][12] = 'E'; rows[24][13] = 'E';
  rows[25][12] = 'E'; rows[25][13] = 'E';
  for (const [key, char] of Object.entries(overrides)) {
    const [cx, cy] = key.split(',').map(Number);
    rows[cy][cx] = char;
  }
  return rows.map((r) => r.join('')).join('\n');
}

test('rectsOverlap wymaga rzeczywistego nachodzenia, styk to nie kolizja', () => {
  const a = { x: 0, y: 0, w: 10, h: 10 };
  assert.equal(rectsOverlap(a, { x: 5, y: 5, w: 10, h: 10 }), true);
  assert.equal(rectsOverlap(a, { x: 10, y: 0, w: 10, h: 10 }), false);
  assert.equal(rectsOverlap(a, { x: 0, y: 10, w: 10, h: 10 }), false);
  assert.equal(rectsOverlap(a, { x: -10, y: 0, w: 10, h: 10 }), false);
});

test('insideField pilnuje granic pola gry', () => {
  assert.equal(insideField({ x: 0, y: 0, w: TANK_PX, h: TANK_PX }), true);
  assert.equal(insideField({ x: FIELD_PX - TANK_PX, y: 0, w: TANK_PX, h: TANK_PX }), true);
  assert.equal(insideField({ x: -1, y: 0, w: TANK_PX, h: TANK_PX }), false);
  assert.equal(insideField({ x: FIELD_PX - TANK_PX + 1, y: 0, w: TANK_PX, h: TANK_PX }), false);
});

test('cellsUnder zwraca komórki nachodzone przez prostokąt', () => {
  assert.deepEqual(cellsUnder({ x: 0, y: 0, w: CELL, h: CELL }), [{ cx: 0, cy: 0 }]);
  // Czołg 16 px wyrównany do siatki zajmuje 2×2 komórki.
  assert.equal(cellsUnder({ x: 0, y: 0, w: TANK_PX, h: TANK_PX }).length, 4);
  // Pocisk 4 px wyśrodkowany na granicy komórek dotyka dwóch komórek.
  assert.deepEqual(cellsUnder({ x: CELL - 2, y: 0, w: 4, h: 4 }), [
    { cx: 0, cy: 0 }, { cx: 1, cy: 0 },
  ]);
});

test('cellsUnder uwzględnia komórkę przy ułamkowej współrzędnej (ciągły ruch)', () => {
  // Ruch px/ms × dtMs daje ułamkowe współrzędne. Czołg 16 px przy x=48.5
  // zajmuje 48.5..64.5, więc jego prawa krawędź wchodzi w komórkę 8
  // (64..72), nie tylko w komórkę 7 (56..64).
  assert.deepEqual(cellsUnder({ x: 48.5, y: 0, w: TANK_PX, h: CELL }), [
    { cx: 6, cy: 0 }, { cx: 7, cy: 0 }, { cx: 8, cy: 0 },
  ]);
});

test('gridHits filtruje komórki funkcją blokowania', () => {
  const level = parseLevel(mapText({ '0,0': '#', '1,0': '~' }), 1);
  const rect = { x: 0, y: 0, w: TANK_PX, h: CELL };
  assert.deepEqual(gridHits(rect, level, blocksTank), [
    { cx: 0, cy: 0, tile: TILE.BRICK },
    { cx: 1, cy: 0, tile: TILE.WATER },
  ]);
  // Woda nie blokuje pocisków, cegła blokuje.
  assert.deepEqual(gridHits(rect, level, blocksBullet), [
    { cx: 0, cy: 0, tile: TILE.BRICK },
  ]);
});

test('tankBlocked reaguje na każdy typ kafla zgodnie z tabelą', () => {
  const cases = [
    ['#', true], ['@', true], ['~', true], ['%', false], ['-', false], [' ', false],
  ];
  for (const [char, expected] of cases) {
    const level = parseLevel(mapText({ '4,4': char }), 1);
    const rect = { x: 4 * CELL, y: 4 * CELL, w: CELL, h: CELL };
    assert.equal(tankBlocked(rect, level), expected, `kafel '${char}'`);
  }
});

test('tankBlocked blokuje wyjazd poza planszę i wjazd w bazę', () => {
  const level = parseLevel(mapText(), 1);
  assert.equal(tankBlocked({ x: -1, y: 0, w: TANK_PX, h: TANK_PX }, level), true);
  assert.equal(tankBlocked({ x: 12 * CELL, y: 24 * CELL, w: CELL, h: CELL }, level), true);
});

test('firstTankOverlap pomija wskazany czołg i zwraca pierwszy nachodzący', () => {
  const me = { id: 1, rect: { x: 0, y: 0, w: TANK_PX, h: TANK_PX } };
  const other = { id: 2, rect: { x: 8, y: 0, w: TANK_PX, h: TANK_PX } };
  const far = { id: 3, rect: { x: 100, y: 100, w: TANK_PX, h: TANK_PX } };
  const tanks = [me, other, far];
  assert.equal(firstTankOverlap(me.rect, tanks, me), other);
  assert.equal(firstTankOverlap(far.rect, tanks, far), null);
});
