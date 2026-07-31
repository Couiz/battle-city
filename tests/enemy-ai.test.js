import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CELL, GRID, DIR, TANK_PX, ENEMIES_PER_STAGE, MAX_ENEMIES_ON_FIELD,
  ENEMY_SPAWNS, FLASHING_INDEXES, SPAWN_BLINK_MS, spawnIntervalMs, AI_SHOOT_CHANCE,
} from '../js/constants.js';
import { parseLevel } from '../js/level.js';
import { createTank, moveTank, updateTimers } from '../js/entities/tank.js';
import {
  buildQueue, createSpawner, trySpawn, remainingEnemies,
  updateEnemyAI, chooseDirection,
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

// Deterministyczny generator o pełnym rozrzucie wartości — potrzebny tam, gdzie
// AI ma realnie błądzić po planszy, a nie powtarzać kilku ustalonych liczb.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
  const spawner = createSpawner(MIX, 1, seededRng([0.1, 0.5, 0.9]));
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

// Test wyżej rusza czołgami ręcznie, więc pilnuje samego bramkowania w trySpawn.
// Ten prowadzi je pełną ścieżką gry — AI wybiera kierunek, moveTank go realizuje —
// i dlatego wychwyci regresję, w której wrogowie utknęliby na punkcie startowym
// (np. po zmianie AI_TARGET_BIAS, AI_TURN_*_MS albo chooseDirection).
test('czterech wrogów prowadzonych przez AI mieści się na planszy naraz', () => {
  const level = parseLevel(mapText(), 1);
  const rng = mulberry32(20260730);
  const spawner = createSpawner(MIX, 1, rng);
  const target = { x: 12 * CELL, y: 24 * CELL, w: TANK_PX, h: TANK_PX };
  const tanks = [];
  let maxAlive = 0;
  let distance = 0;

  // Kolejność kroków jak w tick() z game.js: spawn → AI → ruch → timery.
  for (let i = 0; i < 1200; i += 1) {
    const spawned = trySpawn(spawner, level, tanks, 16);
    if (spawned) tanks.push(spawned);
    for (const tank of tanks) updateEnemyAI(tank, level, target, rng, 16);
    for (const tank of tanks) {
      const { x, y } = tank.rect;
      moveTank(tank, level, tanks, 16);
      distance += Math.abs(tank.rect.x - x) + Math.abs(tank.rect.y - y);
    }
    for (const tank of tanks) updateTimers(tank, 16);
    maxAlive = Math.max(maxAlive, tanks.filter((t) => !t.dead).length);
  }

  assert.ok(distance > 0, 'AI faktycznie prowadzi czołgi');
  assert.equal(
    maxAlive,
    MAX_ENEMIES_ON_FIELD,
    `wrogowie prowadzeni przez AI nigdy nie osiągnęli limitu ${MAX_ENEMIES_ON_FIELD}`
    + ` naraz (maksimum ${maxAlive}) — punkty startowe nie zwalniają się na czas`,
  );
});

test('mieszanka nie sumująca się do 20 jest błędem danych planszy', () => {
  const expected = new RegExp(`sumuje się do 13, oczekiwano ${ENEMIES_PER_STAGE}`);
  assert.throws(() => buildQueue({ basic: 10, fast: 3 }, seededRng([0.5])), expected);
  // Ten sam błąd musi wyjść przy tworzeniu spawnera, a nie dopiero przy spawnie.
  assert.throws(() => createSpawner({ basic: 10, fast: 3 }, 1, seededRng([0.5])), expected);
});

// Stara sygnatura (mix, rng) podstawia funkcję pod numer etapu: intervalMs
// wychodzi NaN, żaden próg nie trzyma i spawner sypie wrogami co tick.
// Taki błąd musi wybuchnąć od razu, a nie psuć rozgrywkę po cichu.
test('stara dwuargumentowa sygnatura createSpawner jest błędem, nie cichym NaN', () => {
  assert.throws(() => createSpawner(MIX, seededRng([0.5])), TypeError);
});

test('po zniszczeniu wroga spawner wypuszcza następnego', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, 1, seededRng([0.1, 0.5, 0.9]));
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
  const spawner = createSpawner(MIX, 1, seededRng([0.5]));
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
  const spawner = createSpawner(MIX, 1, seededRng([0.5]));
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
  const spawner = createSpawner(MIX, 1, seededRng([0.5]));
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

test('spawner używa interwału z formuły etapu, nie stałej', () => {
  const spawner = createSpawner(MIX, 35, seededRng([0.5]));
  assert.equal(spawner.intervalMs, spawnIntervalMs(35));
});

test('wróg pojawia się w jednym z trzech punktów startowych z migotaniem', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, 1, seededRng([0.5]));
  const tank = trySpawn(spawner, level, [], 10000);
  const positions = ENEMY_SPAWNS.map((p) => `${p.x},${p.y}`);
  assert.ok(positions.includes(`${tank.rect.x},${tank.rect.y}`));
  assert.equal(tank.spawnBlinkMs, SPAWN_BLINK_MS);
  assert.equal(tank.side, 'enemy');
});

test('zablokowany punkt startowy odracza pojawienie się', () => {
  const level = parseLevel(mapText(), 1);
  // Cykl startuje od środkowego punktu, więc to jego blokujemy.
  const spawner = createSpawner(MIX, 1, seededRng([0.5]));
  const blocker = createTank({
    side: 'enemy', kind: 'basic',
    x: ENEMY_SPAWNS[1].x, y: ENEMY_SPAWNS[1].y, dir: DIR.DOWN,
  });
  assert.equal(trySpawn(spawner, level, [blocker], 10000), null);
  assert.equal(spawner.spawnedCount, 0);
  blocker.dead = true;
  assert.ok(trySpawn(spawner, level, [blocker], 10000));
});

test('punkty spawnu idą cyklicznie: środek, prawy, lewy — jak w oryginale', () => {
  // $E37C: indeks jest inkrementowany PRZED użyciem i startuje z 0,
  // więc pierwszy wróg wyjeżdża ze środka, nie z lewej.
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, 1, seededRng([0.5]));
  const tanks = [];
  const expected = [ENEMY_SPAWNS[1], ENEMY_SPAWNS[2], ENEMY_SPAWNS[0], ENEMY_SPAWNS[1]];
  for (const point of expected) {
    const tank = trySpawn(spawner, level, tanks, spawnIntervalMs(1));
    assert.equal(tank.rect.x, point.x);
    assert.equal(tank.rect.y, point.y);
    // Zabieramy czołg z planszy, żeby nie blokował kolejnego punktu
    // i nie dobijał do limitu na ekranie.
    tank.dead = true;
    tanks.push(tank);
  }
});

test('zablokowany punkt spawnu nie przesuwa cyklu', () => {
  const level = parseLevel(mapText(), 1);
  const spawner = createSpawner(MIX, 1, seededRng([0.5]));
  // Czołg okupuje środkowy punkt — pierwszy w cyklu.
  const blocker = createTank({
    side: 'enemy', kind: 'basic', x: ENEMY_SPAWNS[1].x, y: ENEMY_SPAWNS[1].y, dir: DIR.DOWN,
  });
  const tanks = [blocker];
  assert.equal(trySpawn(spawner, level, tanks, spawnIntervalMs(1)), null);
  // Po zwolnieniu punktu spawn wychodzi wciąż ze środka.
  blocker.dead = true;
  const tank = trySpawn(spawner, level, tanks, spawnIntervalMs(1));
  assert.equal(tank.rect.x, ENEMY_SPAWNS[1].x);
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

// Oryginał ($E174) losuje strzał raz na klatkę (`random & $1F == 0`) i nie zna
// reguły „widzę cel, więc strzelam”. Gwarantowany strzał przy linii ognia dawał
// wrogowi przy ścianie strzał w każdym ticku — pocisk ginął od razu, zwalniając
// jedyną bramkę, czyli limit pocisków w locie.
test('linia ognia nie gwarantuje strzału — decyduje wyłącznie losowanie', () => {
  const level = parseLevel(mapText(), 1);
  const tank = createTank({ side: 'enemy', kind: 'basic', x: 12 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  tank.moving = true;
  // Cel dokładnie przed lufą.
  const target = { x: 12 * CELL, y: 20 * CELL, w: TANK_PX, h: TANK_PX };
  // Losowanie na progu: 1/32 nie jest mniejsze od 1/32, więc strzału nie ma.
  assert.equal(updateEnemyAI(tank, level, target, () => AI_SHOOT_CHANCE, 16).shoot, false);
  // Ta sama pozycja, losowanie poniżej progu — strzał wychodzi.
  assert.equal(updateEnemyAI(tank, level, target, () => 0, 16).shoot, true);
});

test('AI strzela z losowania także bez celu przed lufą', () => {
  const level = parseLevel(mapText(), 1);
  const tank = createTank({ side: 'enemy', kind: 'basic', x: 12 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  tank.moving = true;
  // Cel za plecami — poza linią ognia.
  const target = { x: 12 * CELL, y: 0, w: TANK_PX, h: TANK_PX };
  assert.equal(updateEnemyAI(tank, level, target, () => 0, 16).shoot, true);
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
