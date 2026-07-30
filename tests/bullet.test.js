import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CELL, GRID, TILE, DIR, BULLET_PX, FIELD_PX, TANK_PX } from '../js/constants.js';
import { parseLevel, tileAt } from '../js/level.js';
import { createTank } from '../js/entities/tank.js';
import { createBullet, spawnBulletFor, updateBullet } from '../js/entities/bullet.js';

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

// Przesuwa pocisk do pierwszego zdarzenia albo wyczerpania limitu kroków.
function runUntilEvent(bullet, level, tanks, bullets, steps = 400) {
  for (let i = 0; i < steps; i += 1) {
    const events = updateBullet(bullet, level, tanks, bullets, 16);
    if (events.length) return events;
  }
  return [];
}

test('pocisk wylatuje ze środka lufy czołgu w jego kierunku', () => {
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.UP });
  const bullet = spawnBulletFor(tank);
  assert.equal(bullet.dir, DIR.UP);
  assert.equal(bullet.side, 'player');
  assert.equal(bullet.owner, tank);
  assert.equal(bullet.rect.x, tank.rect.x + TANK_PX / 2 - BULLET_PX / 2);
  assert.equal(bullet.rect.y, tank.rect.y - BULLET_PX);
});

test('pocisk niszczy cegłę i zgłasza zniszczone komórki', () => {
  const level = parseLevel(mapText({ '8,4': '#', '9,4': '#' }), 1);
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const bullet = spawnBulletFor(tank);
  const events = runUntilEvent(bullet, level, [tank], [bullet]);
  assert.equal(events[0].type, 'brick');
  assert.ok(events[0].cells.length >= 1);
  for (const cell of events[0].cells) assert.equal(tileAt(level, cell.cx, cell.cy), TILE.EMPTY);
  assert.equal(bullet.dead, true);
});

test('pocisk wyśrodkowany na granicy komórek niszczy dwie komórki', () => {
  const level = parseLevel(mapText({ '8,4': '#', '8,5': '#' }), 1);
  // Czołg 16 px wyrównany do siatki strzela ze swojej osi — pocisk 4 px trafia
  // dokładnie na granicę dwóch komórek po osi prostopadłej.
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const bullet = spawnBulletFor(tank);
  const events = runUntilEvent(bullet, level, [tank], [bullet]);
  assert.equal(events[0].type, 'brick');
  assert.equal(events[0].cells.length, 2);
});

test('stal zatrzymuje pocisk, ale poziom 3 ją niszczy', () => {
  for (const [power, destroyed] of [[0, false], [2, false], [3, true]]) {
    const level = parseLevel(mapText({ '8,4': '@', '8,5': '@' }), 1);
    const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
    tank.tier = power;
    const bullet = spawnBulletFor(tank);
    const events = runUntilEvent(bullet, level, [tank], [bullet]);
    assert.equal(events[0].type, 'steel', `poziom ${power}`);
    assert.equal(tileAt(level, 8, 4) === TILE.EMPTY, destroyed, `poziom ${power}`);
    assert.equal(bullet.dead, true);
  }
});

test('trafienie w cegłę i stal jednocześnie zgłasza oba zdarzenia, stal ocalała przy mocy < 3', () => {
  // Pocisk 4 px na granicy komórek trafia jednocześnie w cegłę (8,4) i stal (8,5).
  const level = parseLevel(mapText({ '8,4': '#', '8,5': '@' }), 1);
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const bullet = spawnBulletFor(tank);
  const events = runUntilEvent(bullet, level, [tank], [bullet]);
  const brickEvent = events.find((e) => e.type === 'brick');
  const steelEvent = events.find((e) => e.type === 'steel');
  assert.ok(brickEvent, 'zdarzenie brick zostało zgłoszone');
  assert.ok(steelEvent, 'zdarzenie steel zostało zgłoszone');
  assert.deepEqual(brickEvent.cells, [{ cx: 8, cy: 4 }]);
  assert.equal(tileAt(level, 8, 4), TILE.EMPTY, 'cegła zniknęła');
  assert.equal(tileAt(level, 8, 5), TILE.STEEL, 'stal ocalała');
  assert.equal(bullet.dead, true);
});

test('trafienie w cegłę i stal jednocześnie przy mocy maksymalnej niszczy obie komórki', () => {
  const level = parseLevel(mapText({ '8,4': '#', '8,5': '@' }), 1);
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  tank.tier = 3;
  const bullet = spawnBulletFor(tank);
  const events = runUntilEvent(bullet, level, [tank], [bullet]);
  const brickEvent = events.find((e) => e.type === 'brick');
  const steelEvent = events.find((e) => e.type === 'steel');
  assert.ok(brickEvent, 'zdarzenie brick zostało zgłoszone');
  assert.ok(steelEvent, 'zdarzenie steel zostało zgłoszone');
  assert.deepEqual(brickEvent.cells, [{ cx: 8, cy: 4 }]);
  assert.equal(tileAt(level, 8, 4), TILE.EMPTY, 'cegła zniknęła');
  assert.equal(tileAt(level, 8, 5), TILE.EMPTY, 'stal zniknęła przy mocy maksymalnej');
  assert.equal(bullet.dead, true);
});

test('woda, las i lód nie zatrzymują pocisku', () => {
  for (const char of ['~', '%', '-']) {
    const level = parseLevel(mapText({ '8,4': char, '8,5': char }), 1);
    const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
    const bullet = spawnBulletFor(tank);
    const events = runUntilEvent(bullet, level, [tank], [bullet]);
    assert.equal(events[0].type, 'bounds', `kafel '${char}'`);
  }
});

test('pocisk poza planszą zgłasza bounds i ginie', () => {
  const level = parseLevel(mapText(), 1);
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.UP });
  const bullet = spawnBulletFor(tank);
  const events = runUntilEvent(bullet, level, [tank], [bullet]);
  assert.equal(events[0].type, 'bounds');
  assert.equal(bullet.dead, true);
});

test('pocisk trafia w czołg przeciwnej strony', () => {
  const level = parseLevel(mapText(), 1);
  const player = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const enemy = createTank({ side: 'enemy', kind: 'basic', x: 12 * CELL, y: 4 * CELL, dir: DIR.LEFT });
  const bullet = spawnBulletFor(player);
  const events = runUntilEvent(bullet, level, [player, enemy], [bullet]);
  assert.equal(events[0].type, 'tank');
  assert.equal(events[0].tank, enemy);
  assert.equal(bullet.dead, true);
});

test('pocisk nie trafia w czołg własnej strony ani we właściciela', () => {
  const level = parseLevel(mapText(), 1);
  const enemy1 = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const enemy2 = createTank({ side: 'enemy', kind: 'basic', x: 12 * CELL, y: 4 * CELL, dir: DIR.LEFT });
  const bullet = spawnBulletFor(enemy1);
  const events = runUntilEvent(bullet, level, [enemy1, enemy2], [bullet]);
  assert.equal(events[0].type, 'bounds', 'pocisk przelatuje przez sojusznika');
});

test('pociski niszczą się wzajemnie', () => {
  const level = parseLevel(mapText(), 1);
  const player = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 10 * CELL, dir: DIR.RIGHT });
  const enemy = createTank({ side: 'enemy', kind: 'basic', x: 16 * CELL, y: 10 * CELL, dir: DIR.LEFT });
  const a = spawnBulletFor(player);
  const b = spawnBulletFor(enemy);
  const bullets = [a, b];
  let hit = null;
  for (let i = 0; i < 200 && !hit; i += 1) {
    for (const bullet of bullets) {
      if (bullet.dead) continue;
      const events = updateBullet(bullet, level, [player, enemy], bullets, 16);
      const found = events.find((e) => e.type === 'bullet');
      if (found) hit = found;
    }
  }
  assert.ok(hit, 'doszło do zderzenia pocisków');
  assert.equal(a.dead, true);
  assert.equal(b.dead, true);
});

test('trafienie w bazę zgłasza zdarzenie eagle', () => {
  const level = parseLevel(mapText(), 1);
  const enemy = createTank({ side: 'enemy', kind: 'basic', x: 12 * CELL, y: 20 * CELL, dir: DIR.DOWN });
  const bullet = spawnBulletFor(enemy);
  const events = runUntilEvent(bullet, level, [enemy], [bullet]);
  assert.equal(events[0].type, 'eagle');
});

test('pocisk poziomu 1 i wyżej leci szybciej', () => {
  const slow = createBullet({ owner: null, dir: DIR.UP, x: 0, y: 0, power: 0 });
  const fast = createBullet({ owner: null, dir: DIR.UP, x: 0, y: 0, power: 1 });
  assert.ok(fast.speed > slow.speed);
});
