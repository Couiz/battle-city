import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CANVAS_W, CANVAS_H, FIELD_PX, FIELD_X, FIELD_Y, CELL, GRID, TILE, SHIELD_BLINK_MS,
  KILL_POINTS, POWERUP_POINTS, SCORE_POPUP_MS,
} from '../js/constants.js';
import { createRenderer } from '../js/renderer.js';
import { BITMAPS, DIRECTIONAL } from '../js/sprites.js';
import { ink } from '../js/sprites/palette.js';

test('trafiony partner miga, ale zegar nie ukrywa zamrożonych wrogów', () => {
  const sheet = new RecordingSheet();
  const renderer = createRenderer(new RecordingContext(), sheet);
  const player = { side: 'player', slot: 1, tier: 0, frozenMs: 1000, treadPhase: 0,
    rect: { x: 10, y: 20 }, dir: 0 };
  const enemy = { ...player, side: 'enemy', kind: 'basic' };
  renderer.drawTanks([player, enemy], 0);
  assert.deepEqual(sheet.drawCalls.map(c => c.name), ['player-green-0-a', 'enemy-basic-a']);
  sheet.drawCalls.length = 0;
  renderer.drawTanks([player, enemy], 150);
  assert.deepEqual(sheet.drawCalls.map(c => c.name), ['enemy-basic-a']);
  sheet.drawCalls.length = 0;
  renderer.drawTanks([{ ...player, frozenMs: 0 }], 150);
  assert.deepEqual(sheet.drawCalls.map(c => c.name), ['player-green-0-a']);
});

// Snapshot-shaped level with optional single-cell overrides.
function levelWith(overrides = {}) {
  const cells = new Uint8Array(GRID * GRID);
  const tiles = {
    ' ': TILE.EMPTY, '#': TILE.BRICK, '@': TILE.STEEL, '~': TILE.WATER,
    '%': TILE.FOREST, '-': TILE.ICE, E: TILE.EAGLE,
  };
  cells[24 * GRID + 12] = TILE.EAGLE; cells[24 * GRID + 13] = TILE.EAGLE;
  cells[25 * GRID + 12] = TILE.EAGLE; cells[25 * GRID + 13] = TILE.EAGLE;
  for (const [key, char] of Object.entries(overrides)) {
    const [x, y] = key.split(',').map(Number);
    cells[y * GRID + x] = tiles[char];
  }
  return { cells };
}

// Stub sheet that records draw calls
class RecordingSheet {
  constructor() {
    this.drawCalls = [];
  }

  draw(ctx, name, dx, dy, quarterTurns = 0) {
    this.drawCalls.push({ name, dx, dy, quarterTurns });
  }
}

// Stub context that records fillRect and fillStyle
class RecordingContext {
  constructor() {
    this.fillRectCalls = [];
    this.fillStyle = '#000';
  }

  fillRect(x, y, w, h) {
    this.fillRectCalls.push({ x, y, w, h, fillStyle: this.fillStyle });
  }
}

test('drawTerrain rysuje kafle cegły z właściwą nazwą sprite i współrzędnymi', () => {
  const level = levelWith({ '2,3': '#' });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawTerrain(level);

  // Powinno być jedno wywołanie dla cegły w (2,3)
  const brickCalls = sheet.drawCalls.filter((c) => c.name === 'tile-brick');
  assert.equal(brickCalls.length, 1);
  assert.deepEqual(brickCalls[0], {
    name: 'tile-brick',
    dx: 2 * CELL,
    dy: 3 * CELL,
    quarterTurns: 0,
  });
});

test('drawTerrain rysuje kafle stali z właściwą nazwą sprite i współrzędnymi', () => {
  const level = levelWith({ '5,7': '@' });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawTerrain(level);

  const steelCalls = sheet.drawCalls.filter((c) => c.name === 'tile-steel');
  assert.equal(steelCalls.length, 1);
  assert.deepEqual(steelCalls[0], {
    name: 'tile-steel',
    dx: 5 * CELL,
    dy: 7 * CELL,
    quarterTurns: 0,
  });
});

test('drawTerrain rysuje kafle lodu z właściwą nazwą sprite i współrzędnymi', () => {
  const level = levelWith({ '10,12': '-' });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawTerrain(level);

  const iceCalls = sheet.drawCalls.filter((c) => c.name === 'tile-ice');
  assert.equal(iceCalls.length, 1);
  assert.deepEqual(iceCalls[0], {
    name: 'tile-ice',
    dx: 10 * CELL,
    dy: 12 * CELL,
    quarterTurns: 0,
  });
});

test('drawTerrain nie rysuje dla TILE.EMPTY', () => {
  const level = levelWith({ '0,0': ' ' });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawTerrain(level);

  // (0,0) powinno być puste - brak sprite
  const cell00Calls = sheet.drawCalls.filter((c) => c.dx === 0 * CELL && c.dy === 0 * CELL);
  assert.equal(cell00Calls.length, 0);
});

test('drawTerrain nie rysuje dla TILE.FOREST', () => {
  const level = levelWith({ '1,1': '%' });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawTerrain(level);

  // Las powinien być w drawForestOverlay, nie w drawTerrain
  const cell11Calls = sheet.drawCalls.filter((c) => c.dx === 1 * CELL && c.dy === 1 * CELL);
  assert.equal(cell11Calls.length, 0);
});

test('drawTerrain nie rysuje dla TILE.EAGLE', () => {
  // Eagle jest zwykle na pozycji (12,24)-(13,25), ale dla tego testu umieścimy go na (3,4)
  const level = levelWith({
    '3,4': 'E', '4,4': 'E', '3,5': 'E', '4,5': 'E',
    '12,24': ' ', '13,24': ' ', '12,25': ' ', '13,25': ' ',
  });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawTerrain(level);

  // Eagle kafle powinny być pominięte w drawTerrain
  const eagleRegion = sheet.drawCalls.filter(
    (c) => (c.dx === 3 * CELL || c.dx === 4 * CELL)
      && (c.dy === 4 * CELL || c.dy === 5 * CELL),
  );
  assert.equal(eagleRegion.length, 0);
});

test('drawTerrain selectuje tile-water-0 dla waterFrame 0', () => {
  const level = levelWith({ '6,8': '~' });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawTerrain(level, 0);

  const waterCalls = sheet.drawCalls.filter((c) => c.name === 'tile-water-0');
  assert.equal(waterCalls.length, 1);
  assert.deepEqual(waterCalls[0], {
    name: 'tile-water-0',
    dx: 6 * CELL,
    dy: 8 * CELL,
    quarterTurns: 0,
  });
});

test('drawTerrain selectuje tile-water-1 dla waterFrame 1', () => {
  const level = levelWith({ '6,8': '~' });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawTerrain(level, 1);

  const waterCalls = sheet.drawCalls.filter((c) => c.name === 'tile-water-1');
  assert.equal(waterCalls.length, 1);
  assert.deepEqual(waterCalls[0], {
    name: 'tile-water-1',
    dx: 6 * CELL,
    dy: 8 * CELL,
    quarterTurns: 0,
  });
});

test('drawForestOverlay rysuje tylko dla TILE.FOREST', () => {
  const level = levelWith({
    '2,2': '%',  // forest
    '3,3': '#',  // brick - nie powinno być w overlay
  });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawForestOverlay(level);

  // Tylko las powinien być narysowany w overlay
  assert.equal(sheet.drawCalls.length, 1);
  assert.deepEqual(sheet.drawCalls[0], {
    name: 'tile-forest',
    dx: 2 * CELL,
    dy: 2 * CELL,
    quarterTurns: 0,
  });
});

test('drawForestOverlay nie rysuje dla żadnego innego kafla', () => {
  const level = levelWith({
    '0,0': '#',  // brick
    '1,1': '@',  // steel
    '2,2': '-',  // ice
    '3,3': '~',  // water
  });
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawForestOverlay(level);

  assert.equal(sheet.drawCalls.length, 0);
});

test('drawEagle rysuje dokładnie jeden sprite "eagle" na obrysie bloku orła', () => {
  // Eagle domyślnie na (12-13, 24-25)
  const level = levelWith();
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawEagle(level, true);

  // Powinno być dokładnie jedno wywołanie draw dla "eagle"
  assert.equal(sheet.drawCalls.length, 1);
  assert.deepEqual(sheet.drawCalls[0], {
    name: 'eagle',
    dx: 12 * CELL,  // min x współrzędna
    dy: 24 * CELL,  // min y współrzędna
    quarterTurns: 0,
  });
});

test('drawEagle rysuje dokładnie jeden sprite "eagle-dead" gdy alive=false', () => {
  const level = levelWith();
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawEagle(level, false);

  // Powinno być dokładnie jedno wywołanie draw dla "eagle-dead"
  assert.equal(sheet.drawCalls.length, 1);
  assert.deepEqual(sheet.drawCalls[0], {
    name: 'eagle-dead',
    dx: 12 * CELL,
    dy: 24 * CELL,
    quarterTurns: 0,
  });
});

test('drawBullets rysuje sprite "bullet" dla każdego żywego pocisku z quarterTurns = dir', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);
  const bullets = [
    { rect: { x: 10, y: 20, w: 4, h: 4 }, dir: 1, dead: false },
    { rect: { x: 30, y: 40, w: 4, h: 4 }, dir: 3, dead: false },
  ];

  renderer.drawBullets(bullets);

  assert.equal(sheet.drawCalls.length, 2);
  assert.deepEqual(sheet.drawCalls[0], { name: 'bullet', dx: 10, dy: 20, quarterTurns: 1 });
  assert.deepEqual(sheet.drawCalls[1], { name: 'bullet', dx: 30, dy: 40, quarterTurns: 3 });
});

test('drawBullets pomija pociski oznaczone jako dead', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);
  const bullets = [
    { rect: { x: 10, y: 20, w: 4, h: 4 }, dir: 0, dead: true },
    { rect: { x: 50, y: 60, w: 4, h: 4 }, dir: 2, dead: false },
  ];

  renderer.drawBullets(bullets);

  assert.equal(sheet.drawCalls.length, 1);
  assert.deepEqual(sheet.drawCalls[0], { name: 'bullet', dx: 50, dy: 60, quarterTurns: 2 });
});

test('drawEffects przechodzi przez klatki boom-0/1/2 w oknie 150 ms, z zaciskiem na końcu', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  const samples = [
    { msLeft: 150, expected: 'boom-0' }, // start okna, upłynęło 0 ms
    { msLeft: 100, expected: 'boom-1' }, // upłynęło 50 ms z 150
    { msLeft: 50, expected: 'boom-2' },  // upłynęło 100 ms z 150
    { msLeft: 1, expected: 'boom-2' },   // tuż przed końcem — zacisk do ostatniej klatki
    { msLeft: 0, expected: 'boom-2' },   // dokładnie koniec okna — zacisk, nie boom-3
  ];

  for (const { msLeft, expected } of samples) {
    sheet.drawCalls.length = 0;
    renderer.drawEffects([{ kind: 'boom', x: 5, y: 6, msLeft }]);
    assert.deepEqual(sheet.drawCalls, [{ name: expected, dx: 5, dy: 6, quarterTurns: 0 }], `msLeft=${msLeft}`);
  }
});

test('drawEffects przechodzi przez klatki bigboom-0/1 w oknie 400 ms, z zaciskiem na końcu', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  const samples = [
    { msLeft: 400, expected: 'bigboom-0' }, // start okna
    { msLeft: 200, expected: 'bigboom-1' }, // upłynęło 200 ms z 400
    { msLeft: 1, expected: 'bigboom-1' },   // tuż przed końcem — zacisk
    { msLeft: 0, expected: 'bigboom-1' },   // dokładnie koniec okna — zacisk, nie bigboom-2
  ];

  for (const { msLeft, expected } of samples) {
    sheet.drawCalls.length = 0;
    renderer.drawEffects([{ kind: 'bigboom', x: 7, y: 8, msLeft }]);
    assert.deepEqual(sheet.drawCalls, [{ name: expected, dx: 7, dy: 8, quarterTurns: 0 }], `msLeft=${msLeft}`);
  }
});

test('drawEffects rysuje efekt punktów jako statyczny sprite points-<wartość>', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  for (const value of [100, 200, 300, 400, 500]) {
    sheet.drawCalls.length = 0;
    // Efekt punktów nie ma klatek: przez całe okno widać tę samą liczbę.
    for (const msLeft of [600, 300, 1]) {
      sheet.drawCalls.length = 0;
      renderer.drawEffects([{
        kind: 'score', value, x: 32, y: 64, msLeft,
      }]);
      assert.deepEqual(
        sheet.drawCalls,
        [{ name: `points-${value}`, dx: 32, dy: 64, quarterTurns: 0 }],
        `value=${value} msLeft=${msLeft}`,
      );
    }
  }
});

test('drawEffects rysuje wybuch i punkty obok siebie, zaokrąglając pozycje', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.drawEffects([
    { kind: 'boom', x: 10, y: 20, msLeft: 150 },
    {
      kind: 'score', value: 400, x: 10.6, y: 19.4, msLeft: 600,
    },
  ]);

  assert.deepEqual(sheet.drawCalls, [
    { name: 'boom-0', dx: 10, dy: 20, quarterTurns: 0 },
    { name: 'points-400', dx: 11, dy: 19, quarterTurns: 0 },
  ]);
});

// Wartości punktowe są konfigurowalne, a arkusz ma tylko pięć sprite'ów
// „points-*". Ten strażnik pilnuje, żeby zmiana KILL_POINTS/POWERUP_POINTS
// bez dorobienia sprite'a wywaliła test, a nie grę w trakcie rozgrywki.
test('każda nazwa, jaką drawEffects potrafi wygenerować, istnieje w arkuszu', () => {
  const sheet = new RecordingSheet();
  const renderer = createRenderer(new RecordingContext(), sheet);
  const values = [...new Set([...Object.values(KILL_POINTS), POWERUP_POINTS])];
  const effects = values.map((value) => ({
    kind: 'score', value, x: 0, y: 0, msLeft: SCORE_POPUP_MS,
  }));
  // Okna życia wybuchów są takie, jakie nadaje im gra: 150 ms / 400 ms.
  for (const [kind, total] of [['boom', 150], ['bigboom', 400]]) {
    for (const msLeft of [total, total / 2, 1, 0]) effects.push({ kind, x: 0, y: 0, msLeft });
  }

  renderer.drawEffects(effects);

  for (const { name } of sheet.drawCalls) {
    assert.ok(BITMAPS[name], `drawEffects rysuje nieznany sprite: ${name}`);
  }
});

test('drawShields rysuje shield-0/shield-1 naprzemiennie zgodnie z SHIELD_BLINK_MS, w pozycji czołgu', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);
  const tank = { rect: { x: 40, y: 56, w: 16, h: 16 }, dead: false, shieldMs: 5000 };

  const samples = [
    { elapsedMs: 0, expected: 'shield-0' },
    { elapsedMs: SHIELD_BLINK_MS - 1, expected: 'shield-0' },
    { elapsedMs: SHIELD_BLINK_MS, expected: 'shield-1' },
    { elapsedMs: SHIELD_BLINK_MS * 2 - 1, expected: 'shield-1' },
    { elapsedMs: SHIELD_BLINK_MS * 2, expected: 'shield-0' }, // zawinięcie z powrotem do parzystej klatki
    { elapsedMs: SHIELD_BLINK_MS * 3, expected: 'shield-1' },
  ];

  for (const { elapsedMs, expected } of samples) {
    sheet.drawCalls.length = 0;
    renderer.drawShields([tank], elapsedMs);
    assert.deepEqual(
      sheet.drawCalls,
      [{ name: expected, dx: 40, dy: 56, quarterTurns: 0 }],
      `elapsedMs=${elapsedMs}`,
    );
  }
});

test('drawShields pomija czołg bez aktywnej tarczy', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);
  const tank = { rect: { x: 0, y: 0, w: 16, h: 16 }, dead: false, shieldMs: 0 };

  renderer.drawShields([tank], 0);

  assert.equal(sheet.drawCalls.length, 0);
});

test('drawShields pomija martwy czołg, nawet z aktywną tarczą', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);
  const tank = { rect: { x: 0, y: 0, w: 16, h: 16 }, dead: true, shieldMs: 5000 };

  renderer.drawShields([tank], 0);

  assert.equal(sheet.drawCalls.length, 0);
});

test('drawPowerups rysuje sprite powerup-<rodzaj> w pozycji bonusu', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);
  const powerups = [
    { kind: 'star', rect: { x: 24, y: 40, w: 16, h: 16 }, taken: false },
    { kind: 'shovel', rect: { x: 88, y: 8, w: 16, h: 16 }, taken: false },
  ];

  // 0 ms to widoczna faza migotania — bonus widać od razu po upuszczeniu.
  renderer.drawPowerups(powerups, 0);

  assert.equal(sheet.drawCalls.length, 2);
  assert.deepEqual(sheet.drawCalls[0], { name: 'powerup-star', dx: 24, dy: 40, quarterTurns: 0 });
  assert.deepEqual(sheet.drawCalls[1], { name: 'powerup-shovel', dx: 88, dy: 8, quarterTurns: 0 });
});

test('drawPowerups miga od fazy widocznej: co drugie okno 200 ms bonus znika', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);
  const powerup = { kind: 'clock', rect: { x: 16, y: 16, w: 16, h: 16 }, taken: false };

  const samples = [
    { elapsedMs: 0, visible: true },     // start od fazy widocznej
    { elapsedMs: 199, visible: true },
    { elapsedMs: 200, visible: false },
    { elapsedMs: 399, visible: false },
    { elapsedMs: 400, visible: true },   // zawinięcie do fazy widocznej
    { elapsedMs: 600, visible: false },
  ];

  for (const { elapsedMs, visible } of samples) {
    sheet.drawCalls.length = 0;
    renderer.drawPowerups([powerup], elapsedMs);
    assert.deepEqual(
      sheet.drawCalls,
      visible ? [{ name: 'powerup-clock', dx: 16, dy: 16, quarterTurns: 0 }] : [],
      `elapsedMs=${elapsedMs}`,
    );
  }
});

test('drawPowerups nie rysuje bonusu już podniesionego', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);
  const powerups = [
    { kind: 'helmet', rect: { x: 0, y: 0, w: 16, h: 16 }, taken: true },
    { kind: 'tank', rect: { x: 32, y: 64, w: 16, h: 16 }, taken: false },
  ];

  renderer.drawPowerups(powerups, 0);

  assert.deepEqual(sheet.drawCalls, [{ name: 'powerup-tank', dx: 32, dy: 64, quarterTurns: 0 }]);
});

test('drawPowerups zaokrągla ułamkowe współrzędne bonusu', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);
  const powerup = { kind: 'grenade', rect: { x: 10.4, y: 20.6, w: 16, h: 16 }, taken: false };

  renderer.drawPowerups([powerup], 0);

  assert.deepEqual(sheet.drawCalls, [{ name: 'powerup-grenade', dx: 10, dy: 21, quarterTurns: 0 }]);
});

test('clear() maluje szarą ramkę na całym ekranie i czarne pole gry w środku', () => {
  const sheet = new RecordingSheet();
  const ctx = new RecordingContext();
  const renderer = createRenderer(ctx, sheet);

  renderer.clear();

  // Dokładnie 2 fillRect: ramka na pełnym ekranie i czarne pole gry na niej.
  assert.equal(ctx.fillRectCalls.length, 2);

  assert.deepEqual(ctx.fillRectCalls[0], {
    x: 0,
    y: 0,
    w: CANVAS_W,
    h: CANVAS_H,
    fillStyle: ink('darkGray'),
  }, 'ramka w szarości z palety, nie w literale');

  assert.deepEqual(ctx.fillRectCalls[1], {
    x: FIELD_X,
    y: FIELD_Y,
    w: FIELD_PX,
    h: FIELD_PX,
    fillStyle: '#000',
  }, 'czarne pole gry dokładnie tam, gdzie w oryginale');
});

// --- czołgi: nazwy sprite'ów kierunkowych ---

// Minimalny czołg dla drawTanks (renderer czyta tylko te pola).
function tankStub(over = {}) {
  return {
    side: 'enemy', kind: 'basic', tier: 0, armorHits: 1, flashing: false,
    treadPhase: 0, dir: 0, spawnBlinkMs: 0, dead: false, rect: { x: 32, y: 48 }, ...over,
  };
}

function drawnNames(tanks, elapsedMs = 0) {
  const sheet = new RecordingSheet();
  createRenderer(new RecordingContext(), sheet).drawTanks(tanks, elapsedMs);
  return sheet.drawCalls;
}

test('drawTanks wybiera sprite gracza po tierze i klatce gąsienic', () => {
  assert.equal(drawnNames([tankStub({ side: 'player', tier: 2 })])[0].name, 'player-2-a');
  assert.equal(
    drawnNames([tankStub({ side: 'player', tier: 3, treadPhase: 1 })])[0].name,
    'player-3-b',
  );
});

test('slot gracza wybiera kolor, a korekta zmienia wyłącznie pozycję renderu', () => {
  const yellow = tankStub({ side: 'player', slot: 0, rect: { x: 10, y: 20 } });
  const green = tankStub({
    side: 'player', slot: 1, rect: { x: 30, y: 40 },
    renderOffsetX: -2.4, renderOffsetY: 1.6,
  });

  assert.deepEqual(drawnNames([yellow, green]), [
    { name: 'player-0-a', dx: 10, dy: 20, quarterTurns: 0 },
    { name: 'player-green-0-a', dx: 28, dy: 42, quarterTurns: 0 },
  ]);
  assert.deepEqual(green.rect, { x: 30, y: 40 }, 'smoothing nie zmienia stanu symulacji');
});

test('zielony gracz ma komplet tierów i klatek gąsienic w arkuszu', () => {
  for (const tier of [0, 1, 2, 3]) {
    for (const [treadPhase, frame] of [[0, 'a'], [1, 'b']]) {
      const name = drawnNames([tankStub({ side: 'player', slot: 1, tier, treadPhase })])[0].name;
      assert.equal(name, `player-green-${tier}-${frame}`);
      assert.ok(DIRECTIONAL[name], `brak sprite'a ${name}`);
    }
  }
});

test('drawTanks przekazuje kierunek czołgu jako quarterTurns i zaokrągla pozycję', () => {
  const call = drawnNames([tankStub({ dir: 3, rect: { x: 12.7, y: 40.2 } })])[0];
  assert.deepEqual(call, {
    name: 'enemy-basic-a', dx: 13, dy: 40, quarterTurns: 3,
  });
});

test('drawTanks pokazuje wytrzymałość pancernego osobnym sprite\'em, bez przezroczystości', () => {
  const ctx = new RecordingContext();
  const sheet = new RecordingSheet();
  createRenderer(ctx, sheet).drawTanks([4, 3, 2, 1].map((armorHits) => tankStub({ kind: 'armor', armorHits })));
  assert.deepEqual(sheet.drawCalls.map((c) => c.name), [
    'enemy-armor-4-a', 'enemy-armor-3-a', 'enemy-armor-2-a', 'enemy-armor-1-a',
  ]);
  assert.equal(ctx.globalAlpha, undefined, 'renderer nie rusza globalAlpha');
});

test('drawTanks miga czerwonym wariantem wroga z bonusem', () => {
  const flashing = [tankStub({ kind: 'power', flashing: true })];
  assert.equal(drawnNames(flashing, 0)[0].name, 'enemy-power-a', 'faza widoczna: zwykła barwa');
  assert.equal(drawnNames(flashing, 150)[0].name, 'enemy-power-flash-a', 'faza migania: czerwień');
  // Pancerny z bonusem miga zamiast pokazywać stan trafień.
  const armor = [tankStub({ kind: 'armor', armorHits: 4, flashing: true })];
  assert.equal(drawnNames(armor, 150)[0].name, 'enemy-armor-flash-a');
});

test('drawTanks pomija martwe i rysuje gwiazdkę zamiast pojawiającego się czołgu', () => {
  const calls = drawnNames([
    tankStub({ dead: true }),
    tankStub({ spawnBlinkMs: 120 }),
  ]);
  assert.deepEqual(calls.map((c) => c.name), ['star-1']);
});

test('drawTanks animuje pojawianie się czterema klatkami gwiazdki, nie eksplozją', () => {
  // W oryginale czołg materializuje się z rosnącej gwiazdki (sheet 256..304, y=96),
  // a nie z klatek wybuchu. Okno 100 ms na klatkę, cykl czterech klatek.
  const samples = [
    { spawnBlinkMs: 1, expected: 'star-0' },
    { spawnBlinkMs: 99, expected: 'star-0' },
    { spawnBlinkMs: 100, expected: 'star-1' },
    { spawnBlinkMs: 250, expected: 'star-2' },
    { spawnBlinkMs: 399, expected: 'star-3' },
    { spawnBlinkMs: 400, expected: 'star-0' }, // zawinięcie cyklu
  ];

  for (const { spawnBlinkMs, expected } of samples) {
    const calls = drawnNames([tankStub({ spawnBlinkMs, rect: { x: 24, y: 48 } })]);
    assert.deepEqual(
      calls,
      [{ name: expected, dx: 24, dy: 48, quarterTurns: 0 }],
      `spawnBlinkMs=${spawnBlinkMs}`,
    );
  }
});

test('gwiazdka spawnu i tarcza używają tego samego offsetu co czołg', () => {
  const tank = tankStub({
    side: 'player', slot: 1, spawnBlinkMs: 100, shieldMs: 1,
    rect: { x: 24, y: 48 }, renderOffsetX: 0.6, renderOffsetY: -1.6,
  });
  assert.deepEqual(drawnNames([tank]), [
    { name: 'star-1', dx: 25, dy: 46, quarterTurns: 0 },
  ]);

  const sheet = new RecordingSheet();
  createRenderer(new RecordingContext(), sheet).drawShields([{ ...tank, spawnBlinkMs: 0 }], 0);
  assert.deepEqual(sheet.drawCalls, [
    { name: 'shield-0', dx: 25, dy: 46, quarterTurns: 0 },
  ]);
});

test('każda nazwa, jaką drawTanks potrafi wygenerować, istnieje w arkuszu', () => {
  const tanks = [];
  for (const treadPhase of [0, 1]) {
    for (const tier of [0, 1, 2, 3]) tanks.push(tankStub({ side: 'player', tier, treadPhase }));
    for (const kind of ['basic', 'fast', 'power', 'armor']) {
      tanks.push(tankStub({ kind, treadPhase, flashing: true }));
      for (const armorHits of [4, 3, 2, 1]) tanks.push(tankStub({ kind, armorHits, treadPhase }));
    }
  }
  for (const elapsedMs of [0, 150]) {
    for (const { name } of drawnNames(tanks, elapsedMs)) {
      assert.ok(DIRECTIONAL[name], `drawTanks rysuje nieznany sprite: ${name}`);
    }
  }
});

test('renderer ogranicza indeks eksplozji także dla czasu spoza kontraktu stanu', () => {
  const sheet = new RecordingSheet();
  const renderer = createRenderer(new RecordingContext(), sheet);
  for (const [kind, duration, last] of [['boom', 150, 2], ['bigboom', 400, 1]]) {
    for (const msLeft of [duration + 0.5, duration * 2, -1]) {
      renderer.drawEffects([{ kind, msLeft, x: 0, y: 0 }]);
      const name = sheet.drawCalls.at(-1).name;
      assert.equal(name, `${kind}-${msLeft < 0 ? last : 0}`);
      assert.ok(BITMAPS[name]);
    }
  }
});
