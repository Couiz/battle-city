import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCore } from './helpers/wasm.mjs';
import { createCodec, ProtocolError } from '../js/net/codec.js';

before(loadCore);

function hexBytes(value) {
  return Uint8Array.from(value.match(/../g), (pair) => Number.parseInt(pair, 16));
}

function fixtureBytes(name) {
  return hexBytes(readFileSync(new URL(`./fixtures/net/${name}`, import.meta.url), 'utf8').trim());
}

test('hello koduje ramkę u16 i opcjonalny token ręcznym protokołem', () => {
  const codec = createCodec();
  const withoutToken = codec.hello(null);
  assert.deepEqual([...withoutToken], [0, 3, 0x10, 1, 0]);

  const token = Uint8Array.from({ length: 16 }, (_, index) => index);
  assert.deepEqual(
    [...codec.hello(token)],
    [0, 19, 0x10, 1, 1, ...token],
  );
  codec.free();
});

test('komendy pokoju i ping pochodzą z kodeka Rust', () => {
  const codec = createCodec();
  assert.equal(codec.protocolVersion, 1);
  assert.deepEqual([...codec.createRoom(34)], [0, 2, 0x11, 34]);
  assert.deepEqual([...codec.joinRoom('K7XM')], [0, 5, 0x12, 75, 55, 88, 77]);
  assert.deepEqual([...codec.setStage(4)], [0, 2, 0x13, 4]);
  assert.deepEqual([...codec.start()], [0, 1, 0x14]);
  assert.deepEqual([...codec.togglePause()], [0, 1, 0x15]);
  assert.deepEqual([...codec.continueSolo()], [0, 1, 0x16]);
  assert.deepEqual([...codec.leave()], [0, 1, 0x17]);
  assert.deepEqual([...codec.ping(0xDEADBEEF)], [0, 5, 0x18, 0xDE, 0xAD, 0xBE, 0xEF]);
  codec.free();
});

test('wejście mieści trzy ticki w najwyżej 16 bajtach', () => {
  const codec = createCodec();
  const bytes = codec.input(100, [1, 0, -1], [1, 0, 0]);
  assert.ok(bytes.length <= 16);
  assert.equal(bytes[0], 0x01);
  codec.free();
});

test('adapter odrzuca wartości, które wiązania WASM mogłyby po cichu zawinąć', () => {
  const codec = createCodec();
  const invalidCalls = [
    () => codec.hello([...Array(15).fill(0)]),
    () => codec.hello([...Array(15).fill(0), 256]),
    () => codec.createRoom(256),
    () => codec.setStage(-1),
    () => codec.joinRoom('ŻABC'),
    () => codec.ping(2 ** 32),
    () => codec.input(-1, [0, 0, 0], [0, 0, 0]),
    () => codec.input(1, [0, 4, -1], [0, 0, 0]),
    () => codec.input(1, [0, 0, -1], [0, 2, 0]),
    () => codec.input(1, [0, 0], [0, 0, 0]),
    () => codec.pushReliable([256]),
    () => codec.decodeSnapshot([-1]),
  ];
  for (const invoke of invalidCalls) {
    assert.throws(invoke, ProtocolError);
  }
  codec.free();
});

test('reader składa dwie ramki przecięte po samym nagłówku', () => {
  const codec = createCodec();
  // Dwie legalne ramki serwera: S_EAGLE i S_GAME_OVER.
  const joined = Uint8Array.of(0, 1, 0x88, 0, 1, 0x8B);
  assert.deepEqual(codec.pushReliable(joined.subarray(0, 2)), []);
  const messages = codec.pushReliable(joined.subarray(2));
  assert.deepEqual(messages, [{ type: 'eagle' }, { type: 'gameOver' }]);
  codec.free();
});

test('wiadomości welcome i pong zachowują wszystkie pola i camelCase', () => {
  const codec = createCodec();
  const token = Array.from({ length: 16 }, (_, index) => index);
  const bytes = Uint8Array.of(
    0, 19, 0x80, 1, ...token, 1,
    0, 5, 0x8E, 0xDE, 0xAD, 0xBE, 0xEF,
  );
  assert.deepEqual(codec.pushReliable(bytes), [
    { type: 'welcome', version: 1, token: Uint8Array.from(token), slot: 1 },
    { type: 'pong', nonce: 0xDEADBEEF },
  ]);
  codec.free();
});

test('pełny stan zachowuje wszystkie pola gracza i renderera', () => {
  const codec = createCodec();
  const fixture = hexBytes(
    '02d1840102030407010203' + '00'.repeat(673)
    + '4134858b8240c04100846fbbc0000c033ff08a2468090019013d19d04e00bc0b891a0140018050',
  );
  const [message] = codec.pushReliable(fixture);
  const cells = new Uint8Array(676);
  cells.set([1, 2, 3]);
  assert.deepEqual(message, {
    type: 'full',
    tick: 0x01020304,
    stageIndex: 7,
    cells,
    eagleAlive: false,
    freezeMs: 1234,
    shovelMs: 5678,
    pendingPowerup: true,
    spawnedCount: 9,
    remainingKinds: [1, 4, 2],
    stats: [{
      slot: 1,
      tankId: 0xBEEF,
      score: 12_300,
      lives: -1,
      tier: 3,
      connected: false,
    }],
    dynamic: {
      tanks: [{
        id: 0x1234,
        x: 64,
        y: 192,
        kind: 4,
        dir: 3,
        moving: true,
        tier: 2,
        armorHits: 4,
        slideDir: 1,
        slideTicks: 9,
        shielded: true,
        frozen: true,
        blinking: false,
        flashing: true,
      }],
      bullets: [{
        x: 70,
        y: 180,
        dir: 2,
        power: 3,
        enemy: true,
        ownerId: 0x1234,
      }],
      powerups: [{ x: 32, y: 40, kind: 5 }],
    },
  });
  codec.free();
});

test('pozostałe wiadomości reliable mają kompletne kształty camelCase', () => {
  const codec = createCodec();
  const fixture = hexBytes(
    '0008814b37584d05010200038201000003820101000382010200038201030003820104'
    + '000683051020304000088500020000102a32000686c02800300000228701020304020001beef0300000048007010000026'
    + '00300807d00e8011000c080c2c000a8911beef0000300cffc000158a051120000400000190c0004000'
    + '0064000000960000028c8100028d07',
  );
  assert.deepEqual(codec.pushReliable(fixture), [
    { type: 'room', code: 'K7XM', stageIndex: 5, slot: 1, peers: 2 },
    { type: 'peer', slot: 1, event: 'joined' },
    { type: 'peer', slot: 1, event: 'left' },
    { type: 'peer', slot: 1, event: 'disconnected' },
    { type: 'peer', slot: 1, event: 'reconnected' },
    { type: 'peer', slot: 1, event: 'gone' },
    { type: 'stageStart', stageIndex: 5, tick: 0x10203040 },
    { type: 'terrain', changes: [{ index: 0, tile: 1 }, { index: 675, tile: 2 }] },
    { type: 'powerup', spawned: true, kind: 4, x: 32, y: 40 },
    {
      type: 'fx',
      tick: 0x01020304,
      shooterIds: [1, 0xbeef],
      effects: [
        { kind: 'boom', value: 0, x: 10, y: 20 },
        { kind: 'bigboom', value: 0, x: 30, y: 40 },
        { kind: 'score', value: 500, x: 50, y: 60 },
      ],
      sounds: ['hit-brick', 'hit-steel', 'game-over'],
    },
    {
      type: 'stats',
      stats: [{
        slot: 1,
        tankId: 0xBEEF,
        score: 12_300,
        lives: -1,
        tier: 3,
        connected: false,
      }],
    },
    {
      type: 'stageCleared',
      stageIndex: 5,
      rows: [{
        slot: 1,
        tally: [
          { kind: 0, count: 2, points: 200 },
          { kind: 3, count: 1, points: 400 },
        ],
        total: 600,
      }],
    },
    { type: 'pause', paused: true, bySlot: 1 },
    { type: 'error', code: 7 },
  ]);
  codec.free();
});

test('fixture StageCleared z pokoju zachowuje cztery rodzaje tally 0-3', () => {
  const codec = createCodec();
  assert.deepEqual(codec.pushReliable(fixtureBytes('stage-cleared-all-kinds.hex')), [{
    type: 'stageCleared',
    stageIndex: 0,
    rows: [
      {
        slot: 0,
        tally: [
          { kind: 0, count: 1, points: 100 },
          { kind: 1, count: 2, points: 400 },
          { kind: 2, count: 3, points: 900 },
          { kind: 3, count: 4, points: 1600 },
        ],
        total: 3000,
      },
      {
        slot: 1,
        tally: [
          { kind: 0, count: 5, points: 500 },
          { kind: 1, count: 6, points: 1200 },
          { kind: 2, count: 7, points: 2100 },
          { kind: 3, count: 8, points: 3200 },
        ],
        total: 7000,
      },
    ],
  }]);
  codec.free();
});

test('migawka zwraca licznik wrogów i obiekt dynamiczny', () => {
  const codec = createCodec();
  // DG_SNAPSHOT, tick 0x01020304, remainingEnemies=17 i puste liczniki.
  const snapshot = codec.decodeSnapshot(Uint8Array.of(0x02, 1, 2, 3, 4, 0x88, 0));
  assert.deepEqual(snapshot, {
    tick: 0x01020304,
    remainingEnemies: 17,
    dynamic: { tanks: [], bullets: [], powerups: [] },
  });
  codec.free();
});

test('zniekształcona migawka daje ProtocolError', () => {
  const codec = createCodec();
  assert.throws(
    () => codec.decodeSnapshot(Uint8Array.of(0x02)),
    (error) => error instanceof ProtocolError && /ramka urwana/.test(error.message),
  );
  codec.free();
});

test('Fx dekoduje golden tick skonsumowanego wejścia i shooterIds przez rzeczywisty WASM', () => {
  const codec = createCodec();
  assert.deepEqual(codec.pushReliable(Uint8Array.of(0, 13, 0x87, 0xff, 0xff, 0xff, 0xfe, 2, 0, 1, 0xbe, 0xef, 0, 1, 3)),
    [{ type: 'fx', tick: 0xfffffffe, shooterIds: [1, 0xbeef], effects: [], sounds: ['hit-steel'] }]);
  codec.free();
});
