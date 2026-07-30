import { CELL, GRID, TILE } from './constants.js';

const CHAR_TO_TILE = {
  ' ': TILE.EMPTY,
  '#': TILE.BRICK,
  '@': TILE.STEEL,
  '~': TILE.WATER,
  '%': TILE.FOREST,
  '-': TILE.ICE,
  'E': TILE.EAGLE,
};

const TANK_BLOCKING = new Set([TILE.BRICK, TILE.STEEL, TILE.WATER, TILE.EAGLE]);
const BULLET_BLOCKING = new Set([TILE.BRICK, TILE.STEEL, TILE.EAGLE]);

export function blocksTank(tile) {
  return TANK_BLOCKING.has(tile);
}

export function blocksBullet(tile) {
  return BULLET_BLOCKING.has(tile);
}

export function parseLevel(text, stageNumber) {
  const rows = text.split('\n');
  if (rows.length !== GRID) {
    throw new Error(`plansza ${stageNumber}: mapa ma ${rows.length} wierszy, oczekiwano ${GRID}`);
  }
  const cells = new Uint8Array(GRID * GRID);
  for (let cy = 0; cy < GRID; cy += 1) {
    const row = rows[cy];
    if (row.length !== GRID) {
      throw new Error(
        `plansza ${stageNumber}: wiersz ${cy} ma ${row.length} znaków, oczekiwano ${GRID}`,
      );
    }
    for (let cx = 0; cx < GRID; cx += 1) {
      const char = row[cx];
      const tile = CHAR_TO_TILE[char];
      if (tile === undefined) {
        throw new Error(`plansza ${stageNumber}: nieznany znak '${char}' na pozycji (${cx}, ${cy})`);
      }
      cells[cy * GRID + cx] = tile;
    }
  }
  const level = { stage: stageNumber, cells };
  validateEagle(level, stageNumber);
  return level;
}

function validateEagle(level, stageNumber) {
  const found = eagleCells(level);
  if (found.length !== 4) {
    throw new Error(
      `plansza ${stageNumber}: baza musi zajmować dokładnie 4 komórki, znaleziono ${found.length}`,
    );
  }
  const xs = new Set(found.map((c) => c.cx));
  const ys = new Set(found.map((c) => c.cy));
  const contiguous = xs.size === 2 && ys.size === 2
    && Math.abs(Math.min(...xs) - Math.max(...xs)) === 1
    && Math.abs(Math.min(...ys) - Math.max(...ys)) === 1;
  if (!contiguous) {
    throw new Error(`plansza ${stageNumber}: baza musi być spójnym blokiem 2×2`);
  }
}

export function tileAt(level, cx, cy) {
  if (cx < 0 || cy < 0 || cx >= GRID || cy >= GRID) return TILE.STEEL;
  return level.cells[cy * GRID + cx];
}

export function setTile(level, cx, cy, tile) {
  if (cx < 0 || cy < 0 || cx >= GRID || cy >= GRID) return;
  level.cells[cy * GRID + cx] = tile;
}

// Zwraca true, jeśli komórka faktycznie zniknęła.
export function destroyCell(level, cx, cy, canBreakSteel) {
  if (cx < 0 || cy < 0 || cx >= GRID || cy >= GRID) return false;
  const tile = tileAt(level, cx, cy);
  if (tile === TILE.BRICK || (tile === TILE.STEEL && canBreakSteel)) {
    setTile(level, cx, cy, TILE.EMPTY);
    return true;
  }
  return false;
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

// Ile komórek wokół bloku orła obejmuje pas przeszukiwany w poszukiwaniu muru.
// Dwie wystarczą na dwuwarstwową osłonę z map, a jednocześnie pas nie sięga
// cegieł stojących gdzie indziej na planszy.
const EAGLE_WALL_MARGIN = 2;

// Mur osłaniający bazę wyznaczamy z planszy, a nie ze stałej listy komórek:
// każda plansza rysuje osłonę sama i może dać jej inny kształt czy grubość,
// więc lista wpisana na sztywno rozjechałaby się przy kolejnych mapach.
// Murem jest każda cegła i stal w pasie wokół orła; same komórki orła nie.
export function eagleWallCells(level) {
  const eagle = eagleCells(level);
  if (!eagle.length) return [];
  const minX = Math.max(0, Math.min(...eagle.map((c) => c.cx)) - EAGLE_WALL_MARGIN);
  const maxX = Math.min(GRID - 1, Math.max(...eagle.map((c) => c.cx)) + EAGLE_WALL_MARGIN);
  const minY = Math.max(0, Math.min(...eagle.map((c) => c.cy)) - EAGLE_WALL_MARGIN);
  const maxY = Math.min(GRID - 1, Math.max(...eagle.map((c) => c.cy)) + EAGLE_WALL_MARGIN);

  const cells = [];
  for (let cy = minY; cy <= maxY; cy += 1) {
    for (let cx = minX; cx <= maxX; cx += 1) {
      const tile = tileAt(level, cx, cy);
      if (tile === TILE.BRICK || tile === TILE.STEEL) cells.push({ cx, cy });
    }
  }
  return cells;
}

export function cellRect(cx, cy) {
  return { x: cx * CELL, y: cy * CELL, w: CELL, h: CELL };
}
