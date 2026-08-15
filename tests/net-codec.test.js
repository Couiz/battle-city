import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore } from './helpers/wasm.mjs';
import { createCodec } from '../js/net/codec.js';

before(loadCore);

// Numer wersji jest wspólnym kontraktem serwera, WASM-a i klienta: podnosi się
// go w tych trzech miejscach naraz, bo inaczej stary serwer i nowy klient
// dogadują się handshakiem i dopiero migawki lecą do kosza.
test('kodek mówi wersją protokołu 2', () => {
  assert.equal(createCodec().protocolVersion, 2);
});

test('hello jest ramką u16 + ręcznie zakodowanym payloadem', () => {
  const codec = createCodec();
  const bytes = codec.hello(null);
  const payloadLength = (bytes[0] << 8) | bytes[1];
  assert.equal(payloadLength, bytes.length - 2);
  assert.equal(bytes[2], 0x10);
  assert.equal(bytes[3], codec.protocolVersion);
});

test('hello z tokenem 16 bajtów przechodzi, inna długość jest błędem', () => {
  const codec = createCodec();
  const token = Uint8Array.from({ length: 16 }, (_, i) => i);
  assert.equal(codec.hello(token).length, 2 + 3 + 16);
  assert.throws(() => codec.hello(Uint8Array.of(1, 2, 3)), /token ma mieć 16 bajtów/);
});

test('komendy pokoju ramkują własne tagi', () => {
  const codec = createCodec();
  for (const [bytes, tag] of [
    [codec.createRoom(4), 0x11],
    [codec.joinRoom('K7XM'), 0x12],
    [codec.setStage(7), 0x13],
    [codec.start(), 0x14],
    [codec.togglePause(), 0x15],
    [codec.continueSolo(), 0x16],
    [codec.leave(), 0x17],
  ]) {
    assert.equal((bytes[0] << 8) | bytes[1], bytes.length - 2);
    assert.equal(bytes[2], tag);
  }
  assert.throws(() => codec.joinRoom('ABC'), /kod pokoju ma mieć 4 znaki/);
});

test('wejście mieści trzy ticki w najwyżej 16 bajtach', () => {
  const codec = createCodec();
  const bytes = codec.input(100, [1, 0, -1], [1, 0, 0]);
  assert.ok(bytes.length <= 16);
  assert.equal(bytes[0], 0x01);
});

test('wejście spoza trzech ramek jest odrzucane', () => {
  const codec = createCodec();
  assert.throws(() => codec.input(1, [0, 0], [0, 0, 0]), /wejście wymaga trzech ramek/);
  assert.throws(() => codec.input(1, [0, 0, 0], [0, 0]), /wejście wymaga trzech ramek/);
  assert.throws(() => codec.input(1, [4, 0, 0], [0, 0, 0]), /kierunek spoza zakresu 0..3/);
});

test('reader składa dwie ramki przecięte w dowolnym miejscu', () => {
  // Dwie legalne ramki serwera: S_EAGLE i S_GAME_OVER.
  const joined = Uint8Array.of(0, 1, 0x88, 0, 1, 0x8B);
  for (let cut = 0; cut <= joined.length; cut += 1) {
    const codec = createCodec();
    const messages = [
      ...codec.pushReliable(joined.subarray(0, cut)),
      ...codec.pushReliable(joined.subarray(cut)),
    ];
    assert.deepEqual(
      messages.map((m) => m.type),
      ['eagle', 'gameOver'],
      `cięcie po ${cut} bajtach`,
    );
  }
});

test('ramka bez ładunku nie daje jeszcze wiadomości', () => {
  const codec = createCodec();
  const joined = Uint8Array.of(0, 1, 0x88, 0, 1, 0x8B);
  assert.deepEqual(codec.pushReliable(joined.subarray(0, 2)), []);
  const messages = codec.pushReliable(joined.subarray(2));
  assert.equal(messages.length, 2);
  assert.deepEqual(messages.map((m) => m.type), ['eagle', 'gameOver']);
});

test('ramka ponad limitem protokołu daje ProtocolError', () => {
  const codec = createCodec();
  assert.throws(() => codec.pushReliable(Uint8Array.of(0xFF, 0xFF)), /długość ramki/);
});

test('nieznany tag wiadomości serwera daje ProtocolError', () => {
  const codec = createCodec();
  assert.throws(() => codec.pushReliable(Uint8Array.of(0, 1, 0x7F)), /nieznany tag 0x7F/);
});

// Ramki serwera zapisane bajt po bajcie: JS nie ma kodera, więc wzorce
// pochodzą z bitowego układu opisanego w `crates/tank-core/src/proto`.
const SERVER_FRAMES = Uint8Array.of(
  // S_WELCOME: wersja 2, token bajt = 7 * indeks, slot 1
  0x00, 0x13, 0x80, 0x02, 0x00, 0x07, 0x0E, 0x15, 0x1C, 0x23, 0x2A, 0x31,
  0x38, 0x3F, 0x46, 0x4D, 0x54, 0x5B, 0x62, 0x69, 0x01,
  // S_ROOM: kod K7XM, stage 5, slot 0, 2 graczy
  0x00, 0x08, 0x81, 0x4B, 0x37, 0x58, 0x4D, 0x05, 0x00, 0x02,
  // S_PEER: slot 1, zdarzenie 4 (Gone)
  0x00, 0x03, 0x82, 0x01, 0x04,
  // S_STAGE_START: stage 5, tick 9001
  0x00, 0x06, 0x83, 0x05, 0x00, 0x00, 0x23, 0x29,
  // S_TERRAIN: (9 -> 2), (675 -> 0)
  0x00, 0x08, 0x85, 0x00, 0x02, 0x00, 0x09, 0x20, 0x2A, 0x30,
  // S_POWERUP: pojawienie, rodzaj 5, kwantowane (64, 80)
  0x00, 0x06, 0x86, 0xD0, 0x48, 0x00, 0x58, 0x00,
  // S_FX: score 500 w (100, 200), bigboom w (16, 32), dźwięki 1 i 4
  0x00, 0x12, 0x87, 0x02, 0x80, 0x7D, 0x01, 0xB0, 0x03, 0x40, 0x10, 0x00,
  0x00, 0x18, 0x00, 0x28, 0x00, 0x20, 0x10, 0x40,
  // S_STATS: dwa sloty, drugi rozłączony z -1 życia
  0x00, 0x12, 0x89, 0x20, 0x00, 0x03, 0x00, 0x00, 0x04, 0xB0, 0x02, 0x62,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0xFE, 0x00,
  // S_STAGE_CLEARED: stage 5, jeden wiersz 7 x rodzaj 1 za 700
  0x00, 0x0E, 0x8A, 0x05, 0x10, 0x12, 0x00, 0x0E, 0x00, 0x00, 0x05, 0x78,
  0x00, 0x00, 0x05, 0x78,
  // S_PAUSE: pauza założona przez slot 1
  0x00, 0x02, 0x8C, 0x81,
  // S_ERROR: kod 7 (gra w toku)
  0x00, 0x02, 0x8D, 0x07,
);

test('każda wiadomość serwera wraca jako obiekt camelCase z polem type', () => {
  const codec = createCodec();
  assert.deepEqual(codec.pushReliable(SERVER_FRAMES), [
    {
      type: 'welcome',
      version: 2,
      token: Uint8Array.from({ length: 16 }, (_, i) => i * 7),
      slot: 1,
    },
    { type: 'room', code: 'K7XM', stageIndex: 5, slot: 0, peers: 2 },
    { type: 'peer', slot: 1, event: 'gone' },
    { type: 'stageStart', stageIndex: 5, tick: 9001 },
    { type: 'terrain', changes: [{ index: 9, tile: 2 }, { index: 675, tile: 0 }] },
    { type: 'powerup', spawned: true, kind: 5, x: 64, y: 80 },
    {
      type: 'fx',
      effects: [
        { kind: 'score', value: 500, x: 100, y: 200 },
        { kind: 'bigboom', value: 0, x: 16, y: 32 },
      ],
      sounds: ['shoot', 'explode-enemy'],
    },
    {
      type: 'stats',
      stats: [
        { slot: 0, tankId: 3, score: 1200, lives: 2, tier: 1, connected: true },
        { slot: 1, tankId: 0, score: 0, lives: -1, tier: 0, connected: false },
      ],
    },
    {
      type: 'stageCleared',
      stageIndex: 5,
      rows: [{ slot: 0, tally: [{ kind: 1, count: 7, points: 700 }], total: 700 }],
    },
    { type: 'pause', paused: true, bySlot: 1 },
    { type: 'error', code: 7 },
  ]);
});

test('migawka wraca jako {tick, remainingEnemies, dynamic} w pikselach', () => {
  const codec = createCodec();
  // tick 4242, 13 wrogów, jeden czołg, jeden pocisk, jeden bonus.
  const snapshot = codec.decodeSnapshot(Uint8Array.of(
    0x02, 0x00, 0x00, 0x10, 0x92, 0x68, 0x8A, 0x00, 0x0E, 0x0D, 0x10, 0x02,
    0x09, 0x28, 0xDC, 0x13, 0x80, 0x2F, 0x00, 0x40, 0x00, 0xE0, 0x50, 0x00,
    0x50, 0x0C,
  ));
  assert.deepEqual(snapshot, {
    tick: 4242,
    remainingEnemies: 13,
    dynamic: {
      tanks: [{
        id: 7,
        x: 96.5,
        y: 8.25,
        kind: 4,
        dir: 2,
        moving: true,
        tier: 0,
        armorHits: 3,
        shielded: false,
        frozen: true,
        blinking: true,
        flashing: true,
      }],
      bullets: [{ x: 70, y: 180, dir: 0, power: 1, enemy: false, ownerId: 7 }],
      powerups: [{ x: 32, y: 32, kind: 3 }],
    },
  });
});

test('zniekształcona migawka daje ProtocolError', () => {
  const codec = createCodec();
  assert.throws(() => codec.decodeSnapshot(Uint8Array.of(0x02)), /ramka urwana/);
});

test('błędy kodeka są instancjami ProtocolError', async () => {
  const { ProtocolError } = await import('../js/net/codec.js');
  const codec = createCodec();
  assert.throws(() => codec.decodeSnapshot(Uint8Array.of(0x02)), ProtocolError);
});
