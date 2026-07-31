import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CELL, GRID, FIELD_PX, FIELD_X, FIELD_Y, CANVAS_W, CANVAS_H, TANK_PX,
  TILE, DIR, DIR_VEC, PLAYER_SPAWN, ENEMY_SPAWNS, KILL_POINTS,
  pxPerFrame, frames, SPEED, BULLET_SPEED, BULLET_SPEED_FAST,
  SHIELD_MS, SPAWN_SHIELD_MS, CLOCK_FREEZE_MS, SHOVEL_MS, AI_SHOOT_CHANCE,
  spawnIntervalMs,
} from '../js/constants.js';

test('wymiary pola gry wynikają z rozmiaru komórki i siatki', () => {
  assert.equal(FIELD_PX, CELL * GRID);
  assert.equal(FIELD_PX, 208);
  assert.equal(TANK_PX, CELL * 2, 'czołg zajmuje 2×2 komórki');
});

// Liczby zdjęte z pełnoekranowego zrzutu oryginału $REF/hg101-nes03.png (256×224,
// skala 1): czarny prostokąt pola gry zajmuje dokładnie x=16..223, y=8..215,
// reszta ekranu to szara ramka z paskiem HUD po prawej.
test('ekran ma rozdzielczość NES, a pole gry leży w nim tam, gdzie w oryginale', () => {
  assert.equal(CANVAS_W, 256);
  assert.equal(CANVAS_H, 224);
  assert.equal(FIELD_X, 16);
  assert.equal(FIELD_Y, 8);
});

test('pole gry mieści się w ekranie i zostawia miejsce na pasek boczny', () => {
  assert.equal(FIELD_X + FIELD_PX, 224, 'prawa krawędź pola');
  assert.equal(FIELD_Y + FIELD_PX, 216, 'dolna krawędź pola');
  assert.ok(CANVAS_W - (FIELD_X + FIELD_PX) >= 32, 'pasek boczny mieści ikony 8×8 w dwóch kolumnach');
  assert.ok(CANVAS_H - (FIELD_Y + FIELD_PX) >= 0, 'pole nie wychodzi poza dolną krawędź ekranu');
});

test('canvas w index.html ma dokładnie wymiary ekranu z constants', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const match = html.match(/<canvas[^>]*width="(\d+)"[^>]*height="(\d+)"/);
  assert.ok(match, 'nie znaleziono canvas z wymiarami w index.html');
  assert.deepEqual([Number(match[1]), Number(match[2])], [CANVAS_W, CANVAS_H]);
});

test('każdy kierunek ma wektor jednostkowy', () => {
  for (const dir of Object.values(DIR)) {
    const v = DIR_VEC[dir];
    assert.equal(Math.abs(v.x) + Math.abs(v.y), 1, `kierunek ${dir}`);
  }
});

test('pozycje startowe leżą w polu gry i są wyrównane do siatki', () => {
  for (const p of [PLAYER_SPAWN, ...ENEMY_SPAWNS]) {
    assert.equal(p.x % CELL, 0);
    assert.equal(p.y % CELL, 0);
    assert.ok(p.x >= 0 && p.x + TANK_PX <= FIELD_PX);
    assert.ok(p.y >= 0 && p.y + TANK_PX <= FIELD_PX);
  }
});

test('punktacja za typy wrogów zgodna ze specyfikacją', () => {
  assert.deepEqual(KILL_POINTS, { basic: 100, fast: 200, power: 300, armor: 400 });
});

test('enumeracja kafli ma unikalne wartości', () => {
  const values = Object.values(TILE);
  assert.equal(new Set(values).size, values.length);
});

test('helpery klatkowe przeliczają klatki NES na jednostki silnika', () => {
  assert.equal(pxPerFrame(1), 0.06);
  assert.equal(pxPerFrame(0.75), 0.045);
  assert.ok(Math.abs(frames(60) - 1000) < 1e-6);
  assert.ok(Math.abs(frames(640) - 10666.6666667) < 1e-6);
});

test('prędkości ruchu i pocisków odpowiadają oryginałowi NES', () => {
  // Wartości w px/klatkę z disassembly: gracz 0.75, zwykli wrogowie 0.5,
  // fast 1, pocisk 2, szybki pocisk 4 (docs/nes-physics-reference.md §2-3).
  assert.equal(SPEED.player, pxPerFrame(0.75));
  assert.equal(SPEED.basic, pxPerFrame(0.5));
  assert.equal(SPEED.power, pxPerFrame(0.5));
  assert.equal(SPEED.armor, pxPerFrame(0.5));
  assert.equal(SPEED.fast, pxPerFrame(1));
  assert.equal(BULLET_SPEED, pxPerFrame(2));
  assert.equal(BULLET_SPEED_FAST, pxPerFrame(4));
});

test('timery bonusów i tarcz odpowiadają oryginałowi NES', () => {
  // Hełm/zegar: 10 jednostek × 64 klatki; łopata: 20 × 64; tarcza po
  // respawnie: 3 × 64 (docs/nes-physics-reference.md §9).
  assert.equal(SHIELD_MS, frames(640));
  assert.equal(CLOCK_FREEZE_MS, frames(640));
  assert.equal(SHOVEL_MS, frames(1280));
  assert.equal(SPAWN_SHIELD_MS, frames(192));
  // Wrogowie: szansa strzału random & $1F == 0 → 1/32 na klatkę ($E174).
  assert.equal(AI_SHOOT_CHANCE, 1 / 32);
});

test('interwał spawnu wrogów maleje z numerem etapu jak w oryginale', () => {
  // $C39C-$C3A7: interwał = 190 − 4×etap klatek; etapy 36+ liczą się jak 35.
  assert.equal(spawnIntervalMs(1), frames(186));   // 3100 ms
  assert.equal(spawnIntervalMs(20), frames(110));
  assert.equal(spawnIntervalMs(35), frames(50));   // ≈833 ms
  assert.equal(spawnIntervalMs(36), spawnIntervalMs(35));
  assert.equal(spawnIntervalMs(100), spawnIntervalMs(35));
});
