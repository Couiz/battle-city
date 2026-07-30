import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CELL, GRID, DIR, TANK_PX, ENEMIES_PER_STAGE, MAX_ENEMIES_ON_FIELD,
  ENEMY_SPAWNS, FLASHING_INDEXES, SPAWN_BLINK_MS,
} from '../js/constants.js';
import { parseLevel } from '../js/level.js';
import { createTank } from '../js/entities/tank.js';
import {
  buildQueue, createSpawner, trySpawn, remainingEnemies,
  updateEnemyAI, hasLineOfFire, chooseDirection,
} from '../js/enemy-ai.js';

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

// Deterministyczny generator — cyklicznie zwraca podane wartości.
function seededRng(values) {
  let i = 0;
  return () => values[i++ % values.length];
}

const MIX = { basic: 10, fast: 4, power: 4, armor: 2 };

test('kolejka ma dokładnie 20 wrogów w proporcjach z mieszanki', () => {
  const queue = buildQueue(MIX, seededRng([0.5]));
  assert.equal(queue.length, ENEMIES_PER_STAGE);
  const counts = queue.reduce((acc, kind) => ({ ...acc, [kind]: (acc[kind] ?? 0) + 1 }), {});
  assert.deepEqual(counts, MIX);
});

test('spawner wypuszcza maksymalnie czterech wrogów naraz', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, seededRng([0.1, 0.5, 0.9]));
  const tanks = [];
  for (let i = 0; i < 400; i += 1) {
    const tank = trySpawn(spawner, level, tanks, 100);
    if (tank) tanks.push(tank);
    // Punkty startowe są tylko trzy, więc wrogowie muszą z nich zjeżdżać —
    // inaczej czwarty nigdy nie miałby gdzie się pojawić.
    for (const t of tanks) t.rect.y = Math.min(t.rect.y + 1, 10 * CELL);
  }
  const alive = tanks.filter((t) => !t.dead).length;
  assert.equal(alive, MAX_ENEMIES_ON_FIELD);
});

test('po zniszczeniu wroga spawner wypuszcza następnego', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, seededRng([0.1, 0.5, 0.9]));
  const tanks = [];
  for (let i = 0; i < 400; i += 1) {
    const tank = trySpawn(spawner, level, tanks, 100);
    if (tank) tanks.push(tank);
  }
  tanks[0].dead = true;
  let extra = null;
  for (let i = 0; i < 400 && !extra; i += 1) extra = trySpawn(spawner, level, tanks, 100);
  assert.ok(extra, 'pojawił się kolejny wróg');
});

test('spawner kończy pracę po 20 wrogach', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, seededRng([0.5]));
  const tanks = [];
  for (let i = 0; i < 5000; i += 1) {
    const tank = trySpawn(spawner, level, tanks, 100);
    if (tank) { tanks.push(tank); tank.dead = true; }
  }
  assert.equal(spawner.spawnedCount, ENEMIES_PER_STAGE);
  assert.equal(remainingEnemies(spawner, tanks), 0);
});

test('remainingEnemies liczy niewypuszczonych i żywych', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, seededRng([0.5]));
  const tanks = [];
  assert.equal(remainingEnemies(spawner, tanks), ENEMIES_PER_STAGE);
  const tank = trySpawn(spawner, level, tanks, 10000);
  tanks.push(tank);
  assert.equal(remainingEnemies(spawner, tanks), ENEMIES_PER_STAGE);
  tank.dead = true;
  assert.equal(remainingEnemies(spawner, tanks), ENEMIES_PER_STAGE - 1);
});

test('czwarty, jedenasty i osiemnasty wróg jest błyskający', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, seededRng([0.5]));
  const tanks = [];
  const flashing = [];
  for (let i = 0; i < 5000; i += 1) {
    const tank = trySpawn(spawner, level, tanks, 100);
    if (tank) {
      tanks.push(tank);
      if (tank.flashing) flashing.push(spawner.spawnedCount);
      tank.dead = true;
    }
  }
  assert.deepEqual(flashing, FLASHING_INDEXES);
});

test('wróg pojawia się w jednym z trzech punktów startowych z migotaniem', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, seededRng([0.5]));
  const tank = trySpawn(spawner, level, [], 10000);
  const positions = ENEMY_SPAWNS.map((p) => `${p.x},${p.y}`);
  assert.ok(positions.includes(`${tank.rect.x},${tank.rect.y}`));
  assert.equal(tank.spawnBlinkMs, SPAWN_BLINK_MS);
  assert.equal(tank.side, 'enemy');
});

test('zablokowany punkt startowy odracza pojawienie się', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, () => 0);   // zawsze pierwszy punkt
  const blocker = createTank({
    side: 'enemy', kind: 'basic',
    x: ENEMY_SPAWNS[0].x, y: ENEMY_SPAWNS[0].y, dir: DIR.DOWN,
  });
  assert.equal(trySpawn(spawner, level, [blocker], 10000), null);
  assert.equal(spawner.spawnedCount, 0);
  blocker.dead = true;
  assert.ok(trySpawn(spawner, level, [blocker], 10000));
});

test('hasLineOfFire wykrywa cel w linii strzału', () => {
  const tank = createTank({ side: 'enemy', kind: 'basic', x: 0, y: 0, dir: DIR.DOWN });
  assert.equal(hasLineOfFire(tank, { x: 0, y: 100, w: TANK_PX, h: TANK_PX }), true);
  assert.equal(hasLineOfFire(tank, { x: 100, y: 100, w: TANK_PX, h: TANK_PX }), false);
  // Cel za plecami nie jest w linii strzału.
  assert.equal(hasLineOfFire(tank, { x: 0, y: -100, w: TANK_PX, h: TANK_PX }), false);
  tank.dir = DIR.RIGHT;
  assert.equal(hasLineOfFire(tank, { x: 100, y: 0, w: TANK_PX, h: TANK_PX }), true);
});

test('chooseDirection nie wybiera kierunku prowadzącego w ścianę', () => {
  // Czołg w korytarzu otwartym tylko w dół.
  const level = parseLevel(mapText(Object.fromEntries([
    ['3,4', '@'], ['3,5', '@'], ['6,4', '@'], ['6,5', '@'], ['4,3', '@'], ['5,3', '@'],
  ])), 1);
  const tank = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.UP });
  const target = { x: 12 * CELL, y: 24 * CELL, w: TANK_PX, h: TANK_PX };
  for (const value of [0, 0.25, 0.5, 0.75, 0.99]) {
    assert.equal(chooseDirection(tank, level, [tank], target, () => value), DIR.DOWN);
  }
});

test('AI zmienia kierunek po napotkaniu przeszkody', () => {
  const level = parseLevel(mapText({ '4,3': '@', '5,3': '@' }), 1);
  const tank = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.UP });
  tank.moveDir = DIR.UP;
  tank.moving = false;
  const target = { x: 12 * CELL, y: 24 * CELL, w: TANK_PX, h: TANK_PX };
  updateEnemyAI(tank, level, target, seededRng([0.5]), 16);
  assert.notEqual(tank.moveDir, DIR.UP);
});

test('AI strzela, gdy cel jest w linii ognia', () => {
  const level = parseLevel(mapText(), 1);
  const tank = createTank({ side: 'enemy', kind: 'basic', x: 12 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  tank.moving = true;
  const target = { x: 12 * CELL, y: 20 * CELL, w: TANK_PX, h: TANK_PX };
  // rng = 1 wyklucza losowy strzał, więc trafienie wynika z linii ognia.
  const result = updateEnemyAI(tank, level, target, () => 1, 16);
  assert.equal(result.shoot, true);
});

test('AI nie działa dla zamrożonego wroga', () => {
  const level = parseLevel(mapText(), 1);
  const tank = createTank({ side: 'enemy', kind: 'basic', x: 12 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  tank.frozenMs = 1000;
  const target = { x: 12 * CELL, y: 20 * CELL, w: TANK_PX, h: TANK_PX };
  const result = updateEnemyAI(tank, level, target, () => 0, 16);
  assert.equal(result.shoot, false);
  assert.equal(tank.moveDir, null);
});
