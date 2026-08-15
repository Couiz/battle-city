import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshotBuffer } from '../js/net/interpolation.js';

/** Migawka w kształcie, jaki oddaje `NetCodec.decodeSnapshot` — już w pikselach. */
function snapshotAt(tick, x, extra = {}) {
  return {
    tick,
    dynamic: {
      tanks: [{ id: 2, x, y: 10, kind: 1, dir: 0, moving: true }],
      bullets: [],
      powerups: [],
      ...extra,
    },
  };
}

const bullet = (x, over = {}) => ({
  x, y: 0, dir: 1, power: 1, enemy: false, ownerId: 7, ...over,
});

test('sample bierze stan 100 ms w przeszłości i interpoluje po id', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push({ tick: 10, dynamic: { tanks: [{ id: 2, x: 0, y: 10 }], bullets: [], powerups: [] } }, 1000);
  buffer.push({ tick: 12, dynamic: { tanks: [{ id: 2, x: 20, y: 10 }], bullets: [], powerups: [] } }, 1100);
  assert.deepEqual(buffer.sample(1150).tanks[0], { id: 2, x: 10, y: 10 });
});

test('brak prawej próbki zatrzymuje ostatnią pozycję bez ekstrapolacji', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push(snapshotAt(20, 5), 1000);
  assert.equal(buffer.sample(1300).tanks[0].x, 5);
});

test('spóźniona starsza migawka nie cofa kolejności', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push(snapshotAt(12, 12), 1100);
  buffer.push(snapshotAt(10, 10), 1200);
  assert.equal(buffer.sample(1300).tick, 12);
  assert.equal(buffer.sample(1300).tanks[0].x, 12);
});

test('powtórzona migawka nie trafia dwa razy do bufora', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push(snapshotAt(10, 0), 1000);
  buffer.push(snapshotAt(10, 99), 1100);
  buffer.push(snapshotAt(12, 20), 1100);
  // Gdyby duplikat wszedł, lewą próbką byłby jego x = 99.
  assert.equal(buffer.sample(1150).tanks[0].x, 10);
});

test('pusty bufor nie próbkuje niczego', () => {
  const buffer = createSnapshotBuffer();
  assert.equal(buffer.sample(1000), null);
});

test('latest oddaje najnowszą migawkę z czasem odbioru, bez opóźnienia', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  assert.equal(buffer.latest(), null);
  buffer.push(snapshotAt(10, 5), 1000);
  buffer.push(snapshotAt(12, 25), 1100);
  // Próbka do rysowania obcych wciąż jest opóźniona, ale `latest` widzi już
  // stan z ticku 12 — z niego czyta się własne pociski, a czas odbioru
  // pozwala je dosunąć o wiek migawki.
  assert.equal(buffer.latest().snapshot.tick, 12);
  assert.equal(buffer.latest().snapshot.dynamic.tanks[0].x, 25);
  assert.equal(buffer.latest().receivedAtMs, 1100);
  buffer.clear();
  assert.equal(buffer.latest(), null);
});

test('próbka sprzed pierwszej migawki nie ekstrapoluje w tył', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push(snapshotAt(10, 5), 1000);
  buffer.push(snapshotAt(12, 25), 1100);
  assert.equal(buffer.sample(1050).tanks[0].x, 5);
});

test('dwie migawki z tej samej milisekundy nie dają NaN', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push(snapshotAt(10, 0), 1000);
  buffer.push(snapshotAt(12, 20), 1100);
  buffer.push(snapshotAt(14, 40), 1100);
  for (const now of [1150, 1200, 1250]) {
    assert.ok(Number.isFinite(buffer.sample(now).tanks[0].x), `sample(${now})`);
  }
  assert.equal(buffer.sample(1200).tanks[0].x, 20);
});

test('bufor trzyma najwyżej maxSnapshots migawek i gubi najstarsze', () => {
  const buffer = createSnapshotBuffer({ delayMs: 0, maxSnapshots: 2 });
  buffer.push(snapshotAt(10, 10), 1000);
  buffer.push(snapshotAt(12, 20), 1100);
  buffer.push(snapshotAt(14, 30), 1200);
  // Najstarsza wypadła: dla celu 1000 lewą granicą jest już tick 12.
  assert.equal(buffer.sample(1000).tanks[0].x, 20);
});

test('pociski tego samego właściciela i kierunku łączą się w pary po odległości', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push({
    tick: 10,
    dynamic: { tanks: [], powerups: [], bullets: [bullet(0), bullet(100)] },
  }, 1000);
  buffer.push({
    tick: 12,
    dynamic: { tanks: [], powerups: [], bullets: [bullet(20), bullet(120)] },
  }, 1100);
  assert.deepEqual(buffer.sample(1150).bullets.map((item) => item.x), [10, 110]);
});

test('pocisk bez pary po prawej zostaje na ostatniej pozycji', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push({ tick: 10, dynamic: { tanks: [], powerups: [], bullets: [bullet(0)] } }, 1000);
  buffer.push({ tick: 12, dynamic: { tanks: [], powerups: [], bullets: [] } }, 1100);
  assert.deepEqual(buffer.sample(1150).bullets.map((item) => item.x), [0]);
});

test('pocisk innego kierunku nie jest parowany', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push({ tick: 10, dynamic: { tanks: [], powerups: [], bullets: [bullet(0, { dir: 1 })] } }, 1000);
  buffer.push({ tick: 12, dynamic: { tanks: [], powerups: [], bullets: [bullet(20, { dir: 3 })] } }, 1100);
  assert.deepEqual(buffer.sample(1150).bullets.map((item) => item.x), [0]);
});

test('bonusy nie są interpolowane między różnymi polami', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  const powerup = { kind: 3, x: 32, y: 32 };
  buffer.push({ tick: 10, dynamic: { tanks: [], bullets: [], powerups: [powerup] } }, 1000);
  buffer.push({ tick: 12, dynamic: { tanks: [], bullets: [], powerups: [{ kind: 3, x: 64, y: 64 }] } }, 1100);
  assert.deepEqual(buffer.sample(1150).powerups, [powerup]);
});

test('nowy czołg bez lewej próbki pojawia się dopiero z prawej', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push({ tick: 10, dynamic: { tanks: [{ id: 2, x: 0, y: 0 }], bullets: [], powerups: [] } }, 1000);
  buffer.push({
    tick: 12,
    dynamic: { tanks: [{ id: 2, x: 20, y: 0 }, { id: 3, x: 50, y: 0 }], bullets: [], powerups: [] },
  }, 1100);
  assert.deepEqual(buffer.sample(1150).tanks.map((item) => item.id), [2]);
});

test('próbka nie wydaje referencji do wnętrza bufora', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push(snapshotAt(10, 5), 1000);
  const frozen = buffer.sample(1300);
  frozen.tanks[0].x = 999;
  assert.equal(buffer.sample(1300).tanks[0].x, 5);

  // Także element bez pary po prawej stronie wychodzi jako kopia.
  buffer.push({ tick: 12, dynamic: { tanks: [], bullets: [], powerups: [] } }, 1100);
  const blended = buffer.sample(1150);
  assert.equal(blended.tanks.length, 1);
  blended.tanks[0].x = 999;
  assert.equal(buffer.sample(1150).tanks[0].x, 5);
});

test('clear zeruje bufor', () => {
  const buffer = createSnapshotBuffer({ delayMs: 100 });
  buffer.push(snapshotAt(10, 5), 1000);
  buffer.clear();
  assert.equal(buffer.sample(1300), null);
  // Po wyczyszczeniu wraca nawet starszy tick — kolejność liczy się w obrębie strumienia.
  buffer.push(snapshotAt(4, 7), 1400);
  assert.equal(buffer.sample(1600).tick, 4);
});
