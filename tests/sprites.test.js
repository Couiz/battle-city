import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PALETTE, BITMAPS, DIRECTIONAL, UNROTATED,
  rotateBitmap, bitmapSize, buildSpriteSheet, drawBitmap,
} from '../js/sprites.js';
import { INK, ink } from '../js/sprites/palette.js';

const REQUIRED = [
  'tile-brick', 'tile-steel', 'tile-water-0', 'tile-water-1', 'tile-forest', 'tile-ice',
  'eagle', 'eagle-dead', 'shield-0', 'shield-1',
  'hud-enemy', 'hud-player', 'hud-flag',
  'title-logo',
  ...['star', 'grenade', 'helmet', 'clock', 'shovel', 'tank'].map((p) => `powerup-${p}`),
  'boom-0', 'boom-1', 'boom-2', 'bigboom-0', 'bigboom-1',
  ...[0, 1, 2, 3].map((k) => `star-${k}`),
  ...[100, 200, 300, 400, 500].map((v) => `points-${v}`),
  // Czcionka: pełny alfabet w bieli + po jednym reprezentancie pozostałych wariantów
  // barwnych (czarny na pasku HUD, czerwony PAUSE/GAME OVER, pomarańczowe punkty).
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('').map((c) => `glyph-white-${c}`),
  'glyph-white--', 'glyph-black-0', 'glyph-red-A', 'glyph-orange-A',
  // Rzymska jedynka: czarna w pasku HUD, biała w górnej linii ekranu tytułowego,
  // czerwona w „I-PLAYER" na podsumowaniu planszy.
  'roman-1-black', 'roman-1-white', 'roman-1-red',
];

// Czołgi mają w oryginale osobny rysunek na każdy kierunek, więc żyją w DIRECTIONAL.
const REQUIRED_TANKS = ['a', 'b'].flatMap((f) => [
  ...[0, 1, 2, 3].map((t) => `player-${t}-${f}`),
  ...['basic', 'fast', 'power'].map((k) => `enemy-${k}-${f}`),
  ...[4, 3, 2, 1].map((h) => `enemy-armor-${h}-${f}`),
  ...['basic', 'fast', 'power', 'armor'].map((k) => `enemy-${k}-flash-${f}`),
]);

// Pocisk też ma osobny rysunek na kierunek (czubek z przodu), więc żyje w DIRECTIONAL.
const REQUIRED_DIRECTIONAL = [...REQUIRED_TANKS, 'bullet'];

const EXPECTED_SIZE = {
  tile: { w: 8, h: 8 }, tank: { w: 16, h: 16 }, bullet: { w: 4, h: 4 },
  glyph: { w: 8, h: 8 }, big: { w: 32, h: 32 }, icon: { w: 8, h: 8 },
};

// Sprite'y rysowane w komórce czołgu (16×16): bonusy, eksplozje, tarcza,
// gwiazdka pojawiania się i wyskakująca punktacja. Rozmiar musi się zgadzać,
// bo renderer rysuje je po współrzędnych czołgu/bonusu, bez centrowania.
const REQUIRED_TANK_SIZED = REQUIRED.filter((n) => /^(powerup|boom|shield|star|points)-/.test(n));

test('wszystkie wymagane sprite\'y są zdefiniowane', () => {
  const missing = REQUIRED.filter((name) => !BITMAPS[name]);
  assert.deepEqual(missing, [], `brakujące sprite'y: ${missing.join(', ')}`);
  const missingDirectional = REQUIRED_DIRECTIONAL.filter((name) => !DIRECTIONAL[name]);
  assert.deepEqual(missingDirectional, [], `brakujące kierunkowe: ${missingDirectional.join(', ')}`);
});

test('każda bitmapa jest prostokątna i używa wyłącznie indeksów palety', () => {
  const allowed = new Set(['.', ...PALETTE.map((_, i) => i.toString(36))]);
  const all = Object.entries(BITMAPS)
    .concat(Object.entries(DIRECTIONAL).flatMap(([name, variants]) => variants
      .map((bitmap, dir) => [`${name}#${dir}`, bitmap])));
  for (const [name, bitmap] of all) {
    const width = bitmap[0].length;
    bitmap.forEach((row, y) => {
      assert.equal(row.length, width, `${name}: wiersz ${y} ma inną długość`);
      for (const char of row) {
        assert.ok(allowed.has(char), `${name}: nieznany znak '${char}'`);
      }
    });
  }
});

test('rozmiary sprite\'ów zgodne z rolą', () => {
  const check = (name, size) => assert.deepEqual(bitmapSize(BITMAPS[name]), size, name);
  for (const name of REQUIRED.filter((n) => n.startsWith('tile-'))) check(name, EXPECTED_SIZE.tile);
  for (const name of REQUIRED_TANKS) {
    for (let dir = 0; dir < 4; dir += 1) {
      assert.deepEqual(bitmapSize(DIRECTIONAL[name][dir]), EXPECTED_SIZE.tank, `${name}#${dir}`);
    }
  }
  for (let dir = 0; dir < 4; dir += 1) {
    assert.deepEqual(bitmapSize(DIRECTIONAL.bullet[dir]), EXPECTED_SIZE.bullet, `bullet#${dir}`);
  }
  check('bigboom-0', EXPECTED_SIZE.big);
  check('bigboom-1', EXPECTED_SIZE.big);
  for (const name of REQUIRED_TANK_SIZED) check(name, EXPECTED_SIZE.tank);
  for (const name of ['hud-enemy', 'hud-player', 'roman-1-black']) check(name, EXPECTED_SIZE.icon);
  check('hud-flag', EXPECTED_SIZE.tank);
  for (const name of REQUIRED.filter((n) => /^(glyph|roman-1)-/.test(n))) {
    check(name, EXPECTED_SIZE.glyph);
  }
});

// Wymiary logo wzięte wprost z referencji: prostokąt otaczający napis „BATTLE CITY"
// na $REF/hg101-nes01.png (256×224, ten sam kadr co nasz canvas) to x=28..215,
// y=40..107. Gdyby ktoś przyciął albo dopchał bitmapę, ekran tytułowy przestałby
// odpowiadać oryginałowi co do piksela — a tego na oko nie widać.
test('logo tytułowe ma wymiary zmierzone na referencji i mieści się w kadrze', () => {
  assert.deepEqual(bitmapSize(BITMAPS['title-logo']), { w: 188, h: 68 });
  const colors = new Set(BITMAPS['title-logo'].flatMap((row) => [...row]));
  assert.deepEqual([...colors].sort(), ['.', '3', '6'],
    'logo ma tylko czerwień liter i biel zaprawy — „faktura cegły" to te dwie barwy');
});

test('paleta ma unikalne kolory w zapisie szesnastkowym', () => {
  // Stare bitmapy wciąż odwołują się do indeksów 0-13, więc paleta nie może się skurczyć.
  assert.ok(PALETTE.length >= 14, `paleta ma tylko ${PALETTE.length} wpisów`);
  assert.equal(PALETTE[0], '#000000', 'indeks 0 musi być czernią');
  for (const color of PALETTE) assert.match(color, /^#[0-9a-f]{6}$/);
  assert.equal(new Set(PALETTE).size, PALETTE.length);
  for (const name of Object.keys(INK)) {
    assert.match(ink(name), /^#[0-9a-f]{6}$/, `INK.${name} wskazuje poza paletę`);
  }
});

test('rotateBitmap obraca zgodnie z ruchem wskazówek zegara i wraca po czterech obrotach', () => {
  const bitmap = ['12', '34'];
  assert.deepEqual(rotateBitmap(bitmap, 1), ['31', '42']);
  assert.deepEqual(rotateBitmap(bitmap, 2), ['43', '21']);
  assert.deepEqual(rotateBitmap(bitmap, 4), bitmap);
  assert.deepEqual(rotateBitmap(BITMAPS['tile-steel'], 4), BITMAPS['tile-steel']);
});

// Etykieta „I P" w pasku HUD nie jest literą I z czcionki: oryginał ma tam własny
// kafel rzymskiej jedynki (belki 4 px zamiast 6, inne położenie trzonu). Gdyby ktoś
// „uprościł" HUD do sheet.text('IP', …), różnica zniknie z ekranu — ten test pilnuje,
// że oba kafle świadomie żyją obok siebie.
test('kafel rzymskiej jedynki z HUD różni się od litery I z czcionki', () => {
  assert.notDeepEqual(BITMAPS['roman-1-black'], BITMAPS['glyph-black-I']);
  assert.equal(BITMAPS['roman-1-black'][0], '..0000..', 'górna belka szeroka na 4 px');
  assert.equal(BITMAPS['glyph-black-I'][0], '..000000', 'glif czcionki ma belkę 6 px');
  // Warianty barwne to ten sam rysunek w innym indeksie palety — jak w czcionce.
  assert.equal(BITMAPS['roman-1-white'][0], '..3333..');
  assert.equal(BITMAPS['roman-1-red'][0], '..6666..');
});

test('obrót zachowuje wymiary sprite\'ów kwadratowych', () => {
  for (const name of ['eagle', 'tile-steel', 'shield-0']) {
    assert.deepEqual(bitmapSize(rotateBitmap(BITMAPS[name], 1)), bitmapSize(BITMAPS[name]), name);
  }
});

test('buildSpriteSheet tworzy arkusz ze stub canvas factory i nie dostępu do document', () => {
  // Stub canvas factory — nigdy nie woła document ani window
  let canvasCreated = false;
  function createStubCanvas(w, h) {
    canvasCreated = true;
    assert.ok(typeof w === 'number' && w > 0, 'width must be positive number');
    assert.ok(typeof h === 'number' && h > 0, 'height must be positive number');
    return {
      width: w,
      height: h,
      getContext(mode) {
        assert.equal(mode, '2d', 'only 2d context required');
        return {
          fillStyle: undefined,
          fillRect: () => {},
          drawImage: () => {},
        };
      },
    };
  }
  const sheet = buildSpriteSheet(createStubCanvas);
  assert.ok(canvasCreated, 'canvas factory should be called');
  assert.ok(sheet.canvas, 'sheet should have canvas');
  assert.ok(sheet.frames, 'sheet should have frames Map');
  assert.ok(sheet.draw, 'sheet should have draw method');
  assert.ok(sheet.text, 'sheet should have text method');
});

test('buildSpriteSheet rezerwuje frame dla każdego sprite\'a w czterech obrotach', () => {
  function createStubCanvas(w, h) {
    return { width: w, height: h, getContext: () => ({ fillStyle: undefined, fillRect: () => {}, drawImage: () => {} }) };
  }
  const sheet = buildSpriteSheet(createStubCanvas);
  // Bitmapy z UNROTATED (dziś: logo tytułowe) dostają jedną klatkę zamiast czterech.
  const expectedFrameCount = Object.keys(BITMAPS).length * 4
    + Object.keys(DIRECTIONAL).length * 4
    - UNROTATED.size * 3;
  assert.equal(sheet.frames.size, expectedFrameCount, `frames count should be ${expectedFrameCount}`);
  for (const name of [...REQUIRED, ...REQUIRED_DIRECTIONAL]) {
    const turns = UNROTATED.has(name) ? 1 : 4;
    for (let turn = 0; turn < turns; turn += 1) {
      const key = `${name}#${turn}`;
      const frame = sheet.frames.get(key);
      assert.ok(frame, `frame ${key} should exist`);
      assert.ok(typeof frame.x === 'number' && frame.x >= 0, `frame ${key} x must be non-negative`);
      assert.ok(typeof frame.y === 'number' && frame.y >= 0, `frame ${key} y must be non-negative`);
      assert.ok(typeof frame.w === 'number' && frame.w > 0, `frame ${key} w must be positive`);
      assert.ok(typeof frame.h === 'number' && frame.h > 0, `frame ${key} h must be positive`);
    }
  }
});

test('każdy frame leży wewnątrz przydzielonego canvas', () => {
  function createStubCanvas(w, h) {
    return { width: w, height: h, getContext: () => ({ fillStyle: undefined, fillRect: () => {}, drawImage: () => {} }) };
  }
  const sheet = buildSpriteSheet(createStubCanvas);
  for (const [key, frame] of sheet.frames.entries()) {
    assert.ok(
      frame.x + frame.w <= sheet.canvas.width,
      `frame ${key}: x=${frame.x} + w=${frame.w} > canvas.width=${sheet.canvas.width}`
    );
    assert.ok(
      frame.y + frame.h <= sheet.canvas.height,
      `frame ${key}: y=${frame.y} + h=${frame.h} > canvas.height=${sheet.canvas.height}`
    );
  }
});

// Logo tytułowe ma 188×68 px. Gdyby trafiło do zwykłej pętli obrotów, arkusz
// urósłby o 512 px szerokości i z 68 do 188 px wysokości — trzy razy więcej
// pikseli malowanych przy starcie za klatki, których nikt nigdy nie narysuje.
test('bitmapy z UNROTATED dostają jedną klatkę i nie rozdymają arkusza', () => {
  const stub = (w, h) => ({ width: w, height: h, getContext: () => ({ fillStyle: undefined, fillRect: () => {}, drawImage: () => {} }) });
  const sheet = buildSpriteSheet(stub);
  assert.ok(UNROTATED.size > 0, 'rejestr nieobracanych bitmap nie może być pusty');
  for (const name of UNROTATED) {
    assert.ok(sheet.frames.get(`${name}#0`), `${name} musi mieć klatkę bazową`);
    for (let turn = 1; turn < 4; turn += 1) {
      assert.equal(sheet.frames.get(`${name}#${turn}`), undefined, `${name}#${turn} nie istnieje`);
    }
    // Wysokość arkusza to najwyższa klatka — logo obrócone byłoby wyższe niż szerokie.
    const { w, h } = bitmapSize(BITMAPS[name]);
    assert.ok(sheet.canvas.height >= h, 'arkusz mieści nieobróconą bitmapę');
    assert.ok(sheet.canvas.height < w, 'i nie urósł do jej obróconej wysokości');
  }
});

test('sheet.draw normalizuje quarterTurns jak rotateBitmap', () => {
  function createStubCanvas(w, h) {
    return { width: w, height: h, getContext: () => ({ fillStyle: undefined, fillRect: () => {}, drawImage: () => {} }) };
  }
  const sheet = buildSpriteSheet(createStubCanvas);

  // Verify frame resolution for different quarterTurns values
  const name = 'player-0-a';
  const frame0 = sheet.frames.get(`${name}#0`);
  const frame1 = sheet.frames.get(`${name}#1`);
  const frame3 = sheet.frames.get(`${name}#3`);

  // Collect drawImage calls
  const calls = [];
  const recordingCtx = {
    fillStyle: undefined,
    fillRect: () => {},
    drawImage: (...args) => calls.push(args),
  };

  // draw with turns=0
  calls.length = 0;
  sheet.draw(recordingCtx, name, 10, 20, 0);
  assert.equal(calls.length, 1, 'one drawImage call for turns=0');
  assert.deepEqual(calls[0].slice(1, 5), [frame0.x, frame0.y, frame0.w, frame0.h], 'turns=0 uses frame#0');

  // draw with turns=4 should use frame#0 (cycles back)
  calls.length = 0;
  sheet.draw(recordingCtx, name, 10, 20, 4);
  assert.equal(calls.length, 1, 'one drawImage call for turns=4');
  assert.deepEqual(calls[0].slice(1, 5), [frame0.x, frame0.y, frame0.w, frame0.h], 'turns=4 cycles to frame#0');

  // draw with turns=1
  calls.length = 0;
  sheet.draw(recordingCtx, name, 10, 20, 1);
  assert.deepEqual(calls[0].slice(1, 5), [frame1.x, frame1.y, frame1.w, frame1.h], 'turns=1 uses frame#1');

  // draw with turns=-1 should use frame#3 (equiv to turns=3)
  calls.length = 0;
  sheet.draw(recordingCtx, name, 10, 20, -1);
  assert.deepEqual(calls[0].slice(1, 5), [frame3.x, frame3.y, frame3.w, frame3.h], 'turns=-1 equiv to turns=3');
});

test('sheet.draw rzuca "nieznany sprite" dla złej nazwy', () => {
  function createStubCanvas(w, h) {
    return { width: w, height: h, getContext: () => ({ fillStyle: undefined, fillRect: () => {}, drawImage: () => {} }) };
  }
  const sheet = buildSpriteSheet(createStubCanvas);
  const stubCtx = { fillStyle: undefined, fillRect: () => {}, drawImage: () => {} };
  assert.throws(
    () => sheet.draw(stubCtx, 'bogus-sprite-name', 0, 0),
    /nieznany sprite: bogus-sprite-name/,
    'should throw with sprite name in error'
  );
});

test('sheet.text rysuje tekst i przesuwa kursor o 8+spacing na znak', () => {
  function createStubCanvas(w, h) {
    return { width: w, height: h, getContext: () => ({ fillStyle: undefined, fillRect: () => {}, drawImage: () => {} }) };
  }
  const sheet = buildSpriteSheet(createStubCanvas);
  const calls = [];
  const recordingCtx = {
    fillStyle: undefined,
    fillRect: () => {},
    drawImage: (...args) => calls.push({ dx: args[5], dy: args[6] }),
  };

  // Domyślnie spacing=0: kafle stykają się jak w oryginale (siatka 8px NES).
  sheet.text(recordingCtx, 'HI', 10, 20);
  assert.equal(calls.length, 2, 'should draw 2 glyphs for "HI"');
  assert.equal(calls[0].dx, 10, 'first char (H) at dx=10');
  assert.equal(calls[1].dx, 18, 'second char (I) at dx=18 (10+8)');

  // Spacja nie rysuje glifu, ale przesuwa kursor o tyle samo co znak.
  calls.length = 0;
  sheet.text(recordingCtx, 'A B', 5, 15);
  assert.equal(calls.length, 2, 'space should not create a draw call');
  assert.equal(calls[0].dx, 5, 'A at dx=5');
  assert.equal(calls[1].dx, 21, 'B at dx=21 (5 + 8 za A + 8 za spację)');

  // Opcjonalny odstęp dodatkowy przekazywany w obiekcie opcji.
  calls.length = 0;
  sheet.text(recordingCtx, 'XY', 0, 0, { spacing: 2 });
  assert.equal(calls.length, 2, 'should draw 2 glyphs');
  assert.equal(calls[0].dx, 0, 'X at dx=0');
  assert.equal(calls[1].dx, 10, 'Y at dx=10 (0+8+2)');
});

test('sheet.text rysuje wybranym kolorem czcionki', () => {
  const stub = (w, h) => ({
    width: w,
    height: h,
    getContext: () => ({ fillStyle: undefined, fillRect: () => {}, drawImage: () => {} }),
  });
  const sheet = buildSpriteSheet(stub);
  const calls = [];
  const ctx = { drawImage: (...args) => calls.push({ sx: args[1] }) };
  sheet.text(ctx, 'A', 0, 0);
  sheet.text(ctx, 'A', 0, 0, { color: 'red' });
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].sx, calls[1].sx, 'wariant czerwony to inna klatka arkusza');
  assert.equal(calls[0].sx, sheet.frames.get('glyph-white-A#0').x);
  assert.equal(calls[1].sx, sheet.frames.get('glyph-red-A#0').x);
});

test('sprite kierunkowy dostaje jawne klatki zamiast obrotów', () => {
  const stub = (w, h) => ({ width: w, height: h, getContext: () => ({ fillStyle: 0, fillRect: () => {}, drawImage: () => {} }) });
  const name = Object.keys(DIRECTIONAL)[0];
  assert.ok(name, 'rejestr DIRECTIONAL nie może być pusty');
  const variants = DIRECTIONAL[name];
  assert.equal(variants.length, 4, `${name}: cztery kierunki`);
  const sheet = buildSpriteSheet(stub);
  for (let turn = 0; turn < 4; turn += 1) {
    const frame = sheet.frames.get(`${name}#${turn}`);
    assert.deepEqual({ w: frame.w, h: frame.h }, bitmapSize(variants[turn]), `${name}#${turn}`);
  }
});

test('drawBitmap rysuje fillRect dla każdego nieprzezroczystego piksela', () => {
  const calls = [];
  const stubCtx = {
    fillStyle: undefined,
    fillRect: (...args) => calls.push(args),
  };

  // Small test bitmap: 2x2 with some transparent pixels
  const testBitmap = ['1.', '.2'];
  drawBitmap(stubCtx, testBitmap, 0, 0);

  // Should have 2 fillRect calls (for '1' at (0,0) and '2' at (1,1))
  assert.equal(calls.length, 2, 'should draw 2 pixels (transparent . should be skipped)');

  // First call: pixel at (0,0) — fillRect(0, 0, 1, 1)
  assert.deepEqual(calls[0], [0, 0, 1, 1], 'first pixel at (0,0)');

  // Second call: pixel at (1,1) — fillRect(1, 1, 1, 1)
  assert.deepEqual(calls[1], [1, 1, 1, 1], 'second pixel at (1,1)');

  // Test that fillStyle is set correctly
  const styleLog = [];
  const styleCtx = {
    fillStyle: undefined,
    set fillStyle(val) { styleLog.push(val); },
    get fillStyle() { return styleLog[styleLog.length - 1]; },
    fillRect: () => {},
  };
  drawBitmap(styleCtx, ['0'], 0, 0);
  assert.equal(styleLog.length, 1, 'fillStyle should be set once');
  assert.equal(styleLog[0], PALETTE[0], 'fillStyle should be palette[0]');
});
