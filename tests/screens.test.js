import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STAGE_COUNT, CURTAIN_MS, CLEARED_HOLD_MS, GAMEOVER_MS, PLAYER_LIVES,
  PAUSE_BLINK_MS, FIELD_PX, CANVAS_W, CANVAS_H, GLYPH_PX, DIR, TICK_MS,
} from '../js/constants.js';
import { createApp, createScreenRenderer } from '../js/screens.js';
// Komunikaty błędów pochodzą z fasady sesji — ekran musi je pomieścić w kadrze.
import { ERROR_TEXT } from '../js/net/session.js';
import { BITMAPS, DIRECTIONAL, bitmapSize } from '../js/sprites.js';
import { ink } from '../js/sprites/palette.js';
import { loadCore } from './helpers/wasm.mjs';

before(async () => {
  await loadCore();
});

// Atrapa wejścia: kolejkuje akcje do skonsumowania w kolejnym kroku.
function fakeInput() {
  const queued = new Set();
  let text = '';
  return {
    queue(name) { queued.add(name); },
    // Litery kodu pokoju idą osobnym kanałem, tak jak w `input.consumeText`.
    type(chars) { text += chars; },
    consumeAction(name) {
      if (!queued.has(name)) return false;
      queued.delete(name);
      return true;
    },
    consumeText() {
      const out = text;
      text = '';
      return out;
    },
    direction() { return null; },
  };
}

function memoryStorage() {
  let best = 0;
  return { get: () => best, set: (v) => (v > best ? ((best = v), true) : false) };
}

const app = () => createApp({ storage: memoryStorage(), rng: () => 0.5 });
const clearableApp = (storage = memoryStorage()) => createApp({
  storage,
  rng: () => 0xFFFFFFFF / 2 ** 32,
});

function advance(instance, input, ms, stepMs = 16) {
  for (let elapsed = 0; elapsed < ms; elapsed += stepMs) instance.step(stepMs, input);
}

function startPlaying(instance, input) {
  input.queue('start');
  instance.step(16, input);
  for (let i = 0; instance.screen === 'curtain' && i < 200; i += 1) {
    instance.step(16, input);
  }
  assert.equal(instance.screen, 'playing');
}

function driveUntilScreen(instance, input, expected, maxTicks = 12_000) {
  for (let tickIndex = 0; tickIndex < maxTicks; tickIndex += 1) {
    if (instance.state) {
      instance.state.controls.dir = null;
      instance.state.controls.shoot = true;
    }
    instance.step(TICK_MS, input);
    if (instance.screen === expected) return;
  }
  assert.fail(`screen did not reach ${expected} within ${maxTicks} ticks`);
}

test('gra startuje na ekranie tytułowym z planszą 1', () => {
  const instance = app();
  assert.equal(instance.screen, 'title');
  assert.equal(instance.startStageIndex, 0);
  assert.equal(instance.view().hiScore, 0);
});

test('na ekranie tytułowym da się wybrać planszę startową w zakresie 1-35', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('down');
  instance.step(16, input);
  assert.equal(instance.startStageIndex, 1);
  for (let i = 0; i < 100; i += 1) { input.queue('down'); instance.step(16, input); }
  assert.equal(instance.startStageIndex, STAGE_COUNT - 1, 'wybór nie wychodzi za planszę 35');
  for (let i = 0; i < 100; i += 1) { input.queue('up'); instance.step(16, input); }
  assert.equal(instance.startStageIndex, 0, 'wybór nie schodzi pod planszę 1');
});

test('Enter na ekranie tytułowym zaczyna kurtynę, a potem rozgrywkę', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'curtain');
  advance(instance, input, CURTAIN_MS + 32);
  assert.equal(instance.screen, 'playing');
  assert.equal(instance.state.lives, PLAYER_LIVES);
});

test('rozgrywka startuje od wybranej planszy', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('down');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);
  assert.equal(instance.state.stageIndex, 1);
  assert.equal(instance.view().stageNumber, 2);
});

test('Enter w trakcie gry przełącza pauzę w obie strony', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);
  assert.equal(instance.screen, 'playing');
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'paused');
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'playing');
});

test('pauza wstrzymuje logikę gry', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);
  input.queue('start');
  instance.step(16, input);
  const before = instance.state.elapsedMs;
  advance(instance, input, 500);
  assert.equal(instance.state.elapsedMs, before, 'czas gry nie płynie na pauzie');
});

test('zaliczona plansza pokazuje podsumowanie, potem kolejną planszę', () => {
  const instance = clearableApp();
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'cleared');
  assert.equal(instance.screen, 'cleared');
  const tally = instance.view().tally;
  assert.equal(tally.length, 4);
  advance(instance, input, CLEARED_HOLD_MS + 32);
  assert.equal(instance.screen, 'curtain');
  advance(instance, input, CURTAIN_MS + 32);
  assert.equal(instance.screen, 'playing');
  assert.equal(instance.state.stageIndex, 1);
});

test('zniszczenie bazy prowadzi do game over i powrotu na ekran tytułowy', () => {
  const instance = app();
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'gameover');
  assert.equal(instance.screen, 'gameover');
  advance(instance, input, GAMEOVER_MS + 32);
  assert.equal(instance.screen, 'title');
});

test('rekord zapisuje się po zakończeniu gry', () => {
  const storage = memoryStorage();
  const instance = createApp({ storage, rng: () => 0.5 });
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'gameover');
  const finalScore = instance.state.score;
  assert.ok(finalScore > 0, 'deterministic run must score before game over');
  assert.equal(storage.get(), finalScore);
  advance(instance, input, GAMEOVER_MS + 32);
  assert.equal(instance.view().hiScore, finalScore);
});

test('niższy wynik nie nadpisuje rekordu', () => {
  const storage = memoryStorage();
  storage.set(9000);
  const instance = createApp({ storage, rng: () => 0.5 });
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'gameover');
  assert.ok(instance.state.score < 9000, 'test setup: finished score stays below the record');
  assert.equal(storage.get(), 9000);
});

test('nowa gra po game over startuje z zerowym wynikiem i pełnymi życiami', () => {
  const instance = app();
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'gameover');
  advance(instance, input, GAMEOVER_MS + 32);
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);
  assert.equal(instance.state.score, 0);
  assert.equal(instance.state.lives, PLAYER_LIVES);
});

test('po planszy 35 gra wraca na planszę 1, zachowując wynik', () => {
  const instance = createApp({ storage: memoryStorage(), rng: () => 2 / 2 ** 32 });
  const input = fakeInput();
  for (let i = 0; i < STAGE_COUNT - 1; i += 1) { input.queue('down'); instance.step(16, input); }
  startPlaying(instance, input);
  assert.equal(instance.view().stageNumber, STAGE_COUNT);
  driveUntilScreen(instance, input, 'cleared');
  const score = instance.state.score;
  assert.ok(score > 0, 'deterministic stage 35 run must score');
  advance(instance, input, CLEARED_HOLD_MS + CURTAIN_MS + 64);
  assert.equal(instance.view().stageNumber, 1);
  assert.equal(instance.state.score, score);
});

test('stałe ekranów mają wartości z planu i są liczone w milisekundach', () => {
  assert.deepEqual(
    { CURTAIN_MS, CLEARED_HOLD_MS, GAMEOVER_MS, PAUSE_BLINK_MS },
    {
      CURTAIN_MS: 1500, CLEARED_HOLD_MS: 3000, GAMEOVER_MS: 3000, PAUSE_BLINK_MS: 400,
    },
  );
});

// --- pokrycie rysowania ekranów -------------------------------------------
// Ten sam wzorzec atrap co w tests/hud.test.js i tests/renderer.test.js: atrapa
// arkusza zapisuje wywołania text/draw, atrapa kontekstu — fillRect razem
// z obowiązującym w tej chwili fillStyle.

class RecordingSheet {
  constructor() {
    this.textCalls = [];
    this.drawCalls = [];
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

function recorder() {
  const ctx = new RecordingContext();
  const sheet = new RecordingSheet();
  return { ctx, sheet, screens: createScreenRenderer(ctx, sheet) };
}

// Ta sama wysyłka co w pętli rysowania w js/main.js — jeden ekran, jedna metoda.
function drawScreen(screens, view) {
  if (view.screen === 'title') screens.drawTitle(view);
  else if (view.screen === 'cleared') screens.drawCleared(view);
  else if (view.screen === 'curtain') screens.drawCurtain(view, CURTAIN_MS);
  else if (view.screen === 'paused') screens.drawPause(view);
  else if (view.screen === 'gameover') screens.drawGameOver(view, GAMEOVER_MS);
}

// Zbiór znaków, które arkusz naprawdę potrafi narysować — czytany z BITMAPS,
// a nie przepisany z pamięci. `sheet.text` rzuca `nieznany sprite:` na wszystkim
// innym, więc jeden wykrzyknik albo polski ogonek wysypuje pętlę renderowania.
const GLYPHS = new Set(
  Object.keys(BITMAPS).filter((name) => name.startsWith('glyph-white-'))
    .map((name) => name.slice('glyph-white-'.length)),
);

function unknownChars(string) {
  return [...string.toUpperCase()].filter((char) => char !== ' ' && !GLYPHS.has(char));
}

// Środek napisu w polu gry, liczony z metryki czcionki wziętej z arkusza.
// Glify stykają się (kafle 8×8), więc krok kursora = szerokość glifu.
const TEXT_ADVANCE = BITMAPS['glyph-white-A'][0].length;

function textWidth(string) {
  return string.length * TEXT_ADVANCE;
}

// Ekrany pełnoekranowe centrują się na całej klatce 256×224…
function isCentered({ string, dx }) {
  return Math.abs((dx + textWidth(string) / 2) - CANVAS_W / 2) <= 1;
}

// …a nakładki rozgrywki (PAUSE, GAME OVER) na polu gry, bo main.js rysuje je
// po translacji do (FIELD_X, FIELD_Y).
function isCenteredInField({ string, dx }) {
  return Math.abs((dx + textWidth(string) / 2) - FIELD_PX / 2) <= 1;
}

test('arkusz zna wszystkie znaki, których używają ekrany', () => {
  // Test testu: gdyby GLYPHS albo unknownChars milcząco przepuszczały wszystko,
  // poniższe asercje na pustych listach nic by nie znaczyły.
  assert.ok(GLYPHS.size >= 37, `oczekiwano co najmniej 37 glifów, jest ${GLYPHS.size}`);
  assert.deepEqual(unknownChars('OK 1990-'), []);
  assert.deepEqual(unknownChars('PAUZA!'), ['!']);
  assert.deepEqual(unknownChars('ZALICZONE PLANSZĘ'), ['Ę']);
});

test('każdy napis ekranu tytułowego składa się ze znanych znaków', () => {
  for (const hiScore of [0, 7, 999999, Number.MAX_SAFE_INTEGER]) {
    for (const startStageNumber of [1, 9, STAGE_COUNT]) {
      const { sheet, screens } = recorder();
      screens.drawTitle({ screen: 'title', hiScore, startStageNumber });
      assert.ok(sheet.textCalls.length > 0, 'ekran tytułowy nic nie narysował');
      for (const call of sheet.textCalls) {
        assert.deepEqual(unknownChars(call.string), [], `nieznany znak w "${call.string}"`);
      }
    }
  }
});

// Pozycje zdjęte z $REF/hg101-nes01.png (256×224, ten sam kadr co nasz canvas):
// górna linia w wierszu 16 od kafla 16, logo w (28,40), menu w kolumnie 88 co 16 px
// od 128, kursor-czołg w (64,124). Test pinuje je co do piksela, bo „na oko podobnie"
// to za mało — cały sens zadania to wierność układu.
const TITLE_REF = {
  roman: { x: 16, y: 16 },
  logo: { x: 28, y: 40 },
  cursor: { x: 64, y: 124 },
  menuX: 88,
  menuY: [128, 144, 160],
};

test('ekran tytułowy czyści canvas i odtwarza układ oryginału', () => {
  const { ctx, sheet, screens } = recorder();
  screens.drawTitle({ screen: 'title', hiScore: 12300, startStageNumber: 7 });

  assert.deepEqual(ctx.fillRectCalls, [{
    x: 0, y: 0, w: CANVAS_W, h: CANVAS_H, fillStyle: '#000',
  }], 'tło musi zakryć także panel boczny');

  // Górna linia: „I- 00  HI- <rekord>". Rzymska jedynka to osobny kafel, nie litera I,
  // więc napis zaczyna się od myślnika w kaflu obok.
  assert.deepEqual(sheet.textCalls.map((c) => c.string), [
    '-    00 HI- 12300', 'START', 'STAGE 7', 'M MUTE',
  ]);
  assert.deepEqual(sheet.textCalls.map((c) => [c.dx, c.dy]), [
    [TITLE_REF.roman.x + GLYPH_PX, TITLE_REF.roman.y],
    [TITLE_REF.menuX, TITLE_REF.menuY[0]],
    [TITLE_REF.menuX, TITLE_REF.menuY[1]],
    [TITLE_REF.menuX, TITLE_REF.menuY[2]],
  ]);
  for (const call of sheet.textCalls) {
    assert.deepEqual(unknownChars(call.string), [], `nieznany znak w "${call.string}"`);
    assert.ok(call.dx >= 0 && call.dx + textWidth(call.string) <= CANVAS_W, 'napis w kadrze');
    assert.ok(call.dy >= 0 && call.dy + BITMAPS['glyph-white-A'].length <= CANVAS_H, 'napis w kadrze');
  }

  assert.deepEqual(sheet.drawCalls, [
    { name: 'roman-1-white', dx: 16, dy: 16, quarterTurns: 0 },
    { name: 'title-logo', dx: 28, dy: 40, quarterTurns: 0 },
    { name: 'player-0-a', dx: 64, dy: 124, quarterTurns: DIR.RIGHT },
  ]);
});

test('logo tytułowe mieści się w kadrze i nie zachodzi na linię rekordu ani na menu', () => {
  const { w, h } = bitmapSize(BITMAPS['title-logo']);
  assert.ok(TITLE_REF.logo.x + w <= CANVAS_W, 'logo nie wychodzi poza prawą krawędź');
  assert.ok(TITLE_REF.logo.y + h <= CANVAS_H, 'logo nie wychodzi poza dolną krawędź');
  assert.ok(TITLE_REF.logo.y >= TITLE_REF.roman.y + GLYPH_PX, 'logo pod linią rekordu');
  assert.ok(TITLE_REF.logo.y + h <= TITLE_REF.cursor.y, 'logo nad kursorem menu');
});

test('kurtyna zasuwa się w pierwszej połowie, a numer planszy pokazuje po zamknięciu', () => {
  // Kurtyna oryginału zakrywa cały ekran razem z ramką i paskiem HUD, więc
  // main.js rysuje ją poza translacją pola — stąd wymiary całej klatki.
  const half = CANVAS_H / 2;
  const samples = [0, CURTAIN_MS / 4, CURTAIN_MS / 2, CURTAIN_MS - 1];
  const heights = [];
  for (const screenMs of samples) {
    const { ctx, sheet, screens } = recorder();
    screens.drawCurtain({ screen: 'curtain', screenMs, stageNumber: 12 }, CURTAIN_MS);

    assert.equal(ctx.fillRectCalls.length, 2, 'zawsze dwie zasłony');
    const [top, bottom] = ctx.fillRectCalls;
    assert.equal(top.fillStyle, ink('darkGray'), 'kurtyna w szarości z palety, nie w literale');
    assert.deepEqual({ x: top.x, y: top.y, w: top.w }, { x: 0, y: 0, w: CANVAS_W });
    assert.equal(top.h, bottom.h, 'obie zasłony tej samej wysokości');
    assert.equal(bottom.y, CANVAS_H - bottom.h, 'dolna zasłona wjeżdża od dołu');
    assert.ok(top.h <= half, 'zasłona nie przekracza połowy ekranu');
    // Oryginał zasuwa kurtynę kaflami, nie ułamkami piksela.
    assert.equal(top.h % 8, 0, 'wysokość zasłony jest wielokrotnością kafla 8 px');
    heights.push(top.h);

    const closed = screenMs >= CURTAIN_MS / 2;
    assert.deepEqual(
      sheet.textCalls.map((c) => c.string),
      closed ? ['STAGE 12'] : [],
      `dla screenMs=${screenMs}`,
    );
    for (const call of sheet.textCalls) {
      assert.deepEqual(unknownChars(call.string), []);
      assert.ok(isCentered(call), 'numer planszy wyśrodkowany');
      assert.equal(call.color, 'black', 'na szarej kurtynie napis jest czarny');
    }
  }
  assert.deepEqual(heights, [0, half / 2, half, half], 'zasłony domykają się liniowo');
});

test('numer planszy na kurtynie nigdy nie wychodzi poza znane cyfry', () => {
  for (let stageNumber = 1; stageNumber <= STAGE_COUNT; stageNumber += 1) {
    const { sheet, screens } = recorder();
    screens.drawCurtain({ screen: 'curtain', screenMs: CURTAIN_MS, stageNumber }, CURTAIN_MS);
    assert.deepEqual(sheet.textCalls.map((c) => c.string), [`STAGE ${stageNumber}`]);
    assert.deepEqual(unknownChars(sheet.textCalls[0].string), []);
  }
});

test('napis PAUSE miga z okresem dwóch PAUSE_BLINK_MS', () => {
  const visible = [];
  for (let screenMs = 0; screenMs < PAUSE_BLINK_MS * 4; screenMs += PAUSE_BLINK_MS / 2) {
    const { sheet, screens } = recorder();
    screens.drawPause({ screen: 'paused', screenMs });
    if (sheet.textCalls.length) {
      assert.deepEqual(sheet.textCalls.map((c) => c.string), ['PAUSE']);
      assert.deepEqual(unknownChars('PAUSE'), []);
      assert.ok(isCenteredInField(sheet.textCalls[0]), 'PAUSE wyśrodkowany w polu gry');
      visible.push(true);
    } else {
      visible.push(false);
    }
  }
  assert.deepEqual(visible, [
    false, false, true, true,
    false, false, true, true,
  ], 'pół okresu widoczny, pół schowany');
});

test('pauza nie zamalowuje planszy — rysuje się na wierzchu rozgrywki', () => {
  const { ctx, screens } = recorder();
  screens.drawPause({ screen: 'paused', screenMs: PAUSE_BLINK_MS });
  assert.deepEqual(ctx.fillRectCalls, [], 'żadnego tła pod napisem');
});

// Kolumny podsumowania zdjęte z $REF/score-tally-frame.png (klatka wideo — układ,
// nie kolory). Po przeliczeniu na nasz kadr 256×224: „HI-SCORE" w (64,16), wartości
// w kolumnie 152, „I-PLAYER" w (24,48), wynik dosunięty do 88, cztery wiersze co
// 24 px od 88, kreska i „TOTAL" na dole.
const TALLY_REF = {
  rowY: [88, 112, 136, 160],
  pointsRight: 56,
  ptsX: 64,
  countRight: 112,
  iconX: 120,
  totalY: 176,
};

test('podsumowanie planszy odtwarza kolumny oryginału i wypisuje cztery wiersze', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);
  instance.state.kills = { basic: 3, fast: 2, power: 1, armor: 4 };
  instance.state.score = 4321;

  const view = { ...instance.view(), screen: 'cleared', hiScore: 20000 };
  const { ctx, sheet, screens } = recorder();
  screens.drawCleared(view);

  assert.deepEqual(ctx.fillRectCalls, [
    { x: 0, y: 0, w: CANVAS_W, h: CANVAS_H, fillStyle: '#000' },
    // Kreska nad sumą, w tej samej kolumnie co liczby zestrzeleń i ikony.
    { x: 96, y: 172, w: 64, h: 2, fillStyle: ink('white') },
  ]);

  assert.deepEqual(sheet.textCalls.map((c) => [c.string, c.dx, c.dy, c.color]), [
    ['HI-SCORE', 64, 16, 'red'],
    ['20000', 152, 16, 'orange'],
    ['STAGE', 96, 32, 'white'],
    ['1', 152, 32, 'white'],
    ['-PLAYER', 32, 48, 'red'],
    ['4321', 88 - 4 * 8, 64, 'orange'],
    ['300', TALLY_REF.pointsRight - 3 * 8, 88, 'white'],
    ['PTS', TALLY_REF.ptsX, 88, 'white'],
    ['3', TALLY_REF.countRight - 8, 88, 'white'],
    ['400', TALLY_REF.pointsRight - 3 * 8, 112, 'white'],
    ['PTS', TALLY_REF.ptsX, 112, 'white'],
    ['2', TALLY_REF.countRight - 8, 112, 'white'],
    ['300', TALLY_REF.pointsRight - 3 * 8, 136, 'white'],
    ['PTS', TALLY_REF.ptsX, 136, 'white'],
    ['1', TALLY_REF.countRight - 8, 136, 'white'],
    ['1600', TALLY_REF.pointsRight - 4 * 8, 160, 'white'],
    ['PTS', TALLY_REF.ptsX, 160, 'white'],
    ['4', TALLY_REF.countRight - 8, 160, 'white'],
    ['TOTAL', 48, TALLY_REF.totalY, 'white'],
    ['2600', 160 - 4 * 8, TALLY_REF.totalY, 'white'],
  ]);
  for (const call of sheet.textCalls) {
    assert.deepEqual(unknownChars(call.string), [], `nieznany znak w "${call.string}"`);
    assert.ok(call.dx >= 0 && call.dx + textWidth(call.string) <= CANVAS_W, 'napis w kadrze');
  }

  // Rzymska jedynka „I-PLAYER" i ikony czterech rodzajów wroga, zwrócone do góry.
  assert.deepEqual(sheet.drawCalls, [
    { name: 'roman-1-red', dx: 24, dy: 48, quarterTurns: 0 },
    { name: 'enemy-basic-a', dx: TALLY_REF.iconX, dy: 84, quarterTurns: DIR.UP },
    { name: 'enemy-fast-a', dx: TALLY_REF.iconX, dy: 108, quarterTurns: DIR.UP },
    { name: 'enemy-power-a', dx: TALLY_REF.iconX, dy: 132, quarterTurns: DIR.UP },
    // Pancerny w wariancie nietkniętym (cztery trafienia do zniszczenia).
    { name: 'enemy-armor-4-a', dx: TALLY_REF.iconX, dy: 156, quarterTurns: DIR.UP },
  ]);
  for (const call of sheet.drawCalls.slice(1)) {
    assert.ok(DIRECTIONAL[call.name], `${call.name} musi być sprite'em kierunkowym`);
  }
});

test('podsumowanie bez zestrzeleń pokazuje same zera, nie puste pola', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);

  const { sheet, screens } = recorder();
  screens.drawCleared({ ...instance.view(), screen: 'cleared' });
  assert.deepEqual(sheet.textCalls.map((c) => c.string), [
    'HI-SCORE', '0',
    'STAGE', '1',
    '-PLAYER', '0',
    '0', 'PTS', '0',
    '0', 'PTS', '0',
    '0', 'PTS', '0',
    '0', 'PTS', '0',
    'TOTAL', '0',
  ]);
});

test('napis GAME OVER wjeżdża z dołu i zatrzymuje się w połowie ekranu', () => {
  const ys = [];
  for (const screenMs of [0, GAMEOVER_MS / 4, GAMEOVER_MS / 2, GAMEOVER_MS]) {
    const { ctx, sheet, screens } = recorder();
    screens.drawGameOver({ screen: 'gameover', screenMs }, GAMEOVER_MS);
    assert.deepEqual(ctx.fillRectCalls, [], 'plansza zostaje widoczna pod napisem');
    assert.deepEqual(sheet.textCalls.map((c) => c.string), ['GAME OVER']);
    assert.deepEqual(unknownChars('GAME OVER'), []);
    assert.ok(isCenteredInField(sheet.textCalls[0]), 'GAME OVER wyśrodkowany w polu gry');
    ys.push(sheet.textCalls[0].dy);
  }
  assert.deepEqual(ys, [FIELD_PX, 154, FIELD_PX / 2 - 4, FIELD_PX / 2 - 4]);
});

test('żaden napis w pełnej rozgrywce nie wychodzi poza znane znaki', () => {
  const storage = memoryStorage();
  storage.set(999999);
  const instance = clearableApp(storage);
  const input = fakeInput();
  const { sheet, screens } = recorder();
  const seen = new Set();

  function frame(steps) {
    for (let i = 0; i < steps; i += 1) {
      instance.step(TICK_MS, input);
      const view = instance.view();
      const before = sheet.textCalls.length;
      drawScreen(screens, view);
      for (const call of sheet.textCalls.slice(before)) seen.add(call.string);
    }
  }

  frame(5);
  input.queue('down');
  frame(3);
  input.queue('up');
  frame(3);
  input.queue('start');
  frame(1);
  instance.state.controls.shoot = true;
  frame(Math.ceil(CURTAIN_MS / 16) + 3);       // kurtyna -> rozgrywka
  input.queue('start');
  frame(Math.ceil(PAUSE_BLINK_MS * 3 / 16));   // pauza z miganiem
  input.queue('start');
  frame(2);
  for (let i = 0; instance.screen === 'playing' && i < 12_000; i += 1) {
    instance.state.controls.shoot = true;
    frame(1);
  }
  assert.equal(instance.screen, 'cleared');
  frame(Math.ceil((CLEARED_HOLD_MS + CURTAIN_MS) / 16) + 8);
  for (let i = 0; instance.screen === 'playing' && i < 12_000; i += 1) {
    instance.state.controls.shoot = true;
    frame(1);
  }
  assert.equal(instance.screen, 'gameover');
  frame(Math.ceil(GAMEOVER_MS / 16) + 8);      // game over -> ekran tytułowy
  frame(3);

  assert.equal(instance.screen, 'title', 'przebieg musi domknąć pełne kółko');
  assert.ok(seen.size >= 15, `za mało różnych napisów w przebiegu: ${seen.size}`);
  assert.ok(seen.has('-    00 HI- 999999'), 'rekord trafia na górną linię ekranu tytułowego');
  for (const string of seen) {
    assert.deepEqual(unknownChars(string), [], `nieznany znak w "${string}"`);
    assert.equal(string, string.toUpperCase(), `napis nie jest wersalikami: "${string}"`);
  }
});

// --- pozostałe zachowania maszyny stanów ----------------------------------

test('widok bez rozgrywki pokazuje wybraną planszę i puste podsumowanie', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('down');
  instance.step(16, input);
  const view = instance.view();
  assert.deepEqual(view.tally, []);
  assert.equal(view.totalPoints, 0);
  assert.equal(view.score, 0);
  assert.equal(view.startStageNumber, 2);
  assert.equal(view.stageNumber, 2, 'bez stanu numer planszy bierze się z wyboru');
});

test('pauza zgłasza dźwięk raz, a nie w każdej klatce', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);
  instance.state.sounds.length = 0;

  input.queue('start');
  instance.step(16, input);
  assert.deepEqual(instance.state.sounds, ['pause']);

  // Pętla główna opróżnia listę po odtworzeniu — na pauzie nikt jej nie zapełnia.
  instance.state.sounds.length = 0;
  advance(instance, input, 500);
  assert.deepEqual(instance.state.sounds, []);
});

test('dźwięk startu planszy przeżywa całą kurtynę', () => {
  const instance = clearableApp();
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'cleared');
  advance(instance, input, CLEARED_HOLD_MS + 32);

  assert.equal(instance.screen, 'curtain');
  assert.deepEqual(instance.state.sounds, ['stage-start'], 'startStage zgłasza dźwięk');
  advance(instance, input, CURTAIN_MS - 200);
  assert.deepEqual(instance.state.sounds, ['stage-start'], 'kurtyna nie woła tick, więc nie czyści');
});

test('efekty stoją nieruchomo na ekranie game over', () => {
  const instance = app();
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'gameover');

  assert.equal(instance.screen, 'gameover');
  assert.ok(instance.state.effects.length > 0, 'game-over tick leaves its explosion visible');
  const frozen = instance.state.effects.map((e) => e.msLeft);
  advance(instance, input, GAMEOVER_MS - 200);
  assert.deepEqual(instance.state.effects.map((e) => e.msLeft), frozen,
    'wybuch zostaje na ekranie, bo maszyna nie woła tick poza rozgrywką');
});

test('rekord z poprzedniej gry widać na ekranie tytułowym następnej', () => {
  const storage = memoryStorage();
  const instance = createApp({ storage, rng: () => 0.5 });
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'gameover');
  const finalScore = instance.state.score;
  advance(instance, input, GAMEOVER_MS + 32);

  assert.equal(instance.screen, 'title');
  assert.equal(instance.state, null, 'stan gry zwolniony po powrocie do tytułu');
  const { sheet, screens } = recorder();
  screens.drawTitle(instance.view());
  assert.ok(sheet.textCalls.some((c) => c.string === `-    00 HI- ${finalScore}`));
});

test('js/screens.js nie sięga do DOM ani do modułów przeglądarki', () => {
  const source = readFileSync(new URL('../js/screens.js', import.meta.url), 'utf8');
  for (const forbidden of ['document', 'window', 'localStorage', 'requestAnimationFrame', 'canvas']) {
    assert.ok(!source.includes(forbidden), `screens.js odwołuje się do ${forbidden}`);
  }
  const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(
    imports,
    ['./constants.js', './core.js', './sprites/palette.js'],
    'lista importów musi zostać wąska',
  );
});

test('logika ekranów nie sięga po Math.random poza wstrzykniętym rng', () => {
  const source = readFileSync(new URL('../js/screens.js', import.meta.url), 'utf8');
  const uses = [...source.matchAll(/Math\.random/g)];
  assert.equal(uses.length, 1, 'jedyne dozwolone wystąpienie to domyślna wartość parametru rng');
  assert.ok(source.includes('rng = Math.random'), 'i tylko jako domyślny parametr');
});

// --- zaległe akcje jednorazowe na granicy ekranów -------------------------
// `consumeAction` to kolejka bez terminu ważności: klawisz wciśnięty na jednym
// ekranie czekał do skutku i odczytywał go dopiero następny ekran.

test('Enter wciśnięty na kurtynie nie startuje planszy od razu na pauzie', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'curtain');

  // Niecierpliwy gracz dobija Enter w trakcie kurtyny.
  input.queue('start');
  advance(instance, input, CURTAIN_MS + 32);

  assert.equal(instance.screen, 'playing', 'gra ma ruszyć, a nie stanąć na pauzie');
  assert.equal(instance.state.elapsedMs > 0, true, 'logika gry faktycznie ruszyła');
});

test('Enter z ekranu podsumowania nie pauzuje kolejnej planszy', () => {
  const instance = clearableApp();
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'cleared');
  assert.equal(instance.screen, 'cleared');

  input.queue('start');
  advance(instance, input, CLEARED_HOLD_MS + CURTAIN_MS + 64);
  assert.equal(instance.screen, 'playing');
});

// Osobno dla 'up' i dla 'down': zakolejkowane razem znoszą się nawzajem w jednym
// `stepTitle` i przeciek zostałby niezauważony.
for (const stale of ['up', 'down']) {
  test(`zaległe '${stale}' z rozgrywki nie przesuwa wyboru planszy po powrocie na tytuł`, () => {
    const instance = app();
    const input = fakeInput();
    input.queue('down');
    instance.step(16, input);
    input.queue('down');
    instance.step(16, input);
    assert.equal(instance.startStageIndex, 2);

    input.queue('start');
    instance.step(16, input);
    advance(instance, input, CURTAIN_MS + 32);
    assert.equal(instance.screen, 'playing');

    // Gracz jeździ czołgiem — ArrowUp/ArrowDown kolejkują też akcje menu.
    input.queue(stale);
    driveUntilScreen(instance, input, 'gameover');
    advance(instance, input, GAMEOVER_MS + 64);

    assert.equal(instance.screen, 'title');
    assert.equal(instance.startStageIndex, 2, 'wybór planszy nie może się sam przesunąć');
  });
}

test('Enter wciśnięty w trakcie rozgrywki nadal pauzuje', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);
  assert.equal(instance.screen, 'playing');

  // Wciśnięcie po pojawieniu się nowego ekranu, nie w chwili przejścia.
  advance(instance, input, 200);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'paused');

  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'playing', 'wyjście z pauzy też działa');
});

test('strzałka na ekranie tytułowym nadal przesuwa wybór planszy', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('down');
  instance.step(16, input);
  input.queue('down');
  instance.step(16, input);
  assert.equal(instance.startStageIndex, 2);
  input.queue('up');
  instance.step(16, input);
  assert.equal(instance.startStageIndex, 1);
});

test('nowa gra po powrocie na tytuł nadal rusza z Entera', () => {
  const instance = app();
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'gameover');
  advance(instance, input, GAMEOVER_MS + 64);
  assert.equal(instance.screen, 'title');

  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'curtain', 'Enter po powrocie na tytuł startuje nową grę');
});

test('wyciszenie przeżywa zmianę ekranu, choć akcje ekranowe są kasowane', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'curtain');

  // Gracz wycisza dźwięk w trakcie kurtyny i dobija Enter.
  input.queue('mute');
  input.queue('start');
  input.queue('up');
  advance(instance, input, CURTAIN_MS + 32);

  assert.equal(instance.screen, 'playing', 'Enter z kurtyny skasowany');
  assert.equal(input.consumeAction('mute'), true, 'mute musi doczekać na warstwę audio');
  assert.equal(input.consumeAction('start'), false, 'start skasowany na granicy ekranu');
  assert.equal(input.consumeAction('up'), false, 'up skasowany na granicy ekranu');
});

test('akcje ekranowe kasuje wyłącznie zmiana ekranu, nie każdy krok', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);
  assert.equal(instance.screen, 'playing');

  // Bez zmiany ekranu kolejka ma przetrwać kolejne kroki do najbliższego odczytu.
  input.queue('up');
  advance(instance, input, 200);
  assert.equal(instance.screen, 'playing', 'żadnej zmiany ekranu w międzyczasie');
  assert.equal(input.consumeAction('up'), true, 'nikt nie kasuje akcji w środku ekranu');
});

test('pauza dopisuje dźwięk do istniejącej tablicy, a nie podmienia jej', () => {
  const instance = app();
  const input = fakeInput();
  input.queue('start');
  instance.step(16, input);
  advance(instance, input, CURTAIN_MS + 32);

  // Pętla główna i testy trzymają referencję do `state.sounds`; podmiana tablicy
  // zostawiłaby je z nieaktualną, na zawsze pustą listą.
  const held = instance.state.sounds;
  held.length = 0;
  input.queue('start');
  instance.step(16, input);

  assert.equal(instance.state.sounds, held, 'ta sama tablica, nie nowa');
  assert.deepEqual(held, ['pause']);
});

// --- rozdział ekranów w pętli rysowania -----------------------------------
// `main.js` nie da się zaimportować w Node (sięga do `document` przy wczytaniu),
// więc jego kontrakt wobec ekranów pinujemy na poziomie źródła — tym samym
// wzorcem, co osłonę audio w tests/audio.test.js. Bez tego skasowanie gałęzi
// `paused` gasi nakładkę PAUSE i nie rusza ani jednego testu.

// Zbiór ekranów, w które maszyna naprawdę wchodzi — nie lista przepisana ręcznie.
function screensVisitedInFullRun() {
  const instance = clearableApp();
  const input = fakeInput();
  const visited = new Set([instance.screen]);
  const frames = (count) => {
    for (let i = 0; i < count; i += 1) {
      instance.step(TICK_MS, input);
      visited.add(instance.screen);
    }
  };

  input.queue('start');
  frames(1);
  instance.state.controls.shoot = true;
  frames(Math.ceil(CURTAIN_MS / 16) + 3);
  input.queue('start');
  frames(4);
  input.queue('start');
  frames(4);
  for (let i = 0; instance.screen === 'playing' && i < 12_000; i += 1) {
    instance.state.controls.shoot = true;
    frames(1);
  }
  assert.equal(instance.screen, 'cleared');
  frames(Math.ceil((CLEARED_HOLD_MS + CURTAIN_MS) / 16) + 8);
  for (let i = 0; instance.screen === 'playing' && i < 12_000; i += 1) {
    instance.state.controls.shoot = true;
    frames(1);
  }
  assert.equal(instance.screen, 'gameover');
  frames(Math.ceil(GAMEOVER_MS / 16) + 8);
  return visited;
}

function mainDrawCallback() {
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const match = source.match(/\n {2}\(\) => \{\n([\s\S]*?)\n {2}\},\n\);/);
  assert.ok(match, 'nie znaleziono callbacku rysowania w main.js');
  return match[1];
}

test('przebieg gry odwiedza dokładnie sześć ekranów maszyny', () => {
  assert.deepEqual([...screensVisitedInFullRun()].sort(), [
    'cleared', 'curtain', 'gameover', 'paused', 'playing', 'title',
  ]);
});

test('pętla rysowania w main.js obsługuje każdy ekran, w który wchodzi maszyna', () => {
  const body = mainDrawCallback();
  // Ekran -> metoda renderera ekranów. `playing` nie ma własnej gałęzi: to
  // ścieżka domyślna, która rysuje samo pole gry.
  const OVERLAYS = {
    title: 'drawTitle',
    cleared: 'drawCleared',
    curtain: 'drawCurtain',
    paused: 'drawPause',
    gameover: 'drawGameOver',
  };

  for (const screen of screensVisitedInFullRun()) {
    if (screen === 'playing') {
      assert.ok(body.includes('renderer.drawTerrain('),
        'domyślna ścieżka musi rysować pole gry');
      assert.ok(body.includes('hud.draw('), 'domyślna ścieżka musi rysować panel');
      continue;
    }
    const method = OVERLAYS[screen];
    assert.ok(method, `ekran ${screen} nie ma przypisanej metody rysowania`);
    assert.ok(body.includes(`view.screen === '${screen}'`),
      `pętla rysowania nie rozpoznaje ekranu ${screen}`);
    assert.ok(body.includes(`screens.${method}(`),
      `pętla rysowania nie woła screens.${method} dla ekranu ${screen}`);
  }
});

test('pętla rysowania osłania się przed brakiem stanu gry', () => {
  const body = mainDrawCallback();
  assert.ok(/if \(!state\) return;/.test(body),
    'brak wyjścia z klatki, gdy nie ma stanu gry');
  const guard = body.indexOf('if (!state) return;');
  assert.ok(guard > body.indexOf('const state = coop ? multiplayer.view() : app.state;'),
    'osłona stoi zaraz za wyborem źródła widoku');
  assert.ok(guard < body.indexOf('renderer.drawTerrain('),
    'osłona musi stać przed rysowaniem pola gry');
  assert.ok(guard > body.indexOf("view.screen === 'cleared'"),
    'ekrany bez pola gry obsługujemy wcześniej, osłona jest siatką bezpieczeństwa');
});

// --- rekord widoczny w trakcie gry ----------------------------------------

test('podsumowanie planszy pokazuje rekord pobity w tej właśnie grze', () => {
  const storage = memoryStorage();
  storage.set(1000);
  const instance = clearableApp(storage);
  const input = fakeInput();
  startPlaying(instance, input);
  assert.equal(instance.view().hiScore, 1000, 'na starcie rekord z magazynu');

  driveUntilScreen(instance, input, 'cleared');
  const finalScore = instance.state.score;

  assert.equal(instance.screen, 'cleared');
  assert.ok(finalScore > 1000, 'deterministic clear must beat the stored record');
  assert.equal(instance.view().hiScore, finalScore,
    'rekord na podsumowaniu nie może być niższy od wyniku, który gracz właśnie ma');

  const { sheet, screens } = recorder();
  screens.drawCleared(instance.view());
  assert.deepEqual(
    sheet.textCalls.slice(0, 2).map((c) => c.string),
    ['HI-SCORE', String(finalScore)],
  );
});

test('rekord rośnie w trakcie planszy, nie dopiero po jej zaliczeniu', () => {
  const storage = memoryStorage();
  storage.set(300);
  const instance = clearableApp(storage);
  const input = fakeInput();
  startPlaying(instance, input);

  for (let i = 0; instance.screen === 'playing' && instance.state.score <= 300 && i < 12_000; i += 1) {
    instance.state.controls.shoot = true;
    instance.step(TICK_MS, input);
  }
  assert.ok(instance.state.score > 300, 'deterministic run must score during play');
  assert.equal(instance.view().hiScore, instance.state.score);
  assert.equal(instance.screen, 'playing', 'bez zmiany ekranu');
});

test('wynik niższy od rekordu nie obniża pokazywanego rekordu', () => {
  const storage = memoryStorage();
  storage.set(9000);
  const instance = createApp({ storage, rng: () => 0.5 });
  const input = fakeInput();
  startPlaying(instance, input);
  driveUntilScreen(instance, input, 'gameover');
  assert.ok(instance.state.score < 9000, 'test setup: finished score stays below the record');
  assert.equal(instance.view().hiScore, 9000);

  advance(instance, input, GAMEOVER_MS + 64);
  assert.equal(instance.view().hiScore, 9000);
  assert.equal(storage.get(), 9000, 'magazyn nietknięty');
});

// --- multiplayer: nawigacja, pokój i mapowanie statusów --------------------
// Maszyna ekranów rozmawia wyłącznie z wstrzykniętą fasadą sesji. Atrapa niżej
// nagrywa wywołania i pozwala opublikować dowolny status, dokładnie tak jak
// robi to `js/net/session.js` — kompozycja transportu należy do main.js.

function fakeMultiplayer({ available = true, connect } = {}) {
  const calls = [];
  const listeners = new Set();
  let status = { kind: 'idle' };
  const record = (name) => (...args) => {
    calls.push([name, ...args]);
    return Promise.resolve();
  };
  const net = {
    available,
    calls,
    names: () => calls.map(([name]) => name),
    createRoom: record('createRoom'),
    joinRoom: record('joinRoom'),
    setStage: record('setStage'),
    start: record('start'),
    togglePause: record('togglePause'),
    continueSolo: record('continueSolo'),
    view: () => null,
    status: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // Publikacja z zewnątrz: symuluje wiadomość serwera przyjętą przez fasadę.
    publish(next) {
      status = next;
      for (const listener of [...listeners]) listener(next);
    },
    leave() {
      calls.push(['leave']);
      net.publish({ kind: 'idle' });
    },
  };
  // Własne `connect` z testu i tak przechodzi przez licznik wywołań.
  net.connect = () => {
    calls.push(['connect']);
    return connect ? connect() : Promise.resolve();
  };
  return net;
}

const coopApp = (net) => createApp({ storage: memoryStorage(), rng: () => 0.5, multiplayer: net });

// `connect()` jest asynchroniczne — mikrozadania muszą się domknąć, zanim
// sprawdzimy, że poszła komenda pokoju.
const flush = () => new Promise((resolve) => { setImmediate(resolve); });

// Ekran zmieniony statusem serwera trafia do maszyny między krokami, więc
// pierwszy krok po zmianie kasuje akcje wciśnięte jeszcze przy poprzednim
// ekranie. Oddajemy go maszynie pusty, zanim zaczniemy wciskać cokolwiek.
function settle(instance, input) {
  instance.step(16, input);
}

// Z ekranu tytułowego na listę pozycji multiplayera: kursor w prawo, Enter.
function openMultiplayerMenu(instance, input) {
  input.queue('right');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  return instance;
}

// Doprowadza aplikację do gry online z opublikowanym statusem `playing`.
async function coopPlaying(net, input) {
  const instance = coopApp(net);
  openMultiplayerMenu(instance, input);
  input.queue('start');
  instance.step(16, input);
  await flush();
  net.publish({ kind: 'lobby', code: 'K7XM', stageIndex: 0, slot: 0, peers: 2 });
  net.publish({ kind: 'playing' });
  assert.equal(instance.screen, 'coop-playing');
  settle(instance, input);
  return instance;
}

test('bez wstrzykniętej fasady ekran tytułowy nie zna multiplayera', () => {
  const instance = app();
  const input = fakeInput();
  assert.equal(instance.view().hasMultiplayer, false);
  input.queue('right');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'curtain', 'Enter nadal startuje grę solo');
});

test('kursor tytułu chodzi w bok, a wybór planszy zostaje na strzałkach', () => {
  const instance = coopApp(fakeMultiplayer());
  const input = fakeInput();
  input.queue('down');
  instance.step(16, input);
  assert.equal(instance.startStageIndex, 1);
  assert.equal(instance.view().menuIndex, 0, 'SOLO jest pierwszą pozycją');

  input.queue('right');
  instance.step(16, input);
  assert.equal(instance.view().menuIndex, 1);
  input.queue('down');
  instance.step(16, input);
  assert.equal(instance.startStageIndex, 2, 'strzałki nadal wybierają planszę');
  input.queue('right');
  instance.step(16, input);
  assert.equal(instance.view().menuIndex, 1, 'kursor nie wychodzi poza ostatnią pozycję');

  input.queue('left');
  instance.step(16, input);
  assert.equal(instance.view().menuIndex, 0);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'curtain', 'SOLO startuje grę jak dotąd');
});

test('Enter na pozycji MULTIPLAYER otwiera listę pokoju', () => {
  const instance = coopApp(fakeMultiplayer());
  const input = fakeInput();
  openMultiplayerMenu(instance, input);
  assert.equal(instance.screen, 'multiplayer');
  assert.equal(instance.view().menuIndex, 0, 'lista zaczyna od pierwszej pozycji');

  input.queue('back');
  instance.step(16, input);
  assert.equal(instance.screen, 'title');
  assert.equal(instance.view().menuIndex, 1,
    'kursor zostaje tam, skąd gracz wrócił — na pozycji MULTIPLAYER');
});

test('WSTECZ na liście multiplayera wraca na tytuł', () => {
  const instance = coopApp(fakeMultiplayer());
  const input = fakeInput();
  openMultiplayerMenu(instance, input);
  for (let i = 0; i < 5; i += 1) { input.queue('down'); instance.step(16, input); }
  assert.equal(instance.view().menuIndex, 2, 'kursor stoi na ostatniej pozycji');
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'title');
  assert.equal(instance.view().menuIndex, 1, 'tytuł ma tylko dwie pozycje');
});

// `menuIndex` jest wspólny dla obu menu, więc powrót z trzypozycyjnej listy
// musi go znormalizować. Inaczej tytuł stoi z indeksem 2: kursor rysuje się
// przy SOLO, ale `left` przesuwa go na MULTIPLAYER — lewo działa jak prawo.
test('powrót z listy multiplayera nie zostawia indeksu spoza tytułu', () => {
  for (const exit of ['start', 'back']) {
    const instance = coopApp(fakeMultiplayer());
    const input = fakeInput();
    openMultiplayerMenu(instance, input);
    for (let i = 0; i < 5; i += 1) { input.queue('down'); instance.step(16, input); }
    input.queue(exit);
    instance.step(16, input);
    assert.equal(instance.screen, 'title', `wyjście przez ${exit}`);
    assert.ok(instance.view().menuIndex <= 1, `indeks poza zakresem tytułu po ${exit}`);

    // Sterowanie musi zgadzać się z kursorem: lewo idzie na SOLO i startuje grę.
    input.queue('left');
    instance.step(16, input);
    assert.equal(instance.view().menuIndex, 0);
    input.queue('start');
    instance.step(16, input);
    assert.equal(instance.screen, 'curtain', `lewo musi wracać na SOLO po ${exit}`);
  }
});

test('ZALOZ POKOJ łączy sesję i zakłada pokój z wybraną planszą', async () => {
  const net = fakeMultiplayer();
  const instance = coopApp(net);
  const input = fakeInput();
  input.queue('down');
  instance.step(16, input);
  input.queue('down');
  instance.step(16, input);
  openMultiplayerMenu(instance, input);

  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'connecting', 'łączenie nie blokuje pętli');
  await flush();
  assert.deepEqual(net.calls, [['connect'], ['createRoom', 2]]);
});

test('DOLACZ zbiera cztery znaki kodu i dopiero wtedy łączy', async () => {
  const net = fakeMultiplayer();
  const instance = coopApp(net);
  const input = fakeInput();
  openMultiplayerMenu(instance, input);
  input.queue('down');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'room-code');
  assert.equal(instance.view().roomInput, '');

  input.type('AB');
  instance.step(16, input);
  assert.equal(instance.view().roomInput, 'AB');
  input.type('2XQ');
  instance.step(16, input);
  assert.equal(instance.view().roomInput, 'AB2X', 'kod ma najwyżej cztery znaki');

  input.queue('erase');
  instance.step(16, input);
  assert.equal(instance.view().roomInput, 'AB2');
  input.queue('start');
  instance.step(16, input);
  await flush();
  assert.equal(instance.screen, 'room-code', 'krótszy kod nie startuje łączenia');
  assert.deepEqual(net.calls, []);

  input.type('X');
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'connecting');
  await flush();
  assert.deepEqual(net.calls, [['connect'], ['joinRoom', 'AB2X']]);
});

test('Escape na ekranie kodu wraca do listy multiplayera', () => {
  const instance = coopApp(fakeMultiplayer());
  const input = fakeInput();
  openMultiplayerMenu(instance, input);
  input.queue('down');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  input.type('AB');
  input.queue('back');
  instance.step(16, input);
  assert.equal(instance.screen, 'multiplayer');
});

test('litery wciśnięte poza ekranem kodu nie zalegają do następnego wejścia', () => {
  const instance = coopApp(fakeMultiplayer());
  const input = fakeInput();
  input.type('ZZZZ');
  instance.step(16, input);
  openMultiplayerMenu(instance, input);
  input.type('QQ');
  instance.step(16, input);
  input.queue('down');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'room-code');
  assert.equal(instance.view().roomInput, '', 'ekran kodu zaczyna od pustego pola');
});

test('brak wsparcia przeglądarki kończy się komunikatem zamiast łączeniem', () => {
  const net = fakeMultiplayer({ available: false });
  const instance = coopApp(net);
  const input = fakeInput();
  openMultiplayerMenu(instance, input);
  assert.equal(instance.screen, 'multiplayer-error');
  assert.equal(instance.view().errorMessage, 'MULTIPLAYER WYMAGA NOWSZEJ PRZEGLADARKI');
  assert.deepEqual(net.names(), [], 'nie ma czego łączyć');
});

test('nieudane połączenie ląduje na ekranie błędu', async () => {
  const net = fakeMultiplayer({ connect: () => Promise.reject(new Error('brak serwera')) });
  const instance = coopApp(net);
  const input = fakeInput();
  openMultiplayerMenu(instance, input);
  input.queue('start');
  instance.step(16, input);
  await flush();
  assert.equal(instance.screen, 'multiplayer-error');
  assert.ok(instance.view().errorMessage.length > 0, 'gracz musi wiedzieć, co się stało');

  settle(instance, input);
  input.queue('back');
  instance.step(16, input);
  assert.equal(instance.screen, 'title');
  assert.deepEqual(net.names(), ['connect', 'leave'], 'wyjście z błędu zwalnia sesję');
});

test('Escape w trakcie łączenia porzuca sesję i nie wywołuje ekranu błędu', async () => {
  let reject;
  const net = fakeMultiplayer({ connect: () => new Promise((_, no) => { reject = no; }) });
  const instance = coopApp(net);
  const input = fakeInput();
  openMultiplayerMenu(instance, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'connecting');

  input.queue('back');
  instance.step(16, input);
  assert.equal(instance.screen, 'title');
  reject(new Error('transport zamknięty w trakcie łączenia'));
  await flush();
  assert.equal(instance.screen, 'title', 'porzucone łączenie nie wypycha na ekran błędu');
  assert.deepEqual(net.names(), ['connect', 'leave']);
});

test('statusy sesji mapują się na ekrany maszyny', async () => {
  for (const [status, screen] of [
    [{ kind: 'lobby', code: 'K7XM', stageIndex: 0, slot: 0, peers: 1 }, 'lobby'],
    [{ kind: 'playing' }, 'coop-playing'],
    [{ kind: 'paused', bySlot: 1 }, 'coop-paused'],
    [{ kind: 'reconnecting' }, 'reconnecting'],
    [{ kind: 'peer-gone', slot: 1 }, 'peer-gone'],
    [{ kind: 'cleared', rows: [] }, 'coop-cleared'],
    [{ kind: 'gameover' }, 'coop-gameover'],
    [{ kind: 'error', message: 'POKOJ JEST PELNY' }, 'multiplayer-error'],
  ]) {
    const net = fakeMultiplayer();
    const instance = coopApp(net);
    const input = fakeInput();
    openMultiplayerMenu(instance, input);
    input.queue('start');
    instance.step(16, input);
    await flush();
    net.publish(status);
    assert.equal(instance.screen, screen, `status ${status.kind}`);
  }
});

test('status idle nie wypycha gracza z ekranu, na którym stoi', () => {
  const net = fakeMultiplayer();
  const instance = coopApp(net);
  const input = fakeInput();
  openMultiplayerMenu(instance, input);
  net.publish({ kind: 'idle' });
  assert.equal(instance.screen, 'multiplayer');
});

test('lobby pokazuje kod, obsadę i slot, a host startuje przy dwóch graczach', async () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = coopApp(net);
  openMultiplayerMenu(instance, input);
  input.queue('start');
  instance.step(16, input);
  await flush();
  net.calls.length = 0;

  net.publish({
    kind: 'lobby', code: 'K7XM', stageIndex: 0, slot: 0, peers: 1,
  });
  assert.equal(instance.screen, 'lobby');
  settle(instance, input);
  assert.deepEqual(
    { code: instance.view().roomCode, peers: instance.view().peers, slot: instance.view().localSlot },
    { code: 'K7XM', peers: 1, slot: 0 },
  );

  input.queue('start');
  instance.step(16, input);
  assert.deepEqual(net.names(), [], 'w pojedynkę nie ma czego startować');

  net.publish({
    kind: 'lobby', code: 'K7XM', stageIndex: 0, slot: 0, peers: 2,
  });
  input.queue('start');
  instance.step(16, input);
  assert.deepEqual(net.calls, [['start']]);
});

test('host zmienia planszę lobby przez setStage, w granicach 1-35', () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = coopApp(net);
  openMultiplayerMenu(instance, input);
  input.queue('start');
  instance.step(16, input);
  const lobby = (stageIndex) => net.publish({
    kind: 'lobby', code: 'K7XM', stageIndex, slot: 0, peers: 2,
  });

  lobby(0);
  settle(instance, input);
  net.calls.length = 0;
  input.queue('up');
  instance.step(16, input);
  assert.deepEqual(net.calls, [], 'plansza 1 jest dolną granicą');

  input.queue('down');
  instance.step(16, input);
  assert.deepEqual(net.calls, [['setStage', 1]]);
  // Serwer potwierdza zmianę własnym Room — widok idzie za autorytetem.
  lobby(1);
  assert.equal(instance.view().startStageNumber, 2);

  lobby(STAGE_COUNT - 1);
  net.calls.length = 0;
  input.queue('down');
  instance.step(16, input);
  assert.deepEqual(net.calls, [], 'plansza 35 jest górną granicą');
});

test('gość w lobby nie ustawia planszy ani nie startuje gry', () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = coopApp(net);
  openMultiplayerMenu(instance, input);
  input.queue('start');
  instance.step(16, input);
  net.publish({
    kind: 'lobby', code: 'K7XM', stageIndex: 3, slot: 1, peers: 2,
  });
  settle(instance, input);
  net.calls.length = 0;

  input.queue('down');
  instance.step(16, input);
  input.queue('up');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  assert.deepEqual(net.names(), [], 'gość tylko czeka');
});

test('Escape w lobby zwalnia sesję i wraca na tytuł', () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = coopApp(net);
  openMultiplayerMenu(instance, input);
  input.queue('start');
  instance.step(16, input);
  net.publish({
    kind: 'lobby', code: 'K7XM', stageIndex: 0, slot: 0, peers: 2,
  });
  settle(instance, input);
  net.calls.length = 0;

  input.queue('back');
  instance.step(16, input);
  assert.deepEqual(net.names(), ['leave']);
  assert.equal(instance.screen, 'title');
});

test('Enter w grze online prosi serwer o pauzę, Escape nie porzuca gry', async () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = await coopPlaying(net, input);
  net.calls.length = 0;

  input.queue('start');
  instance.step(16, input);
  assert.deepEqual(net.calls, [['togglePause']]);
  assert.equal(instance.screen, 'coop-playing', 'ekran zmienia dopiero status serwera');

  input.queue('back');
  instance.step(16, input);
  assert.deepEqual(net.names(), ['togglePause'], 'Escape w ogniu walki niczego nie porzuca');

  net.publish({ kind: 'paused', bySlot: 0 });
  assert.equal(instance.screen, 'coop-paused');
  assert.equal(instance.view().pausedBySlot, 0);
});

// Kontrakt: wznowienie musi działać także wtedy, gdy drugi gracz odszedł na
// stałe — serwer dopuszcza wtedy TogglePause, a ContinueSolo już nie.
test('pauza wznawia się przez togglePause także po odejściu drugiego gracza', async () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = await coopPlaying(net, input);
  net.publish({ kind: 'peer-gone', slot: 1 });
  net.publish({ kind: 'paused', bySlot: 0 });
  assert.equal(instance.screen, 'coop-paused');
  settle(instance, input);
  net.calls.length = 0;

  input.queue('start');
  instance.step(16, input);
  assert.deepEqual(net.calls, [['togglePause']]);
  assert.ok(!net.names().includes('continueSolo'), 'wznowienie nie idzie przez ContinueSolo');

  net.publish({ kind: 'playing' });
  assert.equal(instance.screen, 'coop-playing');
});

test('Escape na pauzie online porzuca grę i wraca na tytuł', async () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = await coopPlaying(net, input);
  net.publish({ kind: 'paused', bySlot: 1 });
  settle(instance, input);
  net.calls.length = 0;

  input.queue('back');
  instance.step(16, input);
  assert.deepEqual(net.names(), ['leave']);
  assert.equal(instance.screen, 'title');
});

// Kontrakt: `connect()` w trakcie backoffu porzuca grę bezpowrotnie, więc ekran
// reconnectingu nie ma prawa oferować żadnego „połącz ponownie".
test('ekran reconnectingu nie oferuje ponownego łączenia', async () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = await coopPlaying(net, input);
  net.publish({ kind: 'reconnecting' });
  assert.equal(instance.screen, 'reconnecting');
  settle(instance, input);
  net.calls.length = 0;

  for (const action of ['start', 'up', 'down', 'erase']) {
    input.queue(action);
    instance.step(16, input);
  }
  assert.deepEqual(net.names(), [], 'żadna akcja nie rusza sesji w trakcie backoffu');
  assert.equal(instance.screen, 'reconnecting');

  input.queue('back');
  instance.step(16, input);
  assert.deepEqual(net.names(), ['leave'], 'jawna rezygnacja to jedyne wyjście');
  assert.equal(instance.screen, 'title');
});

test('po odejściu gracza Enter gra dalej solo, Escape wraca na tytuł', async () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = await coopPlaying(net, input);
  net.publish({ kind: 'peer-gone', slot: 1 });
  assert.equal(instance.screen, 'peer-gone');
  settle(instance, input);
  net.calls.length = 0;

  input.queue('start');
  instance.step(16, input);
  assert.deepEqual(net.calls, [['continueSolo']]);
  assert.equal(instance.screen, 'peer-gone', 'ekran zmienia dopiero status serwera');
  net.publish({ kind: 'playing' });
  assert.equal(instance.screen, 'coop-playing');

  net.publish({ kind: 'peer-gone', slot: 1 });
  settle(instance, input);
  input.queue('back');
  instance.step(16, input);
  assert.deepEqual(net.names(), ['continueSolo', 'leave']);
  assert.equal(instance.screen, 'title');
});

// Fasada nie publikuje peer-gone po końcu gry; maszyna ekranów mapuje statusy
// wiernie i nie ma własnej ścieżki, która mogłaby ten porządek odwrócić.
test('koniec gry wygrywa z wcześniejszym odejściem gracza', async () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = await coopPlaying(net, input);
  net.publish({ kind: 'peer-gone', slot: 1 });
  net.publish({ kind: 'gameover' });
  assert.equal(instance.screen, 'coop-gameover');
  settle(instance, input);
  net.calls.length = 0;

  input.queue('start');
  instance.step(16, input);
  assert.deepEqual(net.names(), ['leave']);
  assert.equal(instance.screen, 'title');
});

test('zaliczona plansza online pokazuje podsumowanie i wraca do gry', async () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = await coopPlaying(net, input);
  const rows = [{ slot: 0, tally: [{ kind: 1, count: 7, points: 700 }], total: 700 }];
  net.publish({ kind: 'cleared', rows });
  assert.equal(instance.screen, 'coop-cleared');
  net.publish({ kind: 'playing' });
  assert.equal(instance.screen, 'coop-playing');
});

test('zmiana ekranu przez status serwera też kasuje zaległe akcje', async () => {
  const net = fakeMultiplayer();
  const input = fakeInput();
  const instance = await coopPlaying(net, input);
  net.calls.length = 0;

  // Gracz dobija Enter w chwili, gdy serwer właśnie wrzuca lobby na pauzę.
  input.queue('start');
  net.publish({ kind: 'paused', bySlot: 1 });
  instance.step(16, input);
  assert.deepEqual(net.names(), [], 'Enter sprzed zmiany ekranu nie zdejmuje pauzy');
});

test('maszyna ekranów nie woła fasady, gdy jej nie wstrzyknięto', () => {
  const instance = app();
  const input = fakeInput();
  for (const action of ['start', 'back', 'erase', 'left', 'right', 'up', 'down']) {
    input.queue(action);
    instance.step(16, input);
  }
  assert.ok(['title', 'curtain'].includes(instance.screen));
});

// --- rysowanie ekranów multiplayera ---------------------------------------

const COOP_VIEW = {
  screen: 'lobby',
  menuIndex: 1,
  roomCode: 'K7XM',
  roomInput: 'AB',
  peers: 2,
  localSlot: 0,
  startStageNumber: 12,
  errorMessage: 'POKOJ JEST PELNY',
  hiScore: 20000,
};

const COOP_CLEARED_VIEW = {
  stageNumber: 3,
  tally: [
    { slot: 0, tally: [{ kind: 1, count: 7, points: 700 }, { kind: 4, count: 1, points: 400 }], total: 1100 },
    { slot: 1, tally: [{ kind: 2, count: 3, points: 600 }], total: 600 },
  ],
};

const COOP_DRAWS = [
  ['drawMultiplayer', [COOP_VIEW]],
  ['drawRoomCode', [{ ...COOP_VIEW, roomInput: '' }]],
  ['drawRoomCode', [COOP_VIEW]],
  ['drawConnecting', [COOP_VIEW]],
  ['drawLobby', [COOP_VIEW]],
  ['drawLobby', [{ ...COOP_VIEW, localSlot: 1, peers: 1 }]],
  ['drawReconnecting', [COOP_VIEW]],
  ['drawPeerGone', [COOP_VIEW]],
  ['drawMultiplayerError', [COOP_VIEW]],
  ['drawCoopCleared', [COOP_CLEARED_VIEW]],
];

test('ekrany multiplayera rysują tylko znane znaki i mieszczą się w kadrze', () => {
  for (const [method, args] of COOP_DRAWS) {
    const { ctx, sheet, screens } = recorder();
    assert.equal(typeof screens[method], 'function', `brak metody ${method}`);
    screens[method](...args);
    assert.ok(sheet.textCalls.length > 0, `${method} nic nie napisał`);
    assert.deepEqual(ctx.fillRectCalls.map((c) => [c.x, c.y, c.w, c.h, c.fillStyle]).slice(0, 1),
      [[0, 0, CANVAS_W, CANVAS_H, '#000']], `${method} musi zakryć poprzedni ekran`);
    for (const call of sheet.textCalls) {
      assert.deepEqual(unknownChars(call.string), [], `nieznany znak w "${call.string}"`);
      assert.equal(call.string, call.string.toUpperCase(), `napis nie jest wersalikami: "${call.string}"`);
      assert.ok(call.dx >= 0 && call.dx + textWidth(call.string) <= CANVAS_W,
        `${method}: napis "${call.string}" wychodzi poza kadr`);
      assert.ok(call.dy >= 0 && call.dy + GLYPH_PX <= CANVAS_H, `${method}: napis poza kadrem w pionie`);
    }
  }
});

test('lista multiplayera pokazuje trzy pozycje i kursor przy wybranej', () => {
  const { sheet, screens } = recorder();
  screens.drawMultiplayer(COOP_VIEW);
  assert.deepEqual(sheet.textCalls.map((c) => c.string).slice(-3),
    ['ZALOZ POKOJ', 'DOLACZ', 'WSTECZ']);
  assert.equal(sheet.drawCalls.length, 1, 'jeden kursor, przy wybranej pozycji');
  const selected = sheet.textCalls.at(-2);
  assert.equal(sheet.drawCalls[0].dy, selected.dy - 4, 'kursor stoi w wierszu pozycji nr 1');
});

test('ekran kodu pokazuje cztery pola, także dla pustego kodu', () => {
  const empty = recorder();
  empty.screens.drawRoomCode({ ...COOP_VIEW, roomInput: '' });
  assert.ok(empty.sheet.textCalls.some((c) => c.string === '----'));
  const partial = recorder();
  partial.screens.drawRoomCode(COOP_VIEW);
  assert.ok(partial.sheet.textCalls.some((c) => c.string === 'AB--'));
});

test('lobby pokazuje kod, obsadę i planszę, a start tylko hostowi w komplecie', () => {
  const host = recorder();
  host.screens.drawLobby(COOP_VIEW);
  const hostStrings = host.sheet.textCalls.map((c) => c.string);
  assert.ok(hostStrings.includes('POKOJ K7XM'), hostStrings.join('|'));
  assert.ok(hostStrings.includes('GRACZE 2 Z 2'));
  assert.ok(hostStrings.includes('STAGE 12'));
  assert.ok(hostStrings.includes('ENTER START'));

  const guest = recorder();
  guest.screens.drawLobby({ ...COOP_VIEW, localSlot: 1 });
  assert.ok(!guest.sheet.textCalls.map((c) => c.string).includes('ENTER START'),
    'gość nie startuje gry');

  const alone = recorder();
  alone.screens.drawLobby({ ...COOP_VIEW, peers: 1 });
  assert.ok(!alone.sheet.textCalls.map((c) => c.string).includes('ENTER START'),
    'host w pojedynkę nie startuje gry');
});

test('ekran reconnectingu nie obiecuje ponownego łączenia', () => {
  const { sheet, screens } = recorder();
  screens.drawReconnecting(COOP_VIEW);
  const strings = sheet.textCalls.map((c) => c.string);
  assert.deepEqual(strings, ['UTRACONO POLACZENIE', 'PROBA POWROTU']);
  for (const string of strings) {
    assert.ok(!string.includes('ENTER'), `ekran reconnectingu nie ma akcji: "${string}"`);
  }
});

test('ekran odejścia gracza proponuje grę solo i powrót do menu', () => {
  const { sheet, screens } = recorder();
  screens.drawPeerGone(COOP_VIEW);
  const strings = sheet.textCalls.map((c) => c.string);
  assert.ok(strings.some((s) => s.includes('ENTER')));
  assert.ok(strings.some((s) => s.includes('ESC')));
});

test('ekran błędu wypisuje komunikat fasady', () => {
  const { sheet, screens } = recorder();
  screens.drawMultiplayerError(COOP_VIEW);
  assert.ok(sheet.textCalls.some((c) => c.string === 'POKOJ JEST PELNY'));
});

test('komunikaty błędów fasady mieszczą się w kadrze', () => {
  for (const message of [...Object.values(ERROR_TEXT),
    'UTRACONO POLACZENIE Z SERWEREM',
    'NIE UDALO SIE POLACZYC Z SERWEREM',
    'MULTIPLAYER WYMAGA NOWSZEJ PRZEGLADARKI']) {
    const { sheet, screens } = recorder();
    screens.drawMultiplayerError({ ...COOP_VIEW, errorMessage: message });
    const strings = sheet.textCalls.map((c) => c.string);
    // Dłuższy komunikat wolno złamać na słowach, ale nie wolno go zgubić.
    assert.ok(strings.join(' ').includes(message), `ekran błędu gubi komunikat "${message}"`);
    assert.deepEqual(unknownChars(message), []);
    for (const call of sheet.textCalls) {
      assert.ok(call.dx >= 0 && call.dx + textWidth(call.string) <= CANVAS_W,
        `komunikat "${message}" nie mieści się w kadrze`);
      assert.ok(call.dy + GLYPH_PX <= CANVAS_H, `komunikat "${message}" wychodzi pod kadr`);
    }
  }
});

test('podsumowanie planszy online pokazuje obie kolumny graczy', () => {
  const { sheet, screens } = recorder();
  screens.drawCoopCleared(COOP_CLEARED_VIEW);
  const strings = sheet.textCalls.map((c) => c.string);
  assert.ok(strings.includes('STAGE 3'));
  assert.ok(strings.includes('1P'));
  assert.ok(strings.includes('2P'));
  assert.ok(strings.includes('1100'));
  assert.ok(strings.includes('600'));
  assert.ok(strings.some((s) => s === '7 BASIC'), strings.join('|'));
  assert.ok(strings.some((s) => s === '1 ARMOR'));
  assert.ok(strings.some((s) => s === '3 FAST'));
  // Kolumny stoją obok siebie, każda po swojej stronie kadru.
  const first = sheet.textCalls.find((c) => c.string === '1P');
  const second = sheet.textCalls.find((c) => c.string === '2P');
  assert.ok(first.dx < second.dx, 'slot 0 po lewej, slot 1 po prawej');
});

test('ekran tytułowy dokłada pozycję multiplayera dopiero z fasadą', () => {
  const solo = recorder();
  solo.screens.drawTitle({ screen: 'title', hiScore: 0, startStageNumber: 1 });
  assert.ok(!solo.sheet.textCalls.map((c) => c.string).includes('MULTIPLAYER'));

  const online = recorder();
  online.screens.drawTitle({
    screen: 'title', hiScore: 0, startStageNumber: 1, hasMultiplayer: true, menuIndex: 0,
  });
  const strings = online.sheet.textCalls.map((c) => c.string);
  assert.ok(strings.includes('MULTIPLAYER'), strings.join('|'));
  const cursorSolo = online.sheet.drawCalls.at(-1);
  const soloLine = online.sheet.textCalls.find((c) => c.string === 'START');
  const multiplayerLine = online.sheet.textCalls.find((c) => c.string === 'MULTIPLAYER');
  // Wybór jest poziomy, więc obie pozycje stoją w jednym wierszu — inaczej
  // kursor skakałby o trzy wiersze w dół po strzałce w bok, bez zapowiedzi.
  assert.equal(multiplayerLine.dy, soloLine.dy, 'obie pozycje w wierszu SOLO');
  assert.ok(multiplayerLine.dx > soloLine.dx + textWidth('START'), 'napisy się nie nachodzą');

  const selected = recorder();
  selected.screens.drawTitle({
    screen: 'title', hiScore: 0, startStageNumber: 1, hasMultiplayer: true, menuIndex: 1,
  });
  const cursorOnline = selected.sheet.drawCalls.at(-1);
  assert.equal(cursorSolo.name, cursorOnline.name, 'ten sam kursor, inna kolumna');
  assert.equal(cursorOnline.dy, cursorSolo.dy, 'kursor chodzi w bok, nie w pionie');
  assert.ok(cursorOnline.dx > cursorSolo.dx, 'kursor przesuwa się do pozycji multiplayera');
  assert.equal(cursorOnline.dx, multiplayerLine.dx - (soloLine.dx - cursorSolo.dx),
    'ten sam odstęp kursora od napisu, co przy SOLO');
  assert.ok(cursorOnline.dx >= soloLine.dx + textWidth('START'), 'kursor nie zachodzi na SOLO');
});

test('nakładka pauzy online dopisuje slot, który wstrzymał grę', () => {
  const { sheet, screens } = recorder();
  screens.drawPause({ screen: 'coop-paused', screenMs: PAUSE_BLINK_MS, pausedBySlot: 1 });
  const strings = sheet.textCalls.map((c) => c.string);
  assert.deepEqual(strings, ['PAUSE', '2P']);
  for (const call of sheet.textCalls) assert.ok(isCenteredInField(call));
});

// --- rozdział ekranów trybu sieciowego w pętli rysowania -------------------
// Ten sam wzorzec pinowania źródła, co dla ekranów solo wyżej: main.js nie da
// się zaimportować w Node, a skasowanie gałęzi coop-* nie ruszyłoby żadnego
// testu. Zbiór ekranów bierzemy z realnych przejść maszyny, nie z ręcznej listy.

async function onlineScreensVisited() {
  const net = fakeMultiplayer();
  const instance = coopApp(net);
  const input = fakeInput();
  const visited = new Set();
  const look = () => visited.add(instance.screen);

  openMultiplayerMenu(instance, input);
  look();
  input.queue('down');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  look();
  input.type('AB2X');
  input.queue('start');
  instance.step(16, input);
  look();
  await flush();
  for (const status of [
    { kind: 'lobby', code: 'K7XM', stageIndex: 0, slot: 0, peers: 2 },
    { kind: 'playing' },
    { kind: 'paused', bySlot: 0 },
    { kind: 'reconnecting' },
    { kind: 'peer-gone', slot: 1 },
    { kind: 'cleared', rows: [] },
    { kind: 'gameover' },
    { kind: 'error', message: 'POKOJ JEST PELNY' },
  ]) {
    net.publish(status);
    look();
  }
  return visited;
}

test('pętla rysowania obsługuje każdy ekran sieciowy z właściwym źródłem widoku', async () => {
  const body = mainDrawCallback();
  // Ekran -> metoda renderera ekranów. `coop-playing` nie ma własnej gałęzi:
  // to ścieżka domyślna pola gry, tyle że ze stanem z fasady sesji.
  const ONLINE_OVERLAYS = {
    multiplayer: 'drawMultiplayer',
    'room-code': 'drawRoomCode',
    connecting: 'drawConnecting',
    lobby: 'drawLobby',
    reconnecting: 'drawReconnecting',
    'peer-gone': 'drawPeerGone',
    'multiplayer-error': 'drawMultiplayerError',
    'coop-paused': 'drawPause',
    'coop-gameover': 'drawGameOver',
    'coop-cleared': 'drawCoopCleared',
  };

  const visited = await onlineScreensVisited();
  assert.ok(visited.size >= 11, `maszyna odwiedziła tylko: ${[...visited].join(', ')}`);
  for (const screen of visited) {
    if (screen === 'coop-playing') {
      assert.ok(body.includes('renderer.drawTerrain('), 'gra online rysuje pole jak solo');
      continue;
    }
    const method = ONLINE_OVERLAYS[screen];
    assert.ok(method, `ekran ${screen} nie ma przypisanej metody rysowania`);
    assert.ok(body.includes(`view.screen === '${screen}'`),
      `pętla rysowania nie rozpoznaje ekranu ${screen}`);
    assert.ok(body.includes(`screens.${method}(`),
      `pętla rysowania nie woła screens.${method} dla ekranu ${screen}`);
  }
});

test('ekrany coop-* biorą stan z fasady sesji, jednym wywołaniem view() na klatkę', () => {
  const body = mainDrawCallback();
  assert.ok(body.includes("const coop = view.screen.startsWith('coop-');"),
    'pętla rysowania musi odróżniać ekrany coop-* od solo');
  assert.ok(body.includes('const state = coop ? multiplayer.view() : app.state;'),
    'ekrany coop-* muszą brać stan z multiplayer.view(), reszta z app.state');
  // Widok fasady zużywa dźwięki i krok wygładzania korekty, więc drugi odczyt
  // w tej samej klatce gubiłby jedno i drugie.
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.equal([...source.matchAll(/multiplayer\.view\(/g)].length, 1,
    'multiplayer.view() wolno zawołać dokładnie raz na klatkę renderu');
  // Pomyłka źródła dla podsumowania planszy przechodzi cicho: app.view() ma
  // puste tally, więc ekran po prostu nic by nie pokazał.
  assert.ok(body.includes('screens.drawCoopCleared(state)'),
    'drawCoopCleared musi dostać widok fasady, nie widok maszyny ekranów');
});
