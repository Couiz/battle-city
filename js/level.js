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
  // Mur bazy liczymy raz, na nietkniętej mapie — patrz `computeWallCells`.
  level.wallCells = computeWallCells(level);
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

// Twarde ograniczenie zasięgu muru: ile komórek od bloku orła może sięgać
// osłona. Dwie mieszczą dwuwarstwowy mur z map, a jednocześnie osłona sklejona
// z większą konstrukcją nie wciągnie pół planszy.
const EAGLE_WALL_MARGIN = 2;

// Mur osłaniający bazę wyznaczamy raz, w `parseLevel`, na **nietkniętej** mapie
// i zapamiętujemy w `level.wallCells`. Trzy powody:
// 1. Każda plansza rysuje osłonę sama i może dać jej inny kształt czy grubość,
//    więc lista komórek wpisana na sztywno rozjechałaby się przy kolejnych mapach.
// 2. Liczymy przed jakąkolwiek zmianą w rozgrywce, więc komórka wystrzelona
//    przez gracza nadal należy do muru i łopata potrafi ją zatkać stalą —
//    tak jak w oryginale.
// 3. Rozrost jest 4-spójny i idzie wyłącznie przez cegłę i stal, więc zwykły
//    mur labiryntu stojący przypadkiem obok bazy nie wpada do zbioru; sama
//    bliskość nie wystarczy, komórka musi się trzymać osłony.
function computeWallCells(level) {
  const eagle = eagleCells(level);
  if (!eagle.length) return [];
  const minX = Math.max(0, Math.min(...eagle.map((c) => c.cx)) - EAGLE_WALL_MARGIN);
  const maxX = Math.min(GRID - 1, Math.max(...eagle.map((c) => c.cx)) + EAGLE_WALL_MARGIN);
  const minY = Math.max(0, Math.min(...eagle.map((c) => c.cy)) - EAGLE_WALL_MARGIN);
  const maxY = Math.min(GRID - 1, Math.max(...eagle.map((c) => c.cy)) + EAGLE_WALL_MARGIN);

  const found = new Set();
  const queue = [];
  // Do muru wchodzi tylko cegła i stal w dozwolonym pasie — komórki samego orła
  // mają kafel EAGLE, więc odpadają tu same z siebie.
  function visit(cx, cy) {
    const key = `${cx},${cy}`;
    if (found.has(key)) return;
    if (cx < minX || cx > maxX || cy < minY || cy > maxY) return;
    const tile = tileAt(level, cx, cy);
    if (tile !== TILE.BRICK && tile !== TILE.STEEL) return;
    found.add(key);
    queue.push({ cx, cy });
  }

  // Zarodki: komórki stykające się bokiem z blokiem orła.
  for (const { cx, cy } of eagle) {
    visit(cx - 1, cy); visit(cx + 1, cy); visit(cx, cy - 1); visit(cx, cy + 1);
  }
  for (let i = 0; i < queue.length; i += 1) {
    const { cx, cy } = queue[i];
    visit(cx - 1, cy); visit(cx + 1, cy); visit(cx, cy - 1); visit(cx, cy + 1);
  }
  // Kolejność wierszami, żeby zbiór nie zależał od przebiegu wypełniania.
  return queue.sort((a, b) => (a.cy - b.cy) || (a.cx - b.cx));
}

export function cellRect(cx, cy) {
  return { x: cx * CELL, y: cy * CELL, w: CELL, h: CELL };
}
