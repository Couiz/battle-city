import test from 'node:test';
import assert from 'node:assert/strict';
import * as wasm from '../pkg/tank_core.js';
import { loadCore } from './helpers/wasm.mjs';
import { createPredictionController } from '../js/net/prediction.js';
import { createNetworkState } from '../js/net/state.js';
import { createSnapshotBuffer } from '../js/net/interpolation.js';

await loadCore();
const tank = { id: 1, kind: 0, x: 64, y: 64, dir: 1, moving: false, tier: 0,
  armorHits: 1, slideDir: 0, slideTicks: 0, shielded: false, frozen: false,
  blinking: false, flashing: false };
const dynamic = (bullets = []) => ({ tanks: [tank], bullets, powerups: [] });
const snap = (tick, bullets = []) => ({ tick, remainingEnemies: 1, dynamic: dynamic(bullets) });
function setup(t, tick = 0, player = tank) {
  const prediction = createPredictionController({ core: new wasm.PredictionCore(new Uint8Array(676), 1) });
  const state = createNetworkState({ slot: 0, prediction });
  t.after(() => state.dispose());
  state.applyReliable({ type: 'full', tick, stageIndex: 0, cells: new Uint8Array(676),
    eagleAlive: true, remainingKinds: [0], stats: [{ slot: 0, tankId: 1, lives: 3, score: 0, tier: 0, connected: true }],
    dynamic: { ...dynamic(), tanks: [player] } }, 0);
  return { state, prediction };
}
const shot = x => ({ x, y: 70, ownerId: 1, dir: 1, power: 0, enemy: false });

test('własny pocisk nie cofa się przy potwierdzeniu i porusza się pomiędzy migawkami 30Hz', t => {
  const { state } = setup(t);
  for (let tick = 0; tick < 3; tick++) state.tick({ tick, frame: { shoot: tick === 0 } }, tick * 1000 / 60);
  assert.equal(state.view(100 / 3).bullets[0].x, 86);
  state.applySnapshot(snap(1, [shot(82)]), 100 / 3);
  assert.equal(state.view(100 / 3).bullets[0].x, 86, 'potwierdzenie nie cofa o dwa przewidziane ticki');
  assert.ok(Math.abs(state.view(125 / 3).bullets[0].x - 87) < 1e-8, '120px/s także między krokami');
  assert.deepEqual(state.view(125 / 3), state.view(125 / 3), 'odczyt nie przesuwa zegara');
  state.tick({ tick: 3, frame: {} }, 50);
  assert.equal(state.view(50).bullets[0].x, 88);
  state.applySnapshot(snap(3, [shot(86)]), 50);
  assert.equal(state.view(50).bullets[0].x, 88);
  state.applySnapshot(snap(4), 60);
  assert.deepEqual(state.view(60).bullets, [], 'trafiony pocisk znika po autorytatywnym usunięciu');
});

test('spekulacyjny i potwierdzony pocisk mają ten sam płynny zegar, także przez u32 wrap', t => {
  const { state } = setup(t, 0xffffffff);
  state.tick({ tick: 0xffffffff, frame: { shoot: true } }, 0);
  assert.equal(state.view(25 / 3).bullets[0].x, 83);
  state.tick({ tick: 0, frame: {} }, 50 / 3);
  state.applySnapshot(snap(0, [shot(82)]), 50 / 3);
  assert.equal(state.view(50 / 3).bullets[0].x, 84);
  assert.equal(state.view(25).bullets[0].x, 85);
});

test('cisza i pauza nie ekstrapolują własnego pocisku bez końca', t => {
  const { state } = setup(t);
  state.tick({ tick: 0, frame: { shoot: true } }, 0);
  state.applySnapshot(snap(1, [shot(82)]), 0);
  assert.ok(state.view(10000).bullets[0].x <= 84);
  state.applyReliable({ type: 'pause', paused: true, bySlot: 1 }, 10);
  assert.equal(state.view(20).bullets[0].x, 82);
  assert.equal(state.view(2000).bullets[0].x, 82);
});

for (const [dir, axis, sign] of [[0, 'y', -1], [1, 'x', 1], [2, 'y', 1], [3, 'x', -1]]) {
  test(`szybkie dwa pociski zachowują właściciela i ciągłość potwierdzeń, kierunek ${dir}`, t => {
    const player = { ...tank, tier: 2, dir };
    const { state, prediction } = setup(t, 0, player);
    state.tick({ tick: 0, frame: { shoot: true } }, 0);
    const firstAtOne = prediction.view().bullets[0];
    state.tick({ tick: 1, frame: { shoot: true } }, 50 / 3);
    const bothAtTwo = prediction.view().bullets;
    state.tick({ tick: 2, frame: {} }, 100 / 3);
    const before = state.view(100 / 3).bullets.map(b => b[axis]);
    state.applySnapshot({ ...snap(1), dynamic: { ...dynamic([firstAtOne]), tanks: [player] } }, 100 / 3);
    assert.deepEqual(state.view(100 / 3).bullets.map(b => b[axis]), before);
    state.applySnapshot({ ...snap(2), dynamic: { ...dynamic(bothAtTwo), tanks: [player] } }, 100 / 3);
    const after = state.view(125 / 3).bullets;
    assert.equal(after.length, 2);
    after.forEach((b, i) => {
      assert.equal(b.ownerId, 1);
      assert.ok(Math.abs(b[axis] - before[i] - sign * 2) < 1e-8);
    });
  });
}

test('stabilne migawki 30Hz nie dokładają 100ms opóźnienia ruchu i nowego strzału partnera', () => {
  const b = createSnapshotBuffer();
  for (let n = 0; n <= 6; n++) {
    b.push({ tick: n * 2, dynamic: { tanks: [{ id: 2, x: n * 1.5, y: 0 }],
      bullets: n >= 4 ? [{ ...shot(n * 4), ownerId: 2 }] : [], powerups: [] } }, n * 1000 / 30);
  }
  const view = b.sample(200);
  assert.ok(view.tanks[0].x >= 7.49 && view.tanks[0].x <= 9, 'opóźnienie najwyżej jednej migawki');
  assert.equal(view.bullets.length, 1, 'strzał partnera już widoczny');
});
