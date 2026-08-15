// Domknięcie kryteriów sieciowych: RTT 150 ms i utrata co dziesiątego
// datagramu migawki na dwóch PRAWDZIWYCH rdzeniach `PredictionCore` — jednym
// klienckim (wejście wykonane natychmiast) i jednym serwerowym (wejście
// dopiero po dostarczeniu przez łącze). Test nie udaje trafień ani AI: mierzy
// wyłącznie ruch własnego czołgu, czyli jedyną własność, którą predykcja
// naprawdę gwarantuje.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore } from './helpers/wasm.mjs';
import { SimulatedLink, createPredictionHarness } from './helpers/net-latency.mjs';

before(loadCore);

/** Trasa gracza: prawo, dół, lewo — i strzał co pół sekundy. */
const frameAt = (tick) => ({
  dir: tick < 180 ? 1 : tick < 360 ? 2 : 3,
  shoot: tick % 30 === 0,
});

/** Dziesięć sekund gry przy 60 Hz — dwie zmiany kierunku i dwadzieścia strzałów. */
const TICKS = 600;

test('przy RTT 150 ms i 10 procent strat korekta pozostaje niewidoczna', () => {
  const link = new SimulatedLink({ oneWayMs: 75, dropEvery: 10 });
  const harness = createPredictionHarness({ link, seed: 2026 });
  let maxRawCorrection = 0;
  let maxVisualStep = 0;
  for (let tick = 0; tick < TICKS; tick += 1) {
    for (const result of harness.step(frameAt(tick))) {
      maxRawCorrection = Math.max(maxRawCorrection, result.errorPx ?? 0);
      maxVisualStep = Math.max(maxVisualStep, result.visualStepPx ?? 0);
    }
  }
  assert.ok(maxRawCorrection <= 4,
    `największa surowa korekta ${maxRawCorrection.toFixed(3)} px`);
  assert.ok(maxVisualStep <= 1,
    `największy krok wizualny ${maxVisualStep.toFixed(3)} px`);
  assert.ok(harness.predictedShotWasImmediate());
  harness.free();
});

// Progi wyżej wolno zaliczyć tylko wtedy, gdy scenariusz naprawdę się wydarzył:
// migawki ginęły, uzgodnienia szły przez całą trasę, a żadne z nich nie sięgnęło
// po twardy reset (to on jest widocznym szarpnięciem, a jego `errorPx` to
// nieskończoność, więc próg 4 px też by go złapał).
test('scenariusz naprawdę gubi migawki i uzgadnia bez twardego resetu', () => {
  const link = new SimulatedLink({ oneWayMs: 75, dropEvery: 10 });
  const harness = createPredictionHarness({ link, seed: 2026 });
  for (let tick = 0; tick < TICKS; tick += 1) harness.step(frameAt(tick));

  // Migawki idą 30 Hz, więc na 600 ticków wypada ich blisko trzysta, a ginie
  // dokładnie co dziesiąta.
  assert.equal(link.stats.snapshotsDropped, Math.floor(link.stats.snapshotsSent / 10),
    `zgubionych migawek: ${link.stats.snapshotsDropped} z ${link.stats.snapshotsSent}`);
  assert.ok(link.stats.snapshotsDropped >= 20,
    `zgubionych migawek: ${link.stats.snapshotsDropped}`);
  assert.equal(link.stats.inputsDropped, 0, 'ten scenariusz nie gubi wejść');
  assert.ok(harness.stats.reconciles >= 250,
    `uzgodnień: ${harness.stats.reconciles}`);
  assert.equal(harness.stats.hardResets, 0, 'żadne uzgodnienie nie sięgnęło po twardy reset');
  assert.equal(harness.stats.staleSnapshots, 0, 'migawki docierają w rosnącej kolejności ticków');
  harness.free();
});

// Redundancja jest po to, żeby zguba pojedynczego datagramu wejścia nie
// kosztowała ticku ruchu. Serwerowy `InputBuffer` musi więc dostawać tę samą
// ramkę trzy razy i wykonać ją dokładnie raz — a każdy datagram ma się zmieścić
// w limicie 16 B z planu.
test('wejście mieści się w 16 B, a redundancja nie dubluje ticków', () => {
  const link = new SimulatedLink({ oneWayMs: 75, dropEvery: 10 });
  const harness = createPredictionHarness({ link, seed: 2026 });
  for (let tick = 0; tick < TICKS; tick += 1) harness.step(frameAt(tick));

  assert.ok(harness.stats.maxInputBytes > 0, 'żadne wejście nie przeszło przez kodek');
  assert.ok(harness.stats.maxInputBytes <= 16,
    `największy datagram wejścia ${harness.stats.maxInputBytes} B`);
  // Każdy datagram niesie dwie ramki już wykonane przez serwer.
  assert.ok(harness.stats.duplicateFramesSkipped >= TICKS,
    `pominiętych powtórek: ${harness.stats.duplicateFramesSkipped}`);
  assert.equal(harness.stats.missingFrames, 0,
    'żaden tick serwera nie zgadywał wejścia z ostatniej ramki');
  harness.free();
});

// Powyższe scenariusze pokazują, że predykcja własnego ruchu jest dokładna —
// i dlatego korekta w nich nie występuje. Progi 4 px i 1 px trzeba jednak
// zmierzyć na rozjeździe, który naprawdę się wydarzył. Zygzak co dwanaście
// ticków sprawia, że każda zgubiona ramka wejścia to obrót o tick za późno po
// stronie serwera, czyli rozjazd do wyprostowania w kolejnej migawce.
test('rozjazd po zgubionych wejściach schodzi poniżej progów planu', () => {
  const link = new SimulatedLink({ oneWayMs: 75, dropEvery: 10, dropInputEvery: 7 });
  const harness = createPredictionHarness({ link, seed: 2026 });
  let maxRawCorrection = 0;
  let maxVisualStep = 0;
  for (let tick = 0; tick < TICKS; tick += 1) {
    const frame = { dir: Math.floor(tick / 12) % 4, shoot: tick % 30 === 0 };
    for (const result of harness.step(frame)) {
      maxRawCorrection = Math.max(maxRawCorrection, result.errorPx ?? 0);
      maxVisualStep = Math.max(maxVisualStep, result.visualStepPx ?? 0);
    }
  }

  assert.ok(harness.stats.missingFrames > 0, 'serwerowi nie zabrakło żadnej ramki');
  assert.ok(harness.stats.corrections > 0, 'żadne uzgodnienie nie ruszyło pozycji');
  assert.equal(harness.stats.hardResets, 0, 'rozjazd wyprostowany bez twardego resetu');
  assert.ok(maxRawCorrection > 0, 'scenariusz nie wywołał żadnego rozjazdu');
  assert.ok(maxRawCorrection <= 4,
    `największa surowa korekta ${maxRawCorrection.toFixed(3)} px`);
  assert.ok(maxVisualStep <= 1,
    `największy krok wizualny ${maxVisualStep.toFixed(3)} px`);
  harness.free();
});
