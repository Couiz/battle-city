import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENEMIES_PER_STAGE, HUD_W, CANVAS_H, CANVAS_W, FIELD_PX, HUD_BG_COLOR,
} from '../js/constants.js';
import { enemyIconLayout, createHud } from '../js/hud.js';
import { BITMAPS, DIRECTIONAL } from '../js/sprites.js';
import { createGameState } from '../js/game.js';

test('brak wrogów to brak ikon', () => {
  assert.deepEqual(enemyIconLayout(0), []);
});

test('liczba ikon odpowiada liczbie pozostałych wrogów', () => {
  for (const count of [1, 5, ENEMIES_PER_STAGE]) {
    assert.equal(enemyIconLayout(count).length, count, `dla ${count}`);
  }
});

test('ikony układają się w dwie kolumny, wiersz po wierszu', () => {
  const layout = enemyIconLayout(4);
  assert.equal(layout[0].x, layout[2].x, 'pierwsza i trzecia ikona w tej samej kolumnie');
  assert.equal(layout[0].y, layout[1].y, 'pierwsza i druga ikona w tym samym wierszu');
  assert.ok(layout[2].y > layout[0].y, 'trzecia ikona niżej');
  assert.ok(layout[1].x > layout[0].x, 'druga ikona w prawej kolumnie');
});

test('wszystkie ikony mieszczą się w szerokości panelu', () => {
  for (const { x } of enemyIconLayout(ENEMIES_PER_STAGE)) {
    assert.ok(x >= 0 && x + 12 <= HUD_W, `ikona wychodzi z panelu: x=${x}`);
  }
});

test('powyżej 20 wrogów lista jest przycinana do 20 ikon', () => {
  assert.equal(enemyIconLayout(25).length, ENEMIES_PER_STAGE);
});

// --- pokrycie rysowania panelu -------------------------------------------
// `draw` jest w briefie „weryfikowany wzrokowo”, ale wzrok nie łapie regresji.
// Poniżej ten sam wzorzec atrap co w tests/renderer.test.js: atrapa arkusza
// zapisuje wywołania draw/text, atrapa kontekstu — fillRect.

class RecordingSheet {
  constructor() {
    this.drawCalls = [];
    this.textCalls = [];
  }

  draw(ctx, name, dx, dy, quarterTurns = 0) {
    this.drawCalls.push({ name, dx, dy, quarterTurns });
  }

  text(ctx, string, dx, dy, { spacing = 0, color = 'white' } = {}) {
    this.textCalls.push({
      string, dx, dy, spacing, color,
    });
  }
}

class RecordingContext {
  constructor() {
    this.fillRectCalls = [];
    this.fillStyle = '#000';
  }

  fillRect(x, y, w, h) {
    this.fillRectCalls.push({
      x, y, w, h, fillStyle: this.fillStyle,
    });
  }
}

// Stan z prawdziwej gry, z ustaloną liczbą wrogów jeszcze do wystawienia.
function playingState({ left = ENEMIES_PER_STAGE, lives = 3, stageIndex = 0 } = {}) {
  const state = createGameState({ stageIndex, rng: () => 0.5 });
  state.spawner.spawnedCount = state.spawner.queue.length - left;
  state.lives = lives;
  return state;
}

// Sprite’y kierunkowe (czołgi) mieszkają w DIRECTIONAL — HUD rysuje je bez obrotu,
// więc bierzemy klatkę „góra".
function spriteBitmap(name) {
  return BITMAPS[name] ?? DIRECTIONAL[name]?.[0];
}

// Szerokość sprite’a i napisu liczone z prawdziwych bitmap arkusza.
function spriteWidth(name) {
  return spriteBitmap(name)[0].length;
}

function spriteHeight(name) {
  return spriteBitmap(name).length;
}

// Metryka czcionki brana z prawdziwego glifu, nie przepisana z pamięci.
const GLYPH_W = spriteWidth('glyph-white-A');
const GLYPH_H = spriteHeight('glyph-white-A');

// Glify to stykające się kafle 8×8 — odstęp jest już w bitmapie, więc szerokość
// napisu to po prostu liczba znaków razy szerokość kafla (plus ewentualny spacing).
function textWidth(string, spacing = 0) {
  return string.length * (GLYPH_W + spacing);
}

function renderHud(state) {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  createHud(ctx, sheet).draw(state);
  return { sheet, ctx };
}

test('draw rysuje po jednej ikonie wroga na każdego pozostałego wroga', () => {
  const { sheet } = renderHud(playingState({ left: ENEMIES_PER_STAGE }));

  const icons = sheet.drawCalls.filter((c) => c.name === 'hud-enemy');
  assert.equal(icons.length, ENEMIES_PER_STAGE);
  assert.deepEqual(
    icons.map((c) => ({ x: c.dx, y: c.dy })),
    enemyIconLayout(ENEMIES_PER_STAGE).map((p) => ({ x: FIELD_PX + p.x, y: p.y })),
  );
});

test('liczba ikon maleje razem z liczbą pozostałych wrogów', () => {
  for (const left of [ENEMIES_PER_STAGE, 4, 1, 0]) {
    const { sheet } = renderHud(playingState({ left }));
    const icons = sheet.drawCalls.filter((c) => c.name === 'hud-enemy');
    assert.equal(icons.length, left, `dla ${left} pozostałych wrogów`);
  }
});

test('draw przycina ikony do 20 nawet przy dłuższej kolejce wrogów', () => {
  const state = playingState();
  state.spawner.queue = Array.from({ length: 25 }, () => 'basic');
  state.spawner.spawnedCount = 0;

  const { sheet } = renderHud(state);

  assert.equal(sheet.drawCalls.filter((c) => c.name === 'hud-enemy').length, ENEMIES_PER_STAGE);
});

// Napis tuż po podanej etykiecie — tak odczytujemy wartość licznika bez
// wiązania testu ze współrzędnymi panelu.
function valueAfter(textCalls, label) {
  const index = textCalls.findIndex((c) => c.string === label);
  assert.ok(index >= 0, `brak etykiety ${label}`);
  assert.ok(index + 1 < textCalls.length, `brak wartości po etykiecie ${label}`);
  return textCalls[index + 1].string;
}

test('draw wypisuje liczbę żyć, nigdy ujemną', () => {
  for (const [lives, expected] of [[3, '3'], [1, '1'], [0, '0'], [-1, '0']]) {
    const { sheet } = renderHud(playingState({ lives, stageIndex: 6 }));
    assert.equal(valueAfter(sheet.textCalls, '1P'), expected, `dla ${lives} żyć`);
  }
});

test('draw wypisuje ikonę gracza i etykietę licznika żyć', () => {
  const { sheet } = renderHud(playingState({ lives: 3 }));

  assert.equal(sheet.drawCalls.filter((c) => c.name === 'player-0-a').length, 1);
  assert.ok(sheet.textCalls.some((c) => c.string === '1P'), 'brak etykiety gracza');
});

test('draw wypisuje numer bieżącej planszy', () => {
  for (const [stageIndex, expected] of [[0, '1'], [9, '10'], [34, '35']]) {
    const { sheet } = renderHud(playingState({ stageIndex, lives: 3 }));
    assert.equal(valueAfter(sheet.textCalls, 'STAGE'), expected, `dla stageIndex ${stageIndex}`);
  }
});

test('draw używa wyłącznie znanych sprite’ów i glifów z czcionki arkusza', () => {
  const states = [
    playingState({ left: ENEMIES_PER_STAGE, lives: 3, stageIndex: 0 }),
    playingState({ left: 0, lives: 0, stageIndex: 34 }),
  ];

  for (const state of states) {
    const { sheet } = renderHud(state);
    for (const { name } of sheet.drawCalls) {
      assert.ok(spriteBitmap(name), `nieznany sprite: ${name}`);
    }
    for (const { string, color } of sheet.textCalls) {
      assert.match(string, /^[A-Z0-9 -]+$/, `napis spoza alfabetu czcionki: ${string}`);
      for (const char of string) {
        if (char === ' ') continue;
        assert.ok(BITMAPS[`glyph-${color}-${char}`],
          `czcionka nie zna znaku ${char} (${color}) z napisu ${string}`);
      }
    }
  }
});

test('draw nie wychodzi poza panel HUD', () => {
  const state = playingState({ left: ENEMIES_PER_STAGE, lives: 3, stageIndex: 34 });
  const { sheet, ctx } = renderHud(state);

  for (const { name, dx, dy } of sheet.drawCalls) {
    assert.ok(dx >= FIELD_PX, `sprite ${name} zaczyna się na polu gry: x=${dx}`);
    assert.ok(dx + spriteWidth(name) <= CANVAS_W, `sprite ${name} wychodzi poza canvas: x=${dx}`);
    assert.ok(dy >= 0 && dy + spriteHeight(name) <= CANVAS_H, `sprite ${name} wychodzi w pionie: y=${dy}`);
  }
  for (const { string, dx, dy, spacing } of sheet.textCalls) {
    assert.ok(dx >= FIELD_PX, `napis ${string} zaczyna się na polu gry: x=${dx}`);
    assert.ok(dx + textWidth(string, spacing) <= CANVAS_W, `napis ${string} wychodzi poza canvas: x=${dx}`);
    assert.ok(dy >= 0 && dy + GLYPH_H <= CANVAS_H, `napis ${string} wychodzi w pionie: y=${dy}`);
  }
  for (const { x, w } of ctx.fillRectCalls) {
    assert.ok(x >= FIELD_PX && x + w <= CANVAS_W, `wypełnienie wychodzi poza panel: x=${x} w=${w}`);
  }
});

// Pozycja licznika żyć musi wynikać z geometrii bloku ikon, a nie być wpisana
// na sztywno: przy pełnym komplecie ENEMIES_PER_STAGE ikon dolna krawędź bloku
// ma zostać nad etykietą gracza. Podniesienie ENEMIES_PER_STAGE przy zaszytej
// współrzędnej wywali ten test, zamiast po cichu nasunąć bloki na siebie.
test('blok ikon kończy się nad licznikiem żyć przy pełnym komplecie wrogów', () => {
  const { sheet } = renderHud(playingState({ left: ENEMIES_PER_STAGE }));

  const drawnIcons = sheet.drawCalls.filter((c) => c.name === 'hud-enemy');
  assert.equal(drawnIcons.length, ENEMIES_PER_STAGE);
  const iconsBottom = Math.max(...drawnIcons.map((c) => c.dy)) + spriteHeight('hud-enemy');
  const layoutBottom = Math.max(...enemyIconLayout(ENEMIES_PER_STAGE).map((p) => p.y))
    + spriteHeight('hud-enemy');
  assert.equal(iconsBottom, layoutBottom, 'draw rysuje ikony gdzie indziej niż enemyIconLayout');

  const livesLabel = sheet.textCalls.find((c) => c.string === '1P');
  assert.ok(livesLabel, 'brak etykiety gracza');
  assert.ok(
    livesLabel.dy >= iconsBottom,
    `etykieta żyć (y=${livesLabel.dy}) nachodzi na blok ikon kończący się na y=${iconsBottom}`,
  );

  // Cały panel poniżej też musi się zmieścić — numer planszy jest najniżej.
  const lowestText = Math.max(...sheet.textCalls.map((c) => c.dy)) + GLYPH_H;
  assert.ok(lowestText <= CANVAS_H, `dolny blok panelu wychodzi poza canvas: y2=${lowestText}`);
});

test('draw maluje tło panelu na całej jego szerokości', () => {
  const { ctx } = renderHud(playingState());

  assert.deepEqual(ctx.fillRectCalls, [{
    x: FIELD_PX, y: 0, w: HUD_W, h: CANVAS_H, fillStyle: HUD_BG_COLOR,
  }]);
});
