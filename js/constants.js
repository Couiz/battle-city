// Wymiary logiczne. Siatka 26×26 komórek po 8 px — komórka to ćwiartka
// dużego kafla 16×16, w takich jednostkach niszczona jest cegła.
export const CELL = 8;
export const GRID = 26;
export const FIELD_PX = CELL * GRID;   // 208
export const HUD_W = 64;
export const CANVAS_W = FIELD_PX + HUD_W;
export const CANVAS_H = FIELD_PX;
export const TANK_PX = 16;
export const BULLET_PX = 4;

// Pętla gry
export const TICK_MS = 1000 / 60;
export const MAX_CATCHUP_TICKS = 5;

// Reguły rozgrywki
export const STAGE_COUNT = 35;
export const ENEMIES_PER_STAGE = 20;
export const MAX_ENEMIES_ON_FIELD = 4;
export const PLAYER_LIVES = 3;

export const TILE = {
  EMPTY: 0,
  BRICK: 1,
  STEEL: 2,
  WATER: 3,
  FOREST: 4,
  ICE: 5,
  EAGLE: 6,
};

export const DIR = { UP: 0, RIGHT: 1, DOWN: 2, LEFT: 3 };

export const DIR_VEC = {
  [DIR.UP]: { x: 0, y: -1 },
  [DIR.RIGHT]: { x: 1, y: 0 },
  [DIR.DOWN]: { x: 0, y: 1 },
  [DIR.LEFT]: { x: -1, y: 0 },
};

// Pozycje startowe są identyczne na każdej planszy, jak w oryginale.
export const PLAYER_SPAWN = { x: 8 * CELL, y: 24 * CELL };
export const ENEMY_SPAWNS = [
  { x: 0, y: 0 },
  { x: 12 * CELL, y: 0 },
  { x: 24 * CELL, y: 0 },
];

export const KILL_POINTS = { basic: 100, fast: 200, power: 300, armor: 400 };
export const POWERUP_POINTS = 500;
