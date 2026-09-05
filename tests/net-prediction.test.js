import test from 'node:test';
import assert from 'node:assert/strict';
import * as wasm from '../pkg/tank_core.js';
import { loadCore } from './helpers/wasm.mjs';
import { createPredictionController, MAX_VISUAL_STEP_PX } from '../js/net/prediction.js';

await loadCore();
const tank = (x = 64, extra = {}) => ({ id: 1, x, y: 64, kind: 0, dir: 0,
  moving: false, tier: 0, armorHits: 1, slideDir: 0, slideTicks: 0,
  shielded: false, frozen: false, blinking: false, flashing: false, ...extra });
const right = { dir: 1, shoot: false };
function setup(t, tick = 0, player = tank(), options = {}) {
  const core = new wasm.PredictionCore(new Uint8Array(676), 1);
  const prediction = createPredictionController({ core, ...options });
  prediction.start(tick, player);
  t.after(() => prediction.clear());
  return { core, prediction };
}

// Oczekiwania opisują fizykę i widok rzeczywistego modułu WASM, bez atrapy rdzenia.
test('wejście N daje checkpoint N+1; replay zaczyna się od N', t => {
  const { prediction: p } = setup(t, 10);
  assert.equal(p.tick(10, right, []).tick, 11);
  p.tick(11, right, []);
  const result = p.reconcile({ tick: 11, localTank: tank(64), authoritativeBullets: [] });
  assert.equal(result.hard, false);
  assert.equal(result.errorPx, 0.75);
  assert.equal(p.view().tick, 12);
  assert.equal(p.view().tank.x, 64.75);
});

test('zgodne checkpointy aktualizują tier, flagi i poślizg podczas wielotickowego replayu', t => {
  const { prediction: p } = setup(t);
  for (let n = 0; n < 8; n++) p.tick(n, { dir: null, shoot: false }, []);
  p.reconcile({ tick: 1, localTank: tank(64, { tier: 3, armorHits: 4,
    shielded: true, flashing: true, slideDir: 1, slideTicks: 1 }) });
  assert.equal(p.view().tank.x, 64.75);
  assert.equal(p.view().tank.tier, 3);
  assert.equal(p.view().tank.armorHits, 4);
  assert.equal(p.view().tank.shielded, true);
  assert.equal(p.view().tank.flashing, true);
  assert.equal(p.view().tank.slideTicks, 0);
});

test('zgodna pozycja z frozen zatrzymuje kolejne siedem wejść', t => {
  const { prediction: p } = setup(t);
  for (let n = 0; n < 8; n++) p.tick(n, right, []);
  p.reconcile({ tick: 1, localTank: tank(64.75, { frozen: true }) });
  assert.equal(p.view().tank.x, 64.75);
  assert.equal(p.view().tank.frozen, true);
});

test('kolejność checkpointów i odrzucanie starych migawek działa przez zawinięcie u32', t => {
  const { prediction: p } = setup(t, 0xfffffffe);
  for (const n of [0xfffffffe, 0xffffffff, 0]) p.tick(n, right, []);
  p.reconcile({ tick: 0xffffffff, localTank: tank(64) });
  assert.equal(p.view().tank.x, 65.5);
  p.reconcile({ tick: 0, localTank: tank(64) });
  assert.equal(p.view().tank.x, 64.75);
  assert.equal(p.reconcile({ tick: 0xffffffff, localTank: tank(100) }).ignored, true);
  assert.equal(p.view().tank.x, 64.75);
});

test('historia 64 wejść ma granicę i luka wymusza twardy reset', t => {
  const { prediction: p } = setup(t);
  for (let n = 0; n < 70; n++) p.tick(n, right, []);
  assert.equal(p.reconcile({ tick: 6, localTank: tank(68.5) }).hard, false);
  assert.equal(p.view().tick, 70);
  p.start(0, tank());
  for (let n = 0; n < 70; n++) p.tick(n, right, []);
  assert.equal(p.reconcile({ tick: 5, localTank: tank(67.75) }).hard, true);
  assert.equal(p.view().tick, 5);
  assert.deepEqual(p.view().visualCorrection, { x: 0, y: 0 });
});

test('odczyt jest czysty a pojedynczy krok renderowania wygasza korektę najwyżej o piksel', t => {
  const { prediction: p } = setup(t);
  p.tick(0, right, []);
  p.reconcile({ tick: 1, localTank: tank(54, { y: 54 }) });
  let previous = p.view();
  assert.equal(previous.tank.x + previous.visualCorrection.x, 64.75);
  for (let frame = 0; frame < 24; frame++) {
    assert.deepEqual(p.view(), previous);
    p.advanceRender();
    const next = p.view();
    assert.ok(Math.hypot(next.visualCorrection.x - previous.visualCorrection.x,
      next.visualCorrection.y - previous.visualCorrection.y) <= MAX_VISUAL_STEP_PX + 1e-9);
    previous = next;
  }
  assert.deepEqual(previous.visualCorrection, { x: 0, y: 0 });
});

test('kolejna korekta zachowuje aktualnie widoczną pozycję; reset i zniknięcie kasują offset', t => {
  const { prediction: p } = setup(t);
  p.tick(0, right, []);
  p.reconcile({ tick: 1, localTank: tank(60) });
  p.advanceRender();
  p.tick(1, right, []);
  const before = p.view();
  p.reconcile({ tick: 2, localTank: tank(58) });
  assert.equal(p.view().tank.x + p.view().visualCorrection.x,
    before.tank.x + before.visualCorrection.x);
  p.reconcile({ tick: 3, localTank: null });
  assert.equal(p.view().tank, null);
  assert.deepEqual(p.view().visualCorrection, { x: 0, y: 0 });
  p.start(9, tank(80));
  assert.deepEqual(p.view().visualCorrection, { x: 0, y: 0 });
  assert.equal(p.view().tank.x, 80);
});

test('strzał daje jedno natychmiastowe zdarzenie; replay nie duplikuje pocisków ani dźwięku', t => {
  const { prediction: p } = setup(t);
  p.tick(0, right, []);
  const shot = p.tick(1, { dir: 1, shoot: true }, []);
  assert.deepEqual(shot.events, [{ type: 'shoot', tick: 1, ownerId: 1 }]);
  assert.equal(shot.bullets.length, 1);
  const result = p.reconcile({ tick: 1, localTank: tank(64) });
  assert.equal(result.events, undefined);
  assert.equal(p.view().bullets.length, 1);
  p.reconcile({ tick: 1, localTank: tank(63) });
  assert.equal(p.view().bullets.length, 1);
  assert.equal(p.view().events, undefined);
});

test('potwierdzony pocisk zajmuje limit, a po trafieniu nie wraca z historii', t => {
  const { prediction: p } = setup(t);
  const shot = p.tick(0, { dir: 1, shoot: true }, []);
  p.reconcile({ tick: 1, localTank: shot.tank, authoritativeBullets: shot.bullets });
  assert.equal(p.view().bullets.length, 0);
  assert.deepEqual(p.tick(1, { dir: 1, shoot: true }, []).events, []);
  p.reconcile({ tick: 2, localTank: tank(65.5), authoritativeBullets: [] });
  assert.equal(p.view().bullets.length, 0);
  assert.equal(p.reconcile({ tick: 1, localTank: tank() }).ignored, true);
  assert.equal(p.view().bullets.length, 0);
  assert.equal(p.tick(2, { dir: 1, shoot: true }, []).events.length, 1);
});

test('terrain wpływa na kolejne kroki i replay, historia kopiuje wejścia i blokery', t => {
  const { prediction: p } = setup(t);
  const frame = { ...right };
  const remote = [tank(80, { id: 2, blinking: true })];
  p.tick(0, frame, remote);
  p.tick(1, frame, remote);
  frame.dir = 3;
  remote[0].x = 160;
  p.reconcile({ tick: 1, localTank: tank(64, { tier: 1 }) });
  assert.equal(p.view().tank.x, 64);
  const cells = new Uint8Array(676);
  cells[8 * 26 + 10] = 1;
  p.applyTerrain(cells);
  p.tick(2, right, []);
  assert.equal(p.view().tank.x, 64);
});

test('start bez gracza i zmiana tożsamości odcinają historię i pociski', t => {
  const { prediction: p } = setup(t);
  p.tick(0, { dir: 1, shoot: true }, []);
  assert.equal(p.reconcile({ tick: 1, localTank: tank(100, { id: 7 }) }).hard, true);
  assert.equal(p.view().bullets.length, 0);
  p.start(20, null);
  assert.equal(p.view().tank, null);
  assert.deepEqual(p.tick(20, { dir: 1, shoot: true }, []).events, []);
  p.clear();
  p.clear();
  assert.equal(p.view().tank, null);
  assert.throws(() => p.tick(21, right, []), /closed/);
});

test('błędny tick lub luka nie przesuwa rdzenia ani nie odtwarza strzału', t => {
  const { prediction: p } = setup(t, 10);
  for (const n of [9, 11, -1, 2 ** 32, 1.5]) {
    assert.throws(() => p.tick(n, { dir: 1, shoot: true }, []), RangeError);
  }
  assert.equal(p.view().tick, 10);
  assert.equal(p.view().bullets.length, 0);
});

test('WASM odrzuca złą planszę i kierunek bez pułapki ani częściowego kroku', t => {
  assert.throws(() => new wasm.PredictionCore(new Uint8Array(675), 1));
  const { core } = setup(t);
  assert.throws(() => core.setCells(new Uint8Array(677)));
  assert.throws(() => core.step(256, true, []));
  assert.equal(core.view().tick, 0);
  assert.equal(core.view().bullets.length, 0);
});

test('zgodny checkpoint pozostaje zgodny, a limity historii są skończone', t => {
  const { core, prediction: p } = setup(t);
  const predicted = p.tick(0, right, []);
  assert.deepEqual(p.reconcile({ tick: 1, localTank: predicted.tank }),
    { corrected: false, hard: false, errorPx: 0 });
  assert.deepEqual(p.view().visualCorrection, { x: 0, y: 0 });
  for (const historyTicks of [0, -1, 65, Infinity, 1.5]) {
    assert.throws(() => createPredictionController({ core, historyTicks }), RangeError);
  }
});

test('opóźnione potwierdzenie po 12 tickach zachowuje pocisk i usuwa go definitywnie', t => {
  const { prediction: p } = setup(t, 0, tank(64, { y: 160 }));
  p.tick(0, { dir: 0, shoot: true }, []);
  for (let tick = 1; tick < 14; tick++) p.tick(tick, { shoot: false }, []);
  assert.equal(p.view().bullets.length, 1);
  p.reconcile({ tick: 14, localTank: tank(64, { y: 160 }), authoritativeBullets: [] });
  assert.equal(p.view().bullets.length, 0);
  p.reconcile({ tick: 14, localTank: tank(63, { y: 160 }), authoritativeBullets: [] });
  assert.equal(p.view().bullets.length, 0);
});
