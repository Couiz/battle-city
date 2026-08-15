import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore } from './helpers/wasm.mjs';
import { createPredictionController, MAX_VISUAL_STEP_PX } from '../js/net/prediction.js';
import { PredictionCore } from '../pkg/tank_core.js';

before(loadCore);

/** Pełna migawka czołgu w kształcie, jaki oddaje `NetCodec.decodeSnapshot`. */
function tank(x, y = 0) {
  return {
    id: 1,
    x,
    y,
    kind: 0,
    dir: 0,
    moving: false,
    tier: 0,
    armorHits: 1,
    shielded: false,
    frozen: false,
    blinking: false,
    flashing: false,
  };
}

/**
 * Atrapa rdzenia: `dir === 1` przesuwa czołg o piksel w prawo, strzał trzyma
 * ten sam limit jednego pocisku co rdzeń dla czołgu poniżej trzeciego poziomu.
 */
class FakePredictionCore {
  constructor(initial) {
    this.tankState = initial ? { ...initial } : null;
    this.bullets = [];
    this.tickValue = 0;
    this.resetCalls = [];
    this.clearPlayerCalls = [];
    this.stepCalls = [];
    this.refreshFlagsCalls = [];
    this.setCellsCalls = [];
    this.confirmBulletsCalls = [];
    this.freed = false;
  }

  reset(tick, snapshotTank, keepBullets) {
    this.resetCalls.push({ tick, tank: snapshotTank, keepBullets });
    this.tickValue = tick;
    this.tankState = { ...snapshotTank };
    if (!keepBullets) this.bullets = [];
  }

  clearPlayer(tick, keepBullets) {
    this.clearPlayerCalls.push({ tick, keepBullets });
    this.tickValue = tick;
    this.tankState = null;
    if (!keepBullets) this.bullets = [];
  }

  step(dir, shoot, remoteTanks) {
    this.stepCalls.push({ frame: { dir, shoot }, remoteTanks });
    if (this.tankState) {
      this.tankState = { ...this.tankState, x: this.tankState.x + (dir === 1 ? 1 : 0) };
      if (shoot && this.bullets.length < 1) {
        this.bullets.push({ x: this.tankState.x, y: this.tankState.y, ownerId: 1 });
      }
    }
    this.tickValue += 1;
  }

  refreshFlags(snapshotTank) {
    this.refreshFlagsCalls.push(snapshotTank);
    if (this.tankState) this.tankState = { ...this.tankState, shielded: snapshotTank.shielded };
  }

  setCells(cells) {
    this.setCellsCalls.push(cells);
  }

  confirmBullets(serverBullets) {
    this.confirmBulletsCalls.push(serverBullets);
  }

  view() {
    return { tick: this.tickValue, tank: this.tankState, bullets: [...this.bullets] };
  }

  free() {
    this.freed = true;
  }
}

/** Predykcja rozjechana z serwerem: obraz stoi na `beforeX`, tick 20 w historii. */
function divergentPrediction({ beforeX }) {
  const core = new FakePredictionCore(tank(beforeX - 1));
  const prediction = createPredictionController({ core });
  prediction.start(19, tank(beforeX - 1));
  prediction.tick(20, { dir: 1, shoot: false }, []);
  return { core, prediction };
}

test('zgodny checkpoint nie resetuje predykcji', () => {
  const core = new FakePredictionCore(tank(10));
  const prediction = createPredictionController({ core });
  prediction.start(5, tank(10));
  prediction.tick(6, { dir: 1, shoot: false }, []);
  assert.deepEqual(
    prediction.reconcile({ tick: 6, localTank: tank(11) }),
    { corrected: false, errorPx: 0 },
  );
  assert.equal(core.resetCalls.length, 1);
});

test('rozjazd resetuje do ticku serwera i odtwarza późniejsze wejścia', () => {
  const core = new FakePredictionCore(tank(0));
  const prediction = createPredictionController({ core });
  prediction.start(10, tank(0));
  prediction.tick(11, { dir: 1, shoot: false }, []);
  prediction.tick(12, { dir: 1, shoot: true }, []);
  const result = prediction.reconcile({ tick: 11, localTank: tank(0) });
  assert.equal(result.corrected, true);
  assert.equal(result.hard, false);
  assert.deepEqual(core.stepCalls.at(-1).frame, { dir: 1, shoot: true });
  assert.equal(prediction.view().bullets.length, 1);
});

test('migawka spoza 64 ticków robi twardy reset', () => {
  const core = new FakePredictionCore(tank(0));
  const prediction = createPredictionController({ core, historyTicks: 64 });
  prediction.start(0, tank(0));
  for (let tick = 1; tick <= 70; tick += 1) prediction.tick(tick, { dir: 1, shoot: false }, []);
  assert.equal(prediction.reconcile({ tick: 1, localTank: tank(1) }).hard, true);
});

test('brak lokalnego czołgu w migawce usuwa predykowanego ducha', () => {
  const core = new FakePredictionCore(tank(10));
  const prediction = createPredictionController({ core });
  prediction.start(5, tank(10));
  prediction.reconcile({ tick: 6, localTank: undefined });
  assert.equal(core.view().tank, null);
  assert.equal(core.clearPlayerCalls.length, 1);
});

test('migawka po skasowaniu ducha nie liczy dystansu od pustego czołgu', () => {
  const core = new FakePredictionCore(tank(10));
  const prediction = createPredictionController({ core });
  prediction.start(5, tank(10));
  prediction.reconcile({ tick: 6, localTank: undefined });
  prediction.tick(7, { dir: 1, shoot: false }, []);
  const result = prediction.reconcile({ tick: 7, localTank: tank(3) });
  assert.equal(result.hard, true);
  assert.deepEqual(core.resetCalls.at(-1).tank, tank(3));
});

test('smoothing nie przesuwa obrazu o więcej niż piksel na klatkę', () => {
  const { prediction } = divergentPrediction({ beforeX: 10 });
  prediction.reconcile({ tick: 20, localTank: tank(4) });
  const offsets = Array.from({ length: 8 }, () => prediction.view().visualCorrection.x);
  assert.equal(offsets[0], 6);
  for (let i = 1; i < offsets.length; i += 1) {
    assert.ok(Math.abs(offsets[i] - offsets[i - 1]) <= MAX_VISUAL_STEP_PX);
  }
  assert.equal(offsets.at(-1), 0);
});

test('twardy reset kasuje niedokończone wygładzanie', () => {
  const { core, prediction } = divergentPrediction({ beforeX: 10 });
  prediction.reconcile({ tick: 20, localTank: tank(4) });
  assert.equal(prediction.view().visualCorrection.x, 6);
  prediction.reconcile({ tick: 999, localTank: tank(4) });
  assert.deepEqual(prediction.view().visualCorrection, { x: 0, y: 0 });
  assert.equal(core.resetCalls.at(-1).keepBullets, true);
});

test('powtórzona i wsteczna migawka nie ruszają predykcji', () => {
  const core = new FakePredictionCore(tank(0));
  const prediction = createPredictionController({ core });
  prediction.start(10, tank(0));
  prediction.tick(11, { dir: 1, shoot: false }, []);
  prediction.tick(12, { dir: 1, shoot: false }, []);
  assert.equal(prediction.reconcile({ tick: 11, localTank: tank(0) }).hard, false);

  // Historia jest już przycięta do ticków > 11: bez strażnika powtórka
  // trafiłaby w brak checkpointu i cofnęła predykcję twardym resetem.
  const resets = core.resetCalls.length;
  const predictedX = prediction.view().tank.x;
  assert.deepEqual(
    prediction.reconcile({ tick: 11, localTank: tank(0) }),
    { corrected: false, stale: true, errorPx: 0 },
  );
  assert.deepEqual(
    prediction.reconcile({ tick: 4, localTank: tank(99) }),
    { corrected: false, stale: true, errorPx: 0 },
  );
  assert.equal(core.resetCalls.length, resets);
  assert.equal(core.clearPlayerCalls.length, 0);
  assert.equal(prediction.view().tank.x, predictedX);
});

test('spóźniona migawka bez czołga nie kasuje żywej predykcji', () => {
  const core = new FakePredictionCore(tank(0));
  const prediction = createPredictionController({ core });
  prediction.start(10, tank(0));
  prediction.tick(11, { dir: 1, shoot: false }, []);
  prediction.reconcile({ tick: 11, localTank: tank(1) });
  assert.equal(prediction.reconcile({ tick: 11, localTank: undefined }).stale, true);
  assert.equal(core.clearPlayerCalls.length, 0);
  assert.ok(prediction.view().tank);
});

test('nakładające się korekty nie robią skoku obrazu', () => {
  const core = new FakePredictionCore(tank(9));
  const prediction = createPredictionController({ core });
  prediction.start(19, tank(9));
  const shown = [];
  const render = () => {
    const view = prediction.view();
    shown.push(view.tank.x + view.visualCorrection.x);
  };

  prediction.tick(20, { dir: 1, shoot: false }, []);
  prediction.reconcile({ tick: 20, localTank: tank(4) });
  render();
  render();
  render();
  // Druga korekta wpada w środek pierwszej — tak jak przy migawkach co 2 ticki.
  prediction.tick(21, { dir: 1, shoot: false }, []);
  prediction.reconcile({ tick: 21, localTank: tank(2) });
  for (let i = 0; i < 8; i += 1) render();

  for (let i = 1; i < shown.length; i += 1) {
    assert.ok(
      Math.abs(shown[i] - shown[i - 1]) <= MAX_VISUAL_STEP_PX,
      `klatka ${i}: skok ${shown[i - 1]} -> ${shown[i]}`,
    );
  }
});

test('zgodny checkpoint odświeża flagi bez resetu pozycji', () => {
  const core = new FakePredictionCore(tank(10));
  const prediction = createPredictionController({ core });
  prediction.start(5, tank(10));
  prediction.tick(6, { dir: 1, shoot: false }, []);
  const authoritative = { ...tank(11), shielded: true };
  assert.equal(prediction.reconcile({ tick: 6, localTank: authoritative }).corrected, false);
  assert.deepEqual(core.refreshFlagsCalls, [authoritative]);
  assert.equal(core.resetCalls.length, 1);
  assert.equal(core.stepCalls.length, 1);
});

test('teren i zwolnienie idą prosto do rdzenia', () => {
  const core = new FakePredictionCore(tank(0));
  const prediction = createPredictionController({ core });
  const cells = new Uint8Array(676);
  prediction.applyTerrain(cells);
  assert.equal(core.setCellsCalls.at(-1), cells);
  prediction.clear();
  assert.equal(core.freed, true);
});

test('potwierdzenie pocisków idzie prosto do rdzenia', () => {
  const core = new FakePredictionCore(tank(0));
  const prediction = createPredictionController({ core });
  const serverBullets = [{ x: 8, y: 4, dir: 0, power: 0, enemy: false, ownerId: 1 }];
  prediction.confirmBullets(serverBullets);
  assert.equal(core.confirmBulletsCalls.at(-1), serverBullets);
});

// --- Prawdziwy rdzeń WASM --------------------------------------------------

test('PredictionCore przyjmuje migawki z JS i oddaje widok w pikselach', () => {
  const core = new PredictionCore(new Uint8Array(676), 1);
  core.reset(10, tank(64, 64), false);
  core.step(1, false, []);
  const view = core.view();
  assert.equal(view.tick, 11);
  assert.equal(view.tank.x, 64 + 0.75);
  assert.equal(view.tank.y, 64);
  assert.equal(view.tank.dir, 1);
  assert.deepEqual(view.bullets, []);
  core.free();
});

test('PredictionCore blokuje ruch obcym czołgiem z listy migawki', () => {
  const core = new PredictionCore(new Uint8Array(676), 1);
  core.reset(0, tank(64, 64), false);
  const blocker = { ...tank(80, 64), id: 2 };
  for (let i = 0; i < 10; i += 1) core.step(1, false, [blocker]);
  assert.equal(core.view().tank.x, 64);
  core.free();
});

test('PredictionCore strzela własnym pociskiem i czyści ducha', () => {
  const core = new PredictionCore(new Uint8Array(676), 1);
  core.reset(0, tank(64, 64), false);
  core.step(-1, true, []);
  const [bullet] = core.view().bullets;
  assert.equal(bullet.ownerId, 1);
  assert.equal(bullet.enemy, false);
  core.clearPlayer(5, false);
  const view = core.view();
  assert.equal(view.tick, 5);
  assert.ok(!view.tank);
  assert.deepEqual(view.bullets, []);
  core.free();
});

test('PredictionCore zapomina potwierdzony pocisk i nie wskrzesza go', () => {
  const core = new PredictionCore(new Uint8Array(676), 1);
  core.reset(0, tank(64, 64), false);
  core.step(-1, true, []);
  const [bullet] = core.view().bullets;
  // Migawkowy bliźniak lekko w tyle za predykcją — jak przy realnym RTT.
  core.confirmBullets([{ ...bullet, y: bullet.y + 6 }]);
  assert.deepEqual(core.view().bullets, []);
  core.step(-1, false, []);
  assert.deepEqual(core.view().bullets, [], 'bliźniak nie wraca w kolejnych tickach');
  core.free();
});

test('PredictionCore odrzuca kierunek spoza zakresu i złą planszę', () => {
  const core = new PredictionCore(new Uint8Array(676), 1);
  core.reset(0, tank(64, 64), false);
  assert.throws(() => core.step(4, false, []), /kierunek spoza zakresu 0\.\.3/);
  assert.throws(() => core.reset(0, { id: 1 }, false), /./);
  core.free();
});

test('seria zgodnych migawek utrzymuje tarczę na prawdziwym rdzeniu', () => {
  const core = new PredictionCore(new Uint8Array(676), 1);
  const prediction = createPredictionController({ core });
  const shielded = { ...tank(64, 64), shielded: true };
  prediction.start(100, shielded);
  // Tarcza po odrodzeniu trwa 192 ticki, a flaga w rdzeniu tylko dwa —
  // trzyma ją wyłącznie odświeżanie przy trafnej predykcji.
  for (let t = 101; t <= 120; t += 1) {
    prediction.tick(t, { dir: -1, shoot: false }, []);
    assert.equal(prediction.reconcile({ tick: t, localTank: shielded }).corrected, false);
  }
  const view = prediction.view();
  assert.equal(view.tank.shielded, true);
  assert.equal(view.tank.x, 64);
  prediction.clear();
});

test('kontroler predykcji działa na prawdziwym rdzeniu', () => {
  const core = new PredictionCore(new Uint8Array(676), 1);
  const prediction = createPredictionController({ core });
  prediction.start(100, tank(64, 64));
  prediction.tick(101, { dir: 1, shoot: false }, []);
  prediction.tick(102, { dir: 1, shoot: false }, []);
  // Serwer widzi nas o pół piksela dalej — predykcja ma się dociągnąć.
  const result = prediction.reconcile({ tick: 101, localTank: tank(64.75 + 0.5, 64) });
  assert.equal(result.corrected, true);
  assert.equal(result.hard, false);
  assert.equal(prediction.view().tank.x, 64.75 + 0.5 + 0.75);
  prediction.clear();
});
