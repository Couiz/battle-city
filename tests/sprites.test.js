import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PALETTE, BITMAPS, rotateBitmap, bitmapSize } from '../js/sprites.js';

const REQUIRED = [
  'tile-brick', 'tile-steel', 'tile-water-0', 'tile-water-1', 'tile-forest', 'tile-ice',
  'eagle', 'eagle-dead', 'bullet', 'shield-0', 'shield-1', 'hud-enemy',
  ...[0, 1, 2, 3].flatMap((t) => [`player-${t}-a`, `player-${t}-b`]),
  ...['basic', 'fast', 'power', 'armor'].flatMap((k) => [`enemy-${k}-a`, `enemy-${k}-b`]),
  ...['star', 'grenade', 'helmet', 'clock', 'shovel', 'tank'].map((p) => `powerup-${p}`),
  'boom-0', 'boom-1', 'boom-2', 'bigboom-0', 'bigboom-1',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('').map((c) => `glyph-${c}`),
  'glyph--',
];

const EXPECTED_SIZE = {
  tile: { w: 8, h: 8 }, tank: { w: 16, h: 16 }, bullet: { w: 4, h: 4 },
  glyph: { w: 5, h: 7 }, big: { w: 32, h: 32 },
};

test('wszystkie wymagane sprite\'y są zdefiniowane', () => {
  const missing = REQUIRED.filter((name) => !BITMAPS[name]);
  assert.deepEqual(missing, [], `brakujące sprite'y: ${missing.join(', ')}`);
});

test('każda bitmapa jest prostokątna i używa wyłącznie indeksów palety', () => {
  const allowed = new Set(['.', ...PALETTE.map((_, i) => i.toString(36))]);
  for (const [name, bitmap] of Object.entries(BITMAPS)) {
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
  for (const name of REQUIRED.filter((n) => n.startsWith('player-') || n.startsWith('enemy-'))) {
    check(name, EXPECTED_SIZE.tank);
  }
  check('bullet', EXPECTED_SIZE.bullet);
  check('bigboom-0', EXPECTED_SIZE.big);
  for (const name of REQUIRED.filter((n) => n.startsWith('glyph-'))) check(name, EXPECTED_SIZE.glyph);
});

test('paleta ma unikalne kolory w zapisie szesnastkowym', () => {
  assert.ok(PALETTE.length >= 8);
  for (const color of PALETTE) assert.match(color, /^#[0-9a-f]{6}$/);
  assert.equal(new Set(PALETTE).size, PALETTE.length);
});

test('rotateBitmap obraca zgodnie z ruchem wskazówek zegara i wraca po czterech obrotach', () => {
  const bitmap = ['12', '34'];
  assert.deepEqual(rotateBitmap(bitmap, 1), ['31', '42']);
  assert.deepEqual(rotateBitmap(bitmap, 2), ['43', '21']);
  assert.deepEqual(rotateBitmap(bitmap, 4), bitmap);
  assert.deepEqual(rotateBitmap(BITMAPS.bullet, 4), BITMAPS.bullet);
});

test('obrót zachowuje wymiary sprite\'ów kwadratowych', () => {
  for (const name of ['player-0-a', 'bullet', 'shield-0']) {
    assert.deepEqual(bitmapSize(rotateBitmap(BITMAPS[name], 1)), bitmapSize(BITMAPS[name]), name);
  }
});
