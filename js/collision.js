import { CELL, FIELD_PX } from './constants.js';
import { tileAt, blocksTank as tileBlocksTank } from './level.js';

export function rectsOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function insideField(rect) {
  return rect.x >= 0 && rect.y >= 0
    && rect.x + rect.w <= FIELD_PX && rect.y + rect.h <= FIELD_PX;
}

export function cellsUnder(rect) {
  const first = { cx: Math.floor(rect.x / CELL), cy: Math.floor(rect.y / CELL) };
  const last = {
    cx: Math.floor((rect.x + rect.w - 1) / CELL),
    cy: Math.floor((rect.y + rect.h - 1) / CELL),
  };
  const cells = [];
  for (let cy = first.cy; cy <= last.cy; cy += 1) {
    for (let cx = first.cx; cx <= last.cx; cx += 1) {
      cells.push({ cx, cy });
    }
  }
  return cells;
}

export function gridHits(rect, level, blocksFn) {
  const hits = [];
  for (const { cx, cy } of cellsUnder(rect)) {
    const tile = tileAt(level, cx, cy);
    if (blocksFn(tile)) hits.push({ cx, cy, tile });
  }
  return hits;
}

export function tankBlocked(rect, level) {
  if (!insideField(rect)) return true;
  return gridHits(rect, level, tileBlocksTank).length > 0;
}

export function firstTankOverlap(rect, tanks, exclude = null) {
  for (const tank of tanks) {
    if (tank === exclude || tank.dead) continue;
    if (rectsOverlap(rect, tank.rect)) return tank;
  }
  return null;
}
