import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshotBuffer } from '../js/net/interpolation.js';

const snap = (tick, tanks = [], bullets = []) => ({ tick, dynamic: { tanks, bullets, powerups: [] } });

test('nierówne nadejście migawek nie zmienia tempa ruchu zapisanego w tickach serwera', () => {
  const b = createSnapshotBuffer();
  const arrivals = [100, 145, 160, 211, 232, 278, 295];
  let next = 0;
  const positions = [];
  for (let frame = 0; frame <= 17; frame++) {
    const now = 100 + frame * 1000 / 60;
    while (next < arrivals.length && arrivals[next] <= now + 1e-7) {
      b.push(snap(next * 2, [{ id: 2, x: next * 1.5, y: 0 }]), arrivals[next]);
      next++;
    }
    if (frame >= 3 && frame <= 12) positions.push(b.sample(now).tanks[0].x);
  }
  positions.forEach((x, i) => assert.ok(Math.abs(x - (i + 1) * 0.75) < 1e-8,
    `klatka ${i}: ${x}, oczekiwano ${(i + 1) * 0.75}`));
});

test('ticki serwera zachowują odstęp także przez wrap i wspólny czas odbioru', () => {
  const b = createSnapshotBuffer();
  b.push(snap(0xfffffffe, [{ id: 2, x: 0, y: 0 }]), 100);
  b.push(snap(0, [{ id: 2, x: 1.5, y: 0 }]), 140);
  b.push(snap(2, [{ id: 2, x: 3, y: 0 }]), 140);
  assert.ok(Math.abs(b.sample(175).tanks[0].x - 1.875) < 1e-8);
  assert.equal(b.sample(10000).tanks[0].x, 3, 'brak ekstrapolacji po końcu danych');
  b.clear();
  b.push(snap(0, [{ id: 2, x: 50, y: 0 }]), 10000);
  assert.equal(b.sample(10001).tanks[0].x, 50);
});

test('po długiej przerwie odbudowuje bufor bez cofania wcześniejszych próbek', () => {
  const b = createSnapshotBuffer();
  b.push(snap(0, [{ id: 2, x: 0, y: 0 }]), 100);
  b.push(snap(2, [{ id: 2, x: 1.5, y: 0 }]), 400);
  const first = b.sample(400).tanks[0].x;
  assert.ok(first >= 0 && first <= 1.5);
  b.push(snap(4, [{ id: 2, x: 3, y: 0 }]), 1000 / 30 + 400);
  assert.equal(b.sample(400).tanks[0].x, first, 'nowa próbka nie przepisuje przeszłości');
  assert.ok(Math.abs(b.sample(450).tanks[0].x - 2.25) < 1e-8, 'znów interpoluje, nie przeskakuje od razu do najnowszej');
});
test('pakiety odebrane razem po zastoju nie zostawiają dodatkowego opóźnienia', () => {
  for (const [batchAt, lastQueuedTick] of [[8 * 1000 / 60, 8], [170, 10]]) {
    const b = createSnapshotBuffer();
    const push = (tick, time) => b.push(snap(tick, [{ id: 2, x: tick, y: 0 }]), time);
    push(0, 0);
    push(2, 8 * 1000 / 60);
    const beforeBatch = b.sample(8 * 1000 / 60).tanks[0].x;
    for (let tick = 4; tick <= lastQueuedTick; tick += 2) push(tick, batchAt);
    assert.equal(b.sample(8 * 1000 / 60).tanks[0].x, beforeBatch,
      'pakiety nie przepisują już pokazanej pozycji');
    for (let tick = lastQueuedTick + 2; tick <= 60; tick += 2) push(tick, tick * 1000 / 60);
    assert.ok(Math.abs(b.sample(1000).tanks[0].x - 58) < 1e-8,
      'po powrocie pozostaje tylko jedna migawka opóźnienia');
  }
});
test('opóźnienie 100 ms interpoluje po ID mimo zmiany kolejności', () => {
  const b = createSnapshotBuffer({ delayMs: 100 });
  b.push(snap(10, [{ id: 2, x: 0, y: 10 }, { id: 3, x: 30, y: 0 }]), 1000);
  b.push(snap(16, [{ id: 3, x: 40, y: 0 }, { id: 2, x: 20, y: 10 }]), 1100);
  assert.deepEqual(b.sample(1150).tanks, [{ id: 2, x: 10, y: 10 }, { id: 3, x: 35, y: 0 }]);
});
test('brzegi zatrzymują pozycję, spawn i zniknięcie następują na granicy próbki', () => {
  const b = createSnapshotBuffer({ delayMs: 100 });
  assert.equal(b.sample(0), null);
  b.push(snap(1, [{ id: 1, x: 5, y: 0 }]), 100);
  b.push(snap(7, [{ id: 2, x: 90, y: 0 }]), 200);
  assert.equal(b.sample(0).tanks[0].x, 5);
  assert.equal(b.sample(250).tanks[0].id, 1);
  assert.equal(b.sample(300).tanks[0].id, 2);
  assert.equal(b.sample(500).tanks[0].x, 90);
});
test('stare, duplikaty i półzakres u32 są odrzucane także przez zawinięcie', () => {
  const b = createSnapshotBuffer();
  assert.equal(b.push(snap(0xfffffffe), 100), true);
  assert.equal(b.push(snap(0xffffffff), 110), true);
  assert.equal(b.push(snap(0), 120), true);
  for (const tick of [0xffffffff, 0, 0x80000000]) assert.equal(b.push(snap(tick), 150), false);
  assert.equal(b.sample(500).tick, 0);
});
test('bufor ogranicza pamięć, kopiuje dane i clear otwiera nową oś ticków', () => {
  const b = createSnapshotBuffer({ maxSnapshots: 2 });
  const input = snap(1, [{ id: 1, x: 1, y: 0 }]);
  b.push(input, 100);
  input.dynamic.tanks[0].x = 99;
  assert.equal(b.sample(100).tanks[0].x, 1);
  b.push(snap(2, [{ id: 1, x: 2, y: 0 }]), 200);
  b.push(snap(3, [{ id: 1, x: 3, y: 0 }]), 300);
  const view = b.sample(0);
  assert.equal(view.tanks[0].x, 2);
  view.tanks[0].x = 99;
  assert.equal(b.sample(0).tanks[0].x, 2);
  b.clear();
  assert.equal(b.sample(500), null);
  assert.equal(b.push(snap(0), 500), true);
});
test('pociski dopasowuje jeden do jednego po właścicielu, kierunku i najbliższej pozycji', () => {
  const b = createSnapshotBuffer({ delayMs: 100 });
  const bullet = (x, ownerId = 1, dir = 1) => ({ x, y: 0, ownerId, dir, enemy: false, power: 0 });
  b.push(snap(1, [], [bullet(0), bullet(20), bullet(50, 2)]), 100);
  b.push(snap(7, [], [bullet(30), bullet(10), bullet(90, 2, 3)]), 200);
  assert.deepEqual(b.sample(250).bullets.map(v => v.x), [5, 25, 50]);
});
test('równe czasy odbioru nie dają NaN a nieprawidłowe limity są odrzucane', () => {
  const b = createSnapshotBuffer();
  b.push(snap(1, [{ id: 1, x: 0, y: 0 }]), 100);
  b.push(snap(2, [{ id: 1, x: 20, y: 0 }]), 100);
  assert.equal(b.sample(200).tanks[0].x, 20);
  for (const maxSnapshots of [0, -1, Infinity, 1.5]) assert.throws(() => createSnapshotBuffer({ maxSnapshots }), RangeError);
});
