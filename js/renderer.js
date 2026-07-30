import { CANVAS_W, CANVAS_H, FIELD_PX, CELL, GRID, TILE } from './constants.js';
import { tileAt } from './level.js';

const TILE_SPRITE = {
  [TILE.BRICK]: () => 'tile-brick',
  [TILE.STEEL]: () => 'tile-steel',
  [TILE.ICE]: () => 'tile-ice',
  [TILE.WATER]: (frame) => `tile-water-${frame}`,
};

export function createRenderer(ctx, sheet) {
  return {
    clear() {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      ctx.fillStyle = '#6b6b6b';
      ctx.fillRect(FIELD_PX, 0, CANVAS_W - FIELD_PX, CANVAS_H);
    },

    // Las rysujemy osobno, po encjach, żeby maskował czołgi.
    drawTerrain(level, waterFrame = 0) {
      for (let cy = 0; cy < GRID; cy += 1) {
        for (let cx = 0; cx < GRID; cx += 1) {
          const tile = tileAt(level, cx, cy);
          const pick = TILE_SPRITE[tile];
          if (pick) sheet.draw(ctx, pick(waterFrame), cx * CELL, cy * CELL);
        }
      }
    },

    drawEagle(level, alive) {
      const cells = [];
      for (let cy = 0; cy < GRID; cy += 1) {
        for (let cx = 0; cx < GRID; cx += 1) {
          if (tileAt(level, cx, cy) === TILE.EAGLE) cells.push({ cx, cy });
        }
      }
      if (!cells.length) return;
      const ox = Math.min(...cells.map((c) => c.cx)) * CELL;
      const oy = Math.min(...cells.map((c) => c.cy)) * CELL;
      sheet.draw(ctx, alive ? 'eagle' : 'eagle-dead', ox, oy);
    },

    drawForestOverlay(level) {
      for (let cy = 0; cy < GRID; cy += 1) {
        for (let cx = 0; cx < GRID; cx += 1) {
          if (tileAt(level, cx, cy) === TILE.FOREST) {
            sheet.draw(ctx, 'tile-forest', cx * CELL, cy * CELL);
          }
        }
      }
    },
  };
}
