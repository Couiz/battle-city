import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENEMIES_PER_STAGE, CANVAS_H, CANVAS_W, FIELD_X, FIELD_PX,
} from '../js/constants.js';
import { enemyIconLayout, createHud } from '../js/hud.js';
import { BITMAPS, DIRECTIONAL } from '../js/sprites.js';

// Pasek boczny oryginału: od prawej krawędzi pola gry do prawej krawędzi ekranu.
const SIDEBAR_LEFT = FIELD_X + FIELD_PX;   // 224

// Pozycje zdjęte z $REF/hg101-nes03.png (256×224, skala 1), potwierdzone
// na nes02/04/05/06. Testy wiążą je wprost — to jest właśnie ta wierność,
// której pilnujemy, więc każde przesunięcie panelu ma tu zapalić czerwone.
const REF = {
  iconsFirst: { x: 232, y: 16 },
  iconsSecondColumn: 240,
  iconsRowStep: 8,
  label: { x: 232, y: 128 },        // kafel „I" + glif „P" w (240,128)
  playerIcon: { x: 232, y: 136 },
  livesDigit: { x: 240, y: 136 },   // jedna cyfra dosunięta do prawej krawędzi
  flag: { x: 232, y: 176 },
  stageRow: 192,                    // numer planszy pod flagą
  numbersRight: 248,                // prawa krawędź dwukafelkowego pola liczb
};

test('brak wrogów to brak ikon', () => {
  assert.deepEqual(enemyIconLayout(0), []);
});

test('liczba ikon odpowiada liczbie pozostałych wrogów', () => {
  for (const count of [1, 5, ENEMIES_PER_STAGE]) {
    assert.equal(enemyIconLayout(count).length, count, `dla ${count}`);
  }
});

test('ikony wrogów stoją tam, gdzie w oryginale: dwie kolumny 8×8 od (232,16)', () => {
  const layout = enemyIconLayout(5);
  assert.deepEqual(layout[0], REF.iconsFirst);
  assert.deepEqual(layout[1], { x: REF.iconsSecondColumn, y: REF.iconsFirst.y });
  assert.deepEqual(layout[2], { x: REF.iconsFirst.x, y: REF.iconsFirst.y + REF.iconsRowStep });
  assert.deepEqual(layout[3], {
    x: REF.iconsSecondColumn, y: REF.iconsFirst.y + REF.iconsRowStep,
  });
  assert.deepEqual(layout[4], { x: REF.iconsFirst.x, y: REF.iconsFirst.y + 2 * REF.iconsRowStep });
});

test('wszystkie ikony mieszczą się w pasku bocznym', () => {
  for (const { x, y } of enemyIconLayout(ENEMIES_PER_STAGE)) {
    assert.ok(x >= SIDEBAR_LEFT, `ikona wchodzi na pole gry: x=${x}`);
    assert.ok(x + 8 <= CANVAS_W, `ikona wychodzi poza ekran: x=${x}`);
    assert.ok(y >= 0 && y + 8 <= CANVAS_H, `ikona wychodzi w pionie: y=${y}`);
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

// Render-facing fields copied by the WASM facade.
function playingState({ left = ENEMIES_PER_STAGE, lives = 3, stageIndex = 0 } = {}) {
  return {
    remainingEnemies: left,
    lives,
    stageNumber: (stageIndex % 35) + 1,
  };
}

// Sprite'y kierunkowe (czołgi) mieszkają w DIRECTIONAL — HUD rysuje je bez obrotu,
// więc bierzemy klatkę „góra".
function spriteBitmap(name) {
  return BITMAPS[name] ?? DIRECTIONAL[name]?.[0];
}

// Szerokość sprite'a i napisu liczone z prawdziwych bitmap arkusza.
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

function drawnAt(sheet, name) {
  const calls = sheet.drawCalls.filter((c) => c.name === name);
  assert.equal(calls.length, 1, `oczekiwano jednego sprite'a ${name}`);
  return { x: calls[0].dx, y: calls[0].dy };
}

function textAt(sheet, string) {
  const calls = sheet.textCalls.filter((c) => c.string === string);
  assert.equal(calls.length, 1, `oczekiwano jednego napisu "${string}"`);
  return { x: calls[0].dx, y: calls[0].dy, color: calls[0].color };
}

test('draw rysuje po jednej ikonie wroga na każdego pozostałego wroga', () => {
  const { sheet } = renderHud(playingState({ left: ENEMIES_PER_STAGE }));

  const icons = sheet.drawCalls.filter((c) => c.name === 'hud-enemy');
  assert.equal(icons.length, ENEMIES_PER_STAGE);
  assert.deepEqual(
    icons.map((c) => ({ x: c.dx, y: c.dy })),
    enemyIconLayout(ENEMIES_PER_STAGE),
    'draw rysuje ikony gdzie indziej niż enemyIconLayout',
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
  state.remainingEnemies = 25;

  const { sheet } = renderHud(state);

  assert.equal(sheet.drawCalls.filter((c) => c.name === 'hud-enemy').length, ENEMIES_PER_STAGE);
});

test('etykieta gracza to kafel rzymskiej jedynki plus glif P, w pozycji z oryginału', () => {
  const { sheet } = renderHud(playingState());

  assert.deepEqual(drawnAt(sheet, 'roman-1-black'), REF.label);
  const p = textAt(sheet, 'P');
  assert.deepEqual({ x: p.x, y: p.y }, { x: REF.label.x + GLYPH_W, y: REF.label.y });
  assert.equal(p.color, 'black', 'napisy na szarym pasku są czarne');
});

test('draw rysuje ikonę gracza i liczbę żyć w pozycjach z oryginału', () => {
  // Plansza 24, żeby numer planszy („24") nie mógł się pomylić z liczbą żyć.
  for (const [lives, expected] of [[3, '3'], [1, '1'], [0, '0'], [-1, '0']]) {
    const { sheet } = renderHud(playingState({ lives, stageIndex: 23 }));

    assert.deepEqual(drawnAt(sheet, 'hud-player'), REF.playerIcon);
    const digit = textAt(sheet, expected);
    assert.deepEqual({ x: digit.x, y: digit.y }, REF.livesDigit, `dla ${lives} żyć`);
    assert.equal(digit.color, 'black');
  }
});

test('dwucyfrowa liczba żyć nie wypycha się poza pasek, tylko rośnie w lewo', () => {
  const { sheet } = renderHud(playingState({ lives: 12 }));

  const digits = textAt(sheet, '12');
  assert.deepEqual({ x: digits.x, y: digits.y }, { x: REF.numbersRight - 2 * GLYPH_W, y: REF.livesDigit.y });
});

test('flaga i numer planszy stoją tam, gdzie w oryginale — numer pod flagą', () => {
  const { sheet } = renderHud(playingState({ stageIndex: 0 }));

  assert.deepEqual(drawnAt(sheet, 'hud-flag'), REF.flag);
  assert.equal(
    REF.stageRow, REF.flag.y + spriteHeight('hud-flag'),
    'numer planszy zaczyna się dokładnie pod flagą',
  );
});

test('numer planszy jest dosunięty do prawej: jedna cyfra w 240, dwie w 232', () => {
  for (const [stageIndex, expected, x] of [[0, '1', 240], [8, '9', 240], [9, '10', 232], [34, '35', 232]]) {
    const { sheet } = renderHud(playingState({ stageIndex, lives: 3 }));
    const number = textAt(sheet, expected);
    assert.deepEqual(
      { x: number.x, y: number.y }, { x, y: REF.stageRow },
      `dla stageIndex ${stageIndex}`,
    );
    assert.equal(number.color, 'black');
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

test('draw nie wychodzi poza pasek boczny i nie maluje po polu gry', () => {
  const state = playingState({ left: ENEMIES_PER_STAGE, lives: 3, stageIndex: 34 });
  const { sheet, ctx } = renderHud(state);

  for (const { name, dx, dy } of sheet.drawCalls) {
    assert.ok(dx >= SIDEBAR_LEFT, `sprite ${name} wchodzi na pole gry: x=${dx}`);
    assert.ok(dx + spriteWidth(name) <= CANVAS_W, `sprite ${name} wychodzi poza ekran: x=${dx}`);
    assert.ok(dy >= 0 && dy + spriteHeight(name) <= CANVAS_H, `sprite ${name} wychodzi w pionie: y=${dy}`);
  }
  for (const { string, dx, dy, spacing } of sheet.textCalls) {
    assert.ok(dx >= SIDEBAR_LEFT, `napis ${string} wchodzi na pole gry: x=${dx}`);
    assert.ok(dx + textWidth(string, spacing) <= CANVAS_W, `napis ${string} wychodzi poza ekran: x=${dx}`);
    assert.ok(dy >= 0 && dy + GLYPH_H <= CANVAS_H, `napis ${string} wychodzi w pionie: y=${dy}`);
  }
});

// Ramkę maluje `renderer.clear()` na całym ekranie, a wybuchy przy krawędzi
// planszy przycina klip z main.js — panel nie ma już czego zamalowywać.
test('panel nie maluje własnego tła', () => {
  const { ctx } = renderHud(playingState());

  assert.deepEqual(ctx.fillRectCalls, []);
});

// --- HUD dwóch graczy (co-op online) ---------------------------------------
// Widok sieciowy niesie `stats` per slot. Prawy pasek dostaje dwa liczniki
// żyć (1P w y=120, 2P w y=144), a wyniki stoją nad polem gry — solo zostaje
// piksel w piksel takie, jakie było.

const COOP_REF = {
  slotRow: [120, 144],
  scoreX: [FIELD_X, FIELD_X + 112],
  scoreRow: 0,
};

// Kształt widoku fasady sieciowej — tylko pola czytane przez HUD.
function networkState({ stats, left = 10, stageNumber = 1 } = {}) {
  return {
    remainingEnemies: left,
    stageNumber,
    localSlot: 0,
    stats: stats ?? [
      { slot: 0, tankId: 1, lives: 3, score: 1200 },
      { slot: 1, tankId: 2, lives: 2, score: 800 },
    ],
  };
}

function renderCoopHud(state) {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  createHud(ctx, sheet).draw(state, { multiplayer: true });
  return { sheet, ctx };
}

test('HUD online pokazuje osobne życia i wyniki obu slotów', () => {
  const { sheet } = renderCoopHud(networkState({ stats: [
    { slot: 0, lives: 3, score: 1200 }, { slot: 1, lives: 2, score: 800 },
  ] }));
  assert.ok(sheet.textCalls.some((c) => c.string === '1P 1200'));
  assert.ok(sheet.textCalls.some((c) => c.string === '2P 800'));
  const threeLives = textAt(sheet, '3');
  assert.deepEqual({ x: threeLives.x, y: threeLives.y }, {
    x: REF.numbersRight - GLYPH_W, y: COOP_REF.slotRow[0] + 8,
  });
  const twoLives = textAt(sheet, '2');
  assert.deepEqual({ x: twoLives.x, y: twoLives.y }, {
    x: REF.numbersRight - GLYPH_W, y: COOP_REF.slotRow[1] + 8,
  });
});

test('HUD online etykietuje sloty i daje drugiemu graczowi zielony czołg', () => {
  const { sheet } = renderCoopHud(networkState());

  const first = textAt(sheet, '1P');
  assert.deepEqual({ x: first.x, y: first.y }, { x: REF.label.x, y: COOP_REF.slotRow[0] });
  assert.equal(first.color, 'black');
  const second = textAt(sheet, '2P');
  assert.deepEqual({ x: second.x, y: second.y }, { x: REF.label.x, y: COOP_REF.slotRow[1] });

  assert.deepEqual(drawnAt(sheet, 'hud-player'), { x: REF.label.x, y: COOP_REF.slotRow[0] + 8 });
  assert.deepEqual(drawnAt(sheet, 'hud-player-green'), {
    x: REF.label.x, y: COOP_REF.slotRow[1] + 8,
  });
  assert.equal(
    sheet.drawCalls.filter((c) => c.name === 'roman-1-black').length, 0,
    'etykieta solo „I P" nie miesza się z licznikami slotów',
  );
});

test('wyniki online stoją nad polem gry, po sześć ostatnich cyfr', () => {
  const { sheet } = renderCoopHud(networkState({ stats: [
    { slot: 0, lives: 3, score: 1234567 }, { slot: 1, lives: 2, score: 42 },
  ] }));
  const first = textAt(sheet, '1P 234567');
  assert.deepEqual({ x: first.x, y: first.y }, { x: COOP_REF.scoreX[0], y: COOP_REF.scoreRow });
  const second = textAt(sheet, '2P 42');
  assert.deepEqual({ x: second.x, y: second.y }, { x: COOP_REF.scoreX[1], y: COOP_REF.scoreRow });
});

test('HUD online sortuje statystyki po slocie i nie schodzi z życiami poniżej zera', () => {
  const { sheet } = renderCoopHud(networkState({ stats: [
    { slot: 1, lives: -1, score: 0 }, { slot: 0, lives: 5, score: 0 },
  ] }));
  const zero = textAt(sheet, '0');
  assert.equal(zero.y, COOP_REF.slotRow[1] + 8, 'ujemne życia pokazują zero w wierszu 2P');
  const five = textAt(sheet, '5');
  assert.equal(five.y, COOP_REF.slotRow[0] + 8);
});

test('HUD online zachowuje ikony wrogów, flagę i numer planszy', () => {
  const { sheet } = renderCoopHud(networkState({ left: 7, stageNumber: 12 }));
  assert.equal(sheet.drawCalls.filter((c) => c.name === 'hud-enemy').length, 7);
  assert.deepEqual(drawnAt(sheet, 'hud-flag'), REF.flag);
  const stage = textAt(sheet, '12');
  assert.deepEqual({ x: stage.x, y: stage.y }, { x: REF.numbersRight - 2 * GLYPH_W, y: REF.stageRow });
});

test('HUD online używa wyłącznie znanych sprite’ów i glifów czcionki', () => {
  const { sheet } = renderCoopHud(networkState());
  for (const { name } of sheet.drawCalls) {
    assert.ok(spriteBitmap(name), `nieznany sprite: ${name}`);
  }
  for (const { string, color } of sheet.textCalls) {
    for (const char of string) {
      if (char === ' ') continue;
      assert.ok(BITMAPS[`glyph-${color}-${char}`],
        `czcionka nie zna znaku ${char} (${color}) z napisu ${string}`);
    }
  }
});

test('jawne multiplayer:false rysuje dokładnie to samo, co domyślne solo', () => {
  const state = playingState({ left: 5, lives: 2, stageIndex: 4 });
  const implicit = renderHud(state);
  const sheet = new RecordingSheet();
  createHud(new RecordingContext(), sheet).draw(state, { multiplayer: false });
  assert.deepEqual(sheet.drawCalls, implicit.sheet.drawCalls);
  assert.deepEqual(sheet.textCalls, implicit.sheet.textCalls);
});

// Blok ikon przy pełnym komplecie wrogów musi się skończyć nad etykietą gracza.
// Podniesienie ENEMIES_PER_STAGE wywali ten test, zamiast po cichu nasunąć bloki.
test('blok ikon kończy się nad etykietą gracza przy pełnym komplecie wrogów', () => {
  const { sheet } = renderHud(playingState({ left: ENEMIES_PER_STAGE }));

  const drawnIcons = sheet.drawCalls.filter((c) => c.name === 'hud-enemy');
  assert.equal(drawnIcons.length, ENEMIES_PER_STAGE);
  const iconsBottom = Math.max(...drawnIcons.map((c) => c.dy)) + spriteHeight('hud-enemy');
  assert.ok(
    REF.label.y >= iconsBottom,
    `etykieta gracza (y=${REF.label.y}) nachodzi na blok ikon kończący się na y=${iconsBottom}`,
  );
  assert.ok(
    REF.flag.y >= REF.livesDigit.y + GLYPH_H,
    'flaga nachodzi na licznik żyć',
  );
});
