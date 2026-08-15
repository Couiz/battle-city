import test from 'node:test';
import assert from 'node:assert/strict';

import { CELL, GRID, TILE } from '../js/constants.js';
import { tileAt, eagleCells, cellRect } from '../js/level.js';

function snapshotLevel() {
  return { cells: new Uint8Array(GRID * GRID) };
}

test('tileAt reads snapshot cells and treats field bounds as steel', () => {
  const level = snapshotLevel();
  level.cells[3 * GRID + 2] = TILE.BRICK;

  assert.equal(tileAt(level, 2, 3), TILE.BRICK);
  for (const [cx, cy] of [[-1, 0], [0, -1], [GRID, 0], [0, GRID]]) {
    assert.equal(tileAt(level, cx, cy), TILE.STEEL, `outside (${cx}, ${cy})`);
  }
});

test('eagleCells finds every eagle cell in row order', () => {
  const level = snapshotLevel();
  for (const [cx, cy] of [[12, 24], [13, 24], [12, 25], [13, 25]]) {
    level.cells[cy * GRID + cx] = TILE.EAGLE;
  }

  assert.deepEqual(eagleCells(level), [
    { cx: 12, cy: 24 }, { cx: 13, cy: 24 },
    { cx: 12, cy: 25 }, { cx: 13, cy: 25 },
  ]);
});

test('cellRect converts a grid cell to render coordinates', () => {
  assert.deepEqual(cellRect(3, 5), {
    x: 3 * CELL, y: 5 * CELL, w: CELL, h: CELL,
  });
});
