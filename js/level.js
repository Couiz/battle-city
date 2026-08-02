import { CELL, GRID, TILE } from './constants.js';

export function tileAt(level, cx, cy) {
  if (cx < 0 || cy < 0 || cx >= GRID || cy >= GRID) return TILE.STEEL;
  return level.cells[cy * GRID + cx];
}

export function eagleCells(level) {
  const cells = [];
  for (let cy = 0; cy < GRID; cy += 1) {
    for (let cx = 0; cx < GRID; cx += 1) {
      if (tileAt(level, cx, cy) === TILE.EAGLE) cells.push({ cx, cy });
    }
  }
  return cells;
}

export function cellRect(cx, cy) {
  return { x: cx * CELL, y: cy * CELL, w: CELL, h: CELL };
}
