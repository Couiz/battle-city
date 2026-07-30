import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CELL, GRID, TANK_PX, DIR, TILE, SPEED, ICE_SLIDE_MS } from '../js/constants.js';
import { parseLevel } from '../js/level.js';
import { rectsOverlap } from '../js/collision.js';
import { createTank, moveTank, snapAxis, tankSpeed, standingOnIce } from '../js/entities/tank.js';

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

const emptyLevel = () => parseLevel(mapText(), 1);

test('czołg jedzie w zadanym kierunku z prędkością swojego typu', () => {
  const level = emptyLevel();
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  tank.moveDir = DIR.RIGHT;
  moveTank(tank, level, [tank], 100);
  assert.equal(tank.rect.x, 4 * CELL + SPEED.player * 100);
  assert.equal(tank.rect.y, 4 * CELL);
  assert.equal(tank.moving, true);
  assert.equal(tank.dir, DIR.RIGHT);
});

test('czołg szybki jedzie dwa razy szybciej niż zwykły', () => {
  assert.equal(tankSpeed(createTank({ side: 'enemy', kind: 'fast', x: 0, y: 0, dir: DIR.DOWN })),
    2 * tankSpeed(createTank({ side: 'enemy', kind: 'basic', x: 0, y: 0, dir: DIR.DOWN })));
});

test('brak kierunku oznacza brak ruchu', () => {
  const level = emptyLevel();
  const tank = createTank({ side: 'player', kind: 'player', x: 32, y: 32, dir: DIR.UP });
  tank.moveDir = null;
  moveTank(tank, level, [tank], 100);
  assert.deepEqual([tank.rect.x, tank.rect.y], [32, 32]);
  assert.equal(tank.moving, false);
});

test('przy jazdzie w poziomie os pionowa jest dociagana do siatki', () => {
  const level = emptyLevel();
  const tank = createTank({ side: 'player', kind: 'player', x: 32, y: 34, dir: DIR.RIGHT });
  tank.moveDir = DIR.RIGHT;
  moveTank(tank, level, [tank], 100);
  assert.equal(tank.rect.y, 32, 'y dociągnięte do najbliższej wielokrotności 8 px');
});

test('ściana zatrzymuje czołg dokładnie przy jej krawędzi', () => {
  const level = parseLevel(mapText({ '6,4': '#', '6,5': '#' }), 1);
  const tank = createTank({ side: 'player', kind: 'player', x: 2 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  tank.moveDir = DIR.RIGHT;
  for (let i = 0; i < 60; i += 1) moveTank(tank, level, [tank], 16);
  assert.equal(tank.rect.x + TANK_PX, 6 * CELL);
  assert.equal(tank.moving, false);
});

test('ściana zatrzymuje czołg dokładnie przy jej krawędzi (w lewo)', () => {
  const level = parseLevel(mapText({ '2,4': '#', '2,5': '#' }), 1);
  const tank = createTank({ side: 'player', kind: 'player', x: 6 * CELL, y: 4 * CELL, dir: DIR.LEFT });
  tank.moveDir = DIR.LEFT;
  for (let i = 0; i < 60; i += 1) moveTank(tank, level, [tank], 16);
  assert.equal(tank.rect.x, 3 * CELL);
  assert.equal(tank.moving, false);
});

test('ściana zatrzymuje czołg dokładnie przy jej krawędzi (w górę)', () => {
  const level = parseLevel(mapText({ '4,2': '#', '5,2': '#' }), 1);
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 6 * CELL, dir: DIR.UP });
  tank.moveDir = DIR.UP;
  for (let i = 0; i < 60; i += 1) moveTank(tank, level, [tank], 16);
  assert.equal(tank.rect.y, 3 * CELL);
  assert.equal(tank.moving, false);
});

test('ściana zatrzymuje czołg dokładnie przy jej krawędzi (w dół)', () => {
  const level = parseLevel(mapText({ '4,8': '#', '5,8': '#' }), 1);
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  tank.moveDir = DIR.DOWN;
  for (let i = 0; i < 60; i += 1) moveTank(tank, level, [tank], 16);
  assert.equal(tank.rect.y + TANK_PX, 8 * CELL);
  assert.equal(tank.moving, false);
});

test('granica planszy zatrzymuje czołg', () => {
  const level = emptyLevel();
  const tank = createTank({ side: 'player', kind: 'player', x: 0, y: 0, dir: DIR.LEFT });
  tank.moveDir = DIR.LEFT;
  moveTank(tank, level, [tank], 100);
  assert.equal(tank.rect.x, 0);
});

test('woda blokuje, las i lód przepuszczają', () => {
  for (const [char, blocked] of [['~', true], ['%', false], ['-', false]]) {
    const level = parseLevel(mapText({ '6,4': char, '6,5': char }), 1);
    const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
    tank.moveDir = DIR.RIGHT;
    for (let i = 0; i < 20; i += 1) moveTank(tank, level, [tank], 16);
    assert.equal(tank.rect.x + TANK_PX <= 6 * CELL, blocked, `kafel '${char}'`);
  }
});

test('czołgi nie przechodzą przez siebie', () => {
  const level = emptyLevel();
  const mover = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const wall = createTank({ side: 'enemy', kind: 'basic', x: 8 * CELL, y: 4 * CELL, dir: DIR.LEFT });
  mover.moveDir = DIR.RIGHT;
  for (let i = 0; i < 30; i += 1) moveTank(mover, level, [mover, wall], 16);
  assert.ok(mover.rect.x + TANK_PX <= wall.rect.x);
});

test('czołg zatrzymuje się dokładnie przy krawędzi innego czołgu, gdy nie nakładają się na starcie', () => {
  const level = emptyLevel();
  const mover = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const wall = createTank({ side: 'enemy', kind: 'basic', x: 8 * CELL, y: 4 * CELL, dir: DIR.LEFT });
  mover.moveDir = DIR.RIGHT;
  for (let i = 0; i < 60; i += 1) moveTank(mover, level, [mover, wall], 16);
  assert.equal(mover.rect.x + TANK_PX, wall.rect.x, 'styk dokładnie przy krawędzi drugiego czołgu');
  assert.equal(mover.moving, false);
});

test('w pełni nałożone czołgi mogą się rozjechać zamiast zamarznąć', () => {
  const level = emptyLevel();
  const a = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const b = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.LEFT });
  assert.equal(rectsOverlap(a.rect, b.rect), true, 'test setup: czołgi zaczynają w pełnym nałożeniu');
  a.moveDir = DIR.RIGHT;
  b.moveDir = DIR.LEFT;
  for (let i = 0; i < 20; i += 1) {
    moveTank(a, level, [a, b], 16);
    moveTank(b, level, [a, b], 16);
  }
  assert.ok(a.rect.x > 4 * CELL, 'czołg a faktycznie się przesunął');
  assert.ok(b.rect.x < 4 * CELL, 'czołg b faktycznie się przesunął');
  assert.equal(rectsOverlap(a.rect, b.rect), false, 'po kilku krokach czołgi już się nie nakładają');
});

test('czołg wyjeżdżający z nałożenia nadal jest zatrzymywany przez trzeci, niezachodzący czołg', () => {
  const level = emptyLevel();
  const mover = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const overlapping = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.LEFT });
  const farWall = createTank({ side: 'enemy', kind: 'basic', x: 10 * CELL, y: 4 * CELL, dir: DIR.LEFT });
  mover.moveDir = DIR.RIGHT;
  for (let i = 0; i < 100; i += 1) moveTank(mover, level, [mover, overlapping, farWall], 16);
  // Nałożony czołg jest ignorowany, ale niezachodzący nadal blokuje na styk.
  assert.equal(mover.rect.x + TANK_PX, farWall.rect.x);
});

test('martwy czołg nie blokuje ruchu', () => {
  const level = emptyLevel();
  const mover = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  const ghost = createTank({ side: 'enemy', kind: 'basic', x: 8 * CELL, y: 4 * CELL, dir: DIR.LEFT });
  ghost.dead = true;
  mover.moveDir = DIR.RIGHT;
  for (let i = 0; i < 100; i += 1) moveTank(mover, level, [mover, ghost], 16);
  assert.ok(mover.rect.x > 8 * CELL, 'czołg minął martwego przeciwnika');
});

test('na lodzie czołg sunie po puszczeniu kierunku', () => {
  const level = parseLevel(mapText(Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [`${4 + i},4`, '-'])
      .concat(Array.from({ length: 8 }, (_, i) => [`${4 + i},5`, '-'])),
  )), 1);
  const tank = createTank({ side: 'player', kind: 'player', x: 4 * CELL, y: 4 * CELL, dir: DIR.RIGHT });
  assert.equal(standingOnIce(tank, level), true);
  tank.moveDir = DIR.RIGHT;
  moveTank(tank, level, [tank], 16);
  const afterInput = tank.rect.x;
  tank.moveDir = null;
  moveTank(tank, level, [tank], 16);
  assert.ok(tank.rect.x > afterInput, 'czołg przesunął się bez wciśniętego kierunku');
  assert.equal(tank.slide.dir, DIR.RIGHT);
  // Poślizg wygasa po ICE_SLIDE_MS.
  moveTank(tank, level, [tank], ICE_SLIDE_MS);
  const settled = tank.rect.x;
  moveTank(tank, level, [tank], 16);
  assert.equal(tank.rect.x, settled);
  assert.equal(tank.slide, null);
});

test('poza lodem nie ma poślizgu', () => {
  const level = emptyLevel();
  const tank = createTank({ side: 'player', kind: 'player', x: 32, y: 32, dir: DIR.RIGHT });
  tank.moveDir = DIR.RIGHT;
  moveTank(tank, level, [tank], 16);
  const stopped = tank.rect.x;
  tank.moveDir = null;
  moveTank(tank, level, [tank], 16);
  assert.equal(tank.rect.x, stopped);
});

test('snapAxis dociąga do najbliższej wielokrotności rozmiaru komórki', () => {
  assert.equal(snapAxis(0), 0);
  assert.equal(snapAxis(1), 0);
  assert.equal(snapAxis(3), 0);
  assert.equal(snapAxis(4), 8, 'połowa dystansu zaokrągla się w górę');
  assert.equal(snapAxis(34), 32);
  assert.equal(snapAxis(CELL * 3), CELL * 3);
});

test('faza gąsienic zmienia się tylko podczas ruchu', () => {
  const level = emptyLevel();
  const tank = createTank({ side: 'player', kind: 'player', x: 32, y: 32, dir: DIR.RIGHT });
  tank.moveDir = DIR.RIGHT;
  moveTank(tank, level, [tank], 100);
  const phase = tank.treadPhase;
  tank.moveDir = null;
  moveTank(tank, level, [tank], 100);
  assert.equal(tank.treadPhase, phase);
});
