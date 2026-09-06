import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STAGE_COUNT, CURTAIN_MS, CLEARED_HOLD_MS, GAMEOVER_MS, PLAYER_LIVES,
  PAUSE_BLINK_MS, FIELD_PX, CANVAS_W, CANVAS_H, GLYPH_PX, DIR, TICK_MS,
} from '../js/constants.js';
import { createApp, createScreenRenderer } from '../js/screens.js';
import { createCodec } from '../js/net/codec.js';
import { BITMAPS, DIRECTIONAL, bitmapSize } from '../js/sprites.js';
import { ink } from '../js/sprites/palette.js';
import { loadCore } from './helpers/wasm.mjs';

before(async () => {
  await loadCore();
});

// Atrapa wejścia: kolejkuje akcje do skonsumowania w kolejnym kroku.
function fakeInput() {
  const queued = new Set();
  let typed = [];
  return {
    queue(name) { queued.add(name); if (name === 'erase') typed.push('Backspace'); },
    queueText(value) { typed.push(...value); },
    consumeAction(name) {
      if (!queued.has(name)) return false;
      queued.delete(name);
      return true;
    },
    consumeTextEdits() {
      const value = typed;
      typed = [];
      return value;
    },
    direction() { return null; },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fakeMultiplayer({ available = true, connectResult = { restored: false }, coop = null } = {}) {
  const listeners = new Set();
  const calls = {
    connect: 0, createRoom: [], joinRoom: [], setStage: [], start: 0,
    togglePause: 0, continueSolo: 0, leave: 0,
  };
  const results = new Map();
  let currentStatus = { kind: 'idle' };
  return {
    available,
    calls,
    setResult(name, value) { results.set(name, value); },
    emit(value) {
      currentStatus = value;
      for (const listener of listeners) listener({ ...value });
    },
    connect() { calls.connect += 1; return connectResult?.promise ?? Promise.resolve(connectResult); },
    createRoom(stage) { calls.createRoom.push(stage); return commandResult('createRoom'); },
    joinRoom(code) { calls.joinRoom.push(code); return commandResult('joinRoom'); },
    setStage(stage) { calls.setStage.push(stage); return commandResult('setStage'); },
    start() { calls.start += 1; return commandResult('start'); },
    togglePause() { calls.togglePause += 1; return commandResult('togglePause'); },
    continueSolo() { calls.continueSolo += 1; return commandResult('continueSolo'); },
    leave() { calls.leave += 1; return Promise.resolve(); },
    status() { return { ...currentStatus }; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    view() { return coop; },
  };

  function commandResult(name) {
    const value = results.has(name) ? results.get(name) : true;
    if (value instanceof Error) return Promise.reject(value);
    return Promise.resolve(value);
  }
}

function openMultiplayer(instance, input) {
  input.queue('right');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'multiplayer');
}

const settlePromises = () => new Promise(resolve => setImmediate(resolve));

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

test('lewo i prawo wybiera tryb na title, a domyślny Enter nadal uruchamia solo', () => {
  const multiplayer = fakeMultiplayer();
  const instance = createApp({ storage: memoryStorage(), rng: () => 0.5, multiplayer });
  const input = fakeInput();

  assert.equal(instance.menuIndex, 0);
  input.queue('right');
  instance.step(16, input);
  assert.equal(instance.menuIndex, 1);
  input.queue('left');
  instance.step(16, input);
  assert.equal(instance.menuIndex, 0);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'curtain');
  assert.equal(multiplayer.calls.connect, 0);
});

test('litery są opróżniane w każdym kroku i nie przeciekają do późniejszego kodu pokoju', () => {
  const multiplayer = fakeMultiplayer();
  const instance = createApp({ storage: memoryStorage(), multiplayer });
  const input = fakeInput();
  input.queueText('AB2X');
  instance.step(16, input);
  openMultiplayer(instance, input);
  input.queue('down');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'room-code');
  assert.equal(instance.view().roomInput, '');
});

test('W S i M wpisują kod bez nawigacji ani wyciszenia, a limit pozostaje równy cztery', async () => {
  const multiplayer = fakeMultiplayer();
  const instance = createApp({ storage: memoryStorage(), multiplayer });
  const input = fakeInput();
  openMultiplayer(instance, input);
  input.queue('down');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);

  input.queueText('WSM2X');
  for (const action of ['up', 'down', 'mute']) input.queue(action);
  instance.step(16, input);
  assert.equal(instance.view().roomInput, 'WSM2');
  assert.equal(instance.screen, 'room-code');
  assert.equal(input.consumeAction('mute'), false, 'M nie może przeciec do globalnego audio');

  input.queue('erase');
  instance.step(16, input);
  input.queueText('9');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  await settlePromises();
  assert.deepEqual(multiplayer.calls.joinRoom, ['WSM9']);
});

test('Escape anuluje oczekujące łączenie, a późny connect i status nie zmieniają title', async () => {
  const pending = deferred();
  const multiplayer = fakeMultiplayer({ connectResult: pending });
  const instance = createApp({ storage: memoryStorage(), multiplayer });
  const input = fakeInput();
  openMultiplayer(instance, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.screen, 'connecting');

  input.queue('back');
  instance.step(16, input);
  assert.equal(instance.screen, 'title');
  assert.equal(multiplayer.calls.leave, 1);
  pending.resolve({ restored: false });
  await settlePromises();
  multiplayer.emit({ kind: 'lobby', code: 'AB2X', stageIndex: 0, slot: 0, peers: 1 });
  assert.deepEqual(multiplayer.calls.createRoom, []);
  assert.equal(instance.screen, 'title');
});

test('przywrócone połączenie pomija createRoom i czeka na autorytatywny status', async () => {
  const coop = { phase: 'playing', stageNumber: 4, level: { cells: new Uint8Array(0) } };
  const multiplayer = fakeMultiplayer({ connectResult: { restored: true }, coop });
  const instance = createApp({ storage: memoryStorage(), multiplayer });
  const input = fakeInput();
  openMultiplayer(instance, input);
  input.queue('start');
  instance.step(16, input);
  await settlePromises();

  assert.equal(instance.screen, 'connecting');
  assert.deepEqual(multiplayer.calls.createRoom, []);
  multiplayer.emit({ kind: 'playing' });
  instance.step(0, input);
  assert.equal(instance.screen, 'coop-playing');
  assert.equal(instance.state, null, 'app.state pozostaje wyłącznie stanem solo');
  assert.equal(instance.view().coop, coop);
  assert.equal(instance.view().stageNumber, 4);
});

test('false i odrzucenie komendy prowadzą do czytelnego błędu multiplayer', async () => {
  for (const failure of [false, new Error('serwer odmówił')]) {
    const multiplayer = fakeMultiplayer();
    multiplayer.setResult('createRoom', failure);
    const instance = createApp({ storage: memoryStorage(), multiplayer });
    const input = fakeInput();
    openMultiplayer(instance, input);
    input.queue('start');
    instance.step(16, input);
    await settlePromises();
    instance.step(0, input);
    assert.equal(instance.screen, 'multiplayer-error');
    assert.ok(instance.view().errorMessage.length > 0);
  }
});

test('lobby pozwala tylko hostowi wybrać stage i wystartować przy dwóch graczach', async () => {
  const multiplayer = fakeMultiplayer({ connectResult: { restored: true } });
  const instance = createApp({ storage: memoryStorage(), multiplayer });
  const input = fakeInput();
  openMultiplayer(instance, input);
  input.queue('start');
  instance.step(16, input);
  await settlePromises();
  multiplayer.emit({ kind: 'lobby', code: 'AB2X', stageIndex: 0, slot: 0, peers: 1 });
  instance.step(0, input);

  input.queue('down');
  instance.step(16, input);
  assert.deepEqual(multiplayer.calls.setStage, [1]);
  input.queue('start');
  instance.step(16, input);
  assert.equal(multiplayer.calls.start, 0, 'jeden gracz nie może wystartować');

  multiplayer.emit({ kind: 'lobby', code: 'AB2X', stageIndex: 1, slot: 0, peers: 2 });
  instance.step(16, input);
  assert.equal(multiplayer.calls.start, 0, 'Enter z niepełnego lobby nie przecieka po dołączeniu gracza');
  input.queue('start');
  instance.step(16, input);
  assert.equal(multiplayer.calls.start, 1);
  multiplayer.emit({ kind: 'lobby', code: 'AB2X', stageIndex: 1, slot: 1, peers: 2 });
  instance.step(0, input);
  input.queue('down');
  input.queue('start');
  instance.step(16, input);
  assert.deepEqual(multiplayer.calls.setStage, [1], 'gość nie zmienia planszy');
  assert.equal(multiplayer.calls.start, 1, 'gość nie startuje pokoju');
});

test('Enter wznawia pauzę i tylko zapauzowane tally; Gone zachowuje powrót do cleared', async () => {
  const rows = [{ slot: 0, tally: [{ kind: 0, count: 3 }], total: 300 }];
  const multiplayer = fakeMultiplayer({ connectResult: { restored: true }, coop: { stageNumber: 2, tally: rows } });
  const instance = createApp({ storage: memoryStorage(), multiplayer });
  const input = fakeInput();
  openMultiplayer(instance, input);
  input.queue('start');
  instance.step(16, input);
  await settlePromises();

  multiplayer.emit({ kind: 'paused', bySlot: 1 });
  instance.step(0, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(multiplayer.calls.togglePause, 1);
  multiplayer.emit({ kind: 'cleared', rows, paused: true, bySlot: 1 });
  instance.step(0, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(multiplayer.calls.togglePause, 2, 'Enter wznawia zapauzowane tally');
  multiplayer.emit({ kind: 'cleared', rows, paused: false, bySlot: 1 });
  instance.step(0, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(multiplayer.calls.togglePause, 2, 'tally bez pauzy nie rozpoczyna nowej pauzy');
  multiplayer.emit({ kind: 'cleared', rows, paused: true, bySlot: 1 });
  instance.step(16, input);
  assert.equal(multiplayer.calls.togglePause, 2, 'Enter z niepauzowanego tally nie przecieka do późniejszej pauzy');

  multiplayer.emit({ kind: 'peer-gone', slot: 1 });
  instance.step(0, input);
  assert.equal(instance.screen, 'peer-gone');
  input.queue('start');
  instance.step(16, input);
  assert.equal(multiplayer.calls.continueSolo, 1);
  multiplayer.emit({ kind: 'cleared', rows, paused: false, bySlot: 1 });
  instance.step(0, input);
  assert.equal(instance.screen, 'coop-cleared');
  assert.deepEqual(instance.view().coopTally, rows);
});

test('predicate wejścia tekstowego wyznacza guard mute dla Task 8', () => {
  const instance = createApp({ storage: memoryStorage(), multiplayer: fakeMultiplayer() });
  const input = fakeInput();
  assert.equal(instance.consumesTextInput(), false);
  openMultiplayer(instance, input);
  input.queue('down');
  instance.step(16, input);
  input.queue('start');
  instance.step(16, input);
  assert.equal(instance.consumesTextInput(), true);
  input.queue('back');
  instance.step(16, input);
  assert.equal(instance.consumesTextInput(), false);
});

test('akcja z connecting jest czyszczona na granicy statusu lobby', async () => {
  const pending = deferred();
  const multiplayer = fakeMultiplayer({ connectResult: pending });
  const instance = createApp({ storage: memoryStorage(), multiplayer });
  const input = fakeInput();
  openMultiplayer(instance, input);
  input.queue('start');
  instance.step(16, input);
  input.queue('start');
  multiplayer.emit({ kind: 'lobby', code: 'AB2X', stageIndex: 0, slot: 0, peers: 2 });
  instance.step(16, input);
  assert.equal(multiplayer.calls.start, 0, 'Enter naciśnięty podczas łączenia nie startuje lobby');
  pending.resolve({ restored: true });
  await settlePromises();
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

function netFixtureBytes(name) {
  const hex = readFileSync(new URL(`./fixtures/net/${name}`, import.meta.url), 'utf8').trim();
  return Uint8Array.from(hex.match(/../g), pair => Number.parseInt(pair, 16));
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
  cursorX: [32, 88],
  modeX: [56, 112],
  detailsX: 88,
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
    '-    00 HI- 12300', 'SOLO', 'MULTIPLAYER', 'STAGE 7', 'M MUTE',
    'LEFT RIGHT TRYB  UP DOWN STAGE',
  ]);
  assert.deepEqual(sheet.textCalls.map((c) => [c.dx, c.dy]), [
    [TITLE_REF.roman.x + GLYPH_PX, TITLE_REF.roman.y],
    [TITLE_REF.modeX[0], TITLE_REF.menuY[0]],
    [TITLE_REF.modeX[1], TITLE_REF.menuY[0]],
    [TITLE_REF.detailsX, TITLE_REF.menuY[1]],
    [TITLE_REF.detailsX, TITLE_REF.menuY[2]],
    [8, 208],
  ]);
  for (const call of sheet.textCalls) {
    assert.deepEqual(unknownChars(call.string), [], `nieznany znak w "${call.string}"`);
    assert.ok(call.dx >= 0 && call.dx + textWidth(call.string) <= CANVAS_W, 'napis w kadrze');
    assert.ok(call.dy >= 0 && call.dy + BITMAPS['glyph-white-A'].length <= CANVAS_H, 'napis w kadrze');
  }

  assert.deepEqual(sheet.drawCalls, [
    { name: 'roman-1-white', dx: 16, dy: 16, quarterTurns: 0 },
    { name: 'title-logo', dx: 28, dy: 40, quarterTurns: 0 },
    { name: 'player-0-a', dx: TITLE_REF.cursorX[0], dy: 124, quarterTurns: DIR.RIGHT },
  ]);
});

test('ekran tytułowy pokazuje oba tryby i przesuwa kursor do multiplayer', () => {
  const { sheet, screens } = recorder();
  screens.drawTitle({ hiScore: 0, startStageNumber: 1, menuIndex: 1 });
  assert.ok(sheet.textCalls.some(call => call.string === 'SOLO'));
  assert.ok(sheet.textCalls.some(call => call.string === 'MULTIPLAYER'));
  assert.deepEqual(sheet.drawCalls.at(-1), {
    name: 'player-0-a', dx: TITLE_REF.cursorX[1], dy: 124, quarterTurns: DIR.RIGHT,
  });
});

test('logo tytułowe mieści się w kadrze i nie zachodzi na linię rekordu ani na menu', () => {
  const { w, h } = bitmapSize(BITMAPS['title-logo']);
  assert.ok(TITLE_REF.logo.x + w <= CANVAS_W, 'logo nie wychodzi poza prawą krawędź');
  assert.ok(TITLE_REF.logo.y + h <= CANVAS_H, 'logo nie wychodzi poza dolną krawędź');
  assert.ok(TITLE_REF.logo.y >= TITLE_REF.roman.y + GLYPH_PX, 'logo pod linią rekordu');
  assert.ok(TITLE_REF.logo.y + h <= TITLE_REF.menuY[0] - 4, 'logo nad kursorem menu');
});

test('ekrany pokoju rysują czytelne menu, kod, lobby i stan reconnect', () => {
  const cases = [
    ['drawMultiplayer', { menuIndex: 1 }, ['MULTIPLAYER', 'ZALOZ POKOJ', 'DOLACZ', 'WSTECZ']],
    ['drawRoomCode', { roomInput: 'AB2X' }, ['KOD POKOJU', 'AB2X']],
    ['drawConnecting', {}, ['MULTIPLAYER', 'LACZENIE']],
    ['drawLobby', { roomCode: 'AB2X', peers: 2, localSlot: 0, startStageNumber: 7 },
      ['POKOJ AB2X', 'GRACZE 2 Z 2', 'STAGE 7', 'ENTER START']],
    ['drawReconnecting', {}, ['UTRACONO POLACZENIE', 'PROBA POWROTU']],
    ['drawPeerGone', {}, ['GRACZ ODSZEDL', 'ENTER GRAJ SOLO', 'ESC MENU']],
  ];
  for (const [method, view, expected] of cases) {
    const { ctx, sheet, screens } = recorder();
    screens[method](view);
    assert.deepEqual(sheet.textCalls.map(call => call.string), expected, method);
    assert.deepEqual(ctx.fillRectCalls, [{ x: 0, y: 0, w: CANVAS_W, h: CANVAS_H, fillStyle: '#000' }]);
    for (const call of sheet.textCalls) {
      assert.deepEqual(unknownChars(call.string), [], `nieznany znak w ${method}: ${call.string}`);
      assert.ok(call.dx >= 0 && call.dx + textWidth(call.string) <= CANVAS_W, `${method}: napis w kadrze`);
    }
  }
});

test('błąd multiplayer jest ASCII i zawija każdą linię do szerokości canvasu', () => {
  const { sheet, screens } = recorder();
  screens.drawMultiplayerError({
    errorMessage: 'Serwer odmówił połączenia, ponieważ żądanie było niepoprawne oraz zbyt długie. '.repeat(12),
  });
  assert.equal(sheet.textCalls[0].string, 'BLAD MULTIPLAYER');
  assert.ok(sheet.textCalls.length >= 4, 'długi komunikat jest rozbity na kilka linii');
  for (const call of sheet.textCalls) {
    assert.deepEqual(unknownChars(call.string), [], `komunikat używa tylko glifów ASCII: ${call.string}`);
    assert.ok(call.dx >= 0 && call.dx + textWidth(call.string) <= CANVAS_W, `linia mieści się: ${call.string}`);
  }
  assert.ok(sheet.textCalls.slice(1, -1).every(call => call.dy < 176), 'komunikat nie zachodzi na ESC MENU');
});

test('tally coop mapuje rodzaje 0-3 bez przesunięcia i mieści dwie kolumny', () => {
  const { sheet, screens } = recorder();
  screens.drawCoopCleared({
    stageNumber: 12,
    paused: true,
    coopTally: [
      { slot: 0, total: 12300, tally: [
        { kind: 0, count: 1 }, { kind: 1, count: 2 }, { kind: 2, count: 3 }, { kind: 3, count: 4 },
      ] },
      { slot: 1, total: 900, tally: [{ kind: 3, count: 2 }] },
    ],
  });
  const strings = sheet.textCalls.map(call => call.string);
  for (const expected of ['STAGE 12', '1P', '2P', '1 BASIC', '2 FAST', '3 POWER', '4 ARMOR', 'ENTER WZNOW']) {
    assert.ok(strings.includes(expected), `brak ${expected}`);
  }
  assert.ok(!strings.some(value => value.includes('PLAYER')), 'kind 0 nie może być przesunięty na PLAYER');
  for (const call of sheet.textCalls) {
    assert.deepEqual(unknownChars(call.string), []);
    assert.ok(call.dx >= 0 && call.dx + textWidth(call.string) <= CANVAS_W, `napis w kadrze: ${call.string}`);
  }
});

test('renderer tally pokazuje rodzaje z fixture dekodowanej przez rzeczywisty WASM', () => {
  const codec = createCodec();
  const [message] = codec.pushReliable(netFixtureBytes('stage-cleared-all-kinds.hex'));
  codec.free();
  assert.equal(message.type, 'stageCleared');

  const { sheet, screens } = recorder();
  screens.drawCoopCleared({
    stageNumber: message.stageIndex + 1,
    paused: false,
    coopTally: message.rows,
  });
  const strings = sheet.textCalls.map(call => call.string);
  for (const expected of [
    '1 BASIC', '2 FAST', '3 POWER', '4 ARMOR',
    '5 BASIC', '6 FAST', '7 POWER', '8 ARMOR',
  ]) {
    assert.ok(strings.includes(expected), `brak ${expected}`);
  }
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
  const match = source.match(/\n {2}\(now\) => \{\n([\s\S]*?)\n {2}\},\n\);/);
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
  assert.ok(/if \(!state\?\.level\) return;/.test(body),
    'brak wyjścia z klatki, gdy solo lub sieć nie ma planszy');
  const guard = body.indexOf('if (!state?.level) return;');
  assert.ok(guard > body.indexOf('const state ='),
    'osłona musi sprawdzać wybrane źródło stanu');
  assert.ok(guard > body.indexOf("view.screen === 'coop-cleared'"),
    'ekrany bez pola gry obsługujemy wcześniej, osłona jest siatką bezpieczeństwa');
});

test('pętla rysowania obsługuje wszystkie ekrany multiplayer i bierze świat z view.coop', () => {
  const body = mainDrawCallback();
  for (const [screen, method] of [
    ['multiplayer', 'drawMultiplayer'], ['room-code', 'drawRoomCode'],
    ['connecting', 'drawConnecting'], ['lobby', 'drawLobby'],
    ['reconnecting', 'drawReconnecting'], ['peer-gone', 'drawPeerGone'],
    ['multiplayer-error', 'drawMultiplayerError'], ['coop-cleared', 'drawCoopCleared'],
  ]) {
    assert.ok(body.includes(`view.screen === '${screen}'`), `brak ekranu ${screen}`);
    assert.ok(body.includes(`screens.${method}(`), `brak screens.${method}`);
  }
  assert.ok(body.includes("view.screen.startsWith('coop-') ? view.coop : app.state"));
  assert.ok(body.includes('hud.draw(state, { multiplayer: multiplayerScreen })'));
  assert.ok(body.includes('multiplayer.advanceRender(now)'));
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

import { createInput } from '../js/input.js';
for (const slot of [0, 1]) test(`pauza online pokazuje autora ${slot + 1}P w polu gry`, () => {
  const { sheet, screens } = recorder();
  screens.drawPause({ screen: 'coop-paused', screenMs: PAUSE_BLINK_MS, pausedBySlot: slot });
  assert.deepEqual(sheet.textCalls.map(call => call.string), [`PAUSE ${slot + 1}P`]);
  const call = sheet.textCalls[0];
  assert.ok(isCenteredInField(call));
  assert.ok(call.dx >= 0 && call.dx + call.string.length * GLYPH_PX <= FIELD_PX);
});
for (const [initial, codes, expected] of [
  ['AB2', ['Backspace', 'Digit9'], 'AB9'],
  ['AB2', ['Digit9', 'Backspace'], 'AB2'],
  ['AB2X', ['Backspace', 'Digit9'], 'AB29'],
  ['AB2X', ['Digit9', 'Backspace'], 'AB2'],
  ['', ['KeyA', 'KeyB', 'Digit2', 'Backspace', 'Digit9'], 'AB9'],
  ['', ['KeyA', 'KeyD', 'KeyW', 'KeyS', 'Backspace', 'KeyM'], 'ADWM'],
]) test(`kod stosuje zdarzenia w kolejności: ${initial} ${codes.join(',')}`, () => {
  const instance = createApp({ storage: memoryStorage(), multiplayer: fakeMultiplayer() });
  const input = createInput({});
  instance.screen = 'room-code'; instance.roomInput = initial;
  for (const code of codes) { input.press(code); input.release(code); }
  instance.step(16, input);
  assert.equal(instance.roomInput, expected);
  assert.equal(instance.screen, 'room-code');
  assert.equal(input.consumeAction('mute'), false);
  instance.step(16, input);
  assert.equal(instance.roomInput, expected, 'kolejka jest jednorazowa');
});
