// Domknięcie kryteriów sieciowych: RTT 150 ms i utrata co dziesiątego
// datagramu migawki na dwóch PRAWDZIWYCH rdzeniach `PredictionCore` — jednym
// klienckim (wejście wykonane natychmiast) i jednym serwerowym (wejście
// dopiero po dostarczeniu przez łącze). Test nie udaje trafień ani AI: mierzy
// wyłącznie ruch własnego czołgu, czyli jedyną własność, którą predykcja
// naprawdę gwarantuje.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore } from './helpers/wasm.mjs';
import { SimulatedLink, createPredictionHarness, INPUT_LEAD } from './helpers/net-latency.mjs';
import { runSessionTickWindow } from './helpers/net-tick-window.mjs';

before(loadCore);

/** Trasa gracza: prawo, dół, lewo — i strzał co pół sekundy. */
const frameAt = (tick) => ({
  dir: tick < 180 ? 1 : tick < 360 ? 2 : 3,
  shoot: tick % 30 === 0,
});

/** Dziesięć sekund gry przy 60 Hz — dwie zmiany kierunku i dwadzieścia strzałów. */
const TICKS = 600;

// Kryterium planu „surowa korekta ≤ 4 px przy 10% strat migawek" mierzy się tu
// na rozjeździe, który naprawdę występuje: model serwera bierze ramkę na tick,
// który dopiero wykona (kolejność z `room.rs`), a fasada znakuje ją numerem o
// jeden wyższym — więc przy każdej zmianie kierunku serwer skręca tick po
// kliencie. To 0,75 px, czyli dokładnie jeden tick ruchu gracza, pięciokrotnie
// poniżej progu; źródło i propozycję poprawki opisuje raport zadania 9.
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
  // Każdy datagram niesie ramki, które pokój zdążył już wykonać — bufor ma je
  // rozpoznać i wykonać tick dokładnie raz.
  assert.ok(harness.stats.duplicateFramesSkipped >= TICKS - 10,
    `pominiętych powtórek: ${harness.stats.duplicateFramesSkipped}`);
  assert.equal(harness.stats.missingFrames, 0,
    'żaden tick serwera nie zgadywał wejścia z ostatniej ramki');
  harness.free();
});

// Ten sam próg na ostrzejszej trasie: zygzak co dwanaście ticków to pięćdziesiąt
// zmian kierunku zamiast dwóch, a do tego ginie co siódmy datagram wejścia.
// Redundancja trzech ramek ma te zguby zakryć w całości (żaden tick pokoju nie
// zgaduje kierunku), więc jedynym źródłem rozjazdu zostaje przesunięcie o tick
// przy skręcie — i ono też musi się zmieścić pod progami planu.
test('rozjazd przy gęstych zmianach kierunku i zgubie wejść mieści się w progach', () => {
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

  assert.ok(link.stats.inputsDropped > 0, 'scenariusz nie zgubił żadnego wejścia');
  assert.equal(harness.stats.missingFrames, 0,
    'redundancja nie zakryła zgubionych datagramów wejścia');
  assert.ok(harness.stats.corrections > 0, 'żadne uzgodnienie nie ruszyło pozycji');
  assert.equal(harness.stats.hardResets, 0, 'rozjazd wyprostowany bez twardego resetu');
  assert.ok(maxRawCorrection > 0, 'scenariusz nie wywołał żadnego rozjazdu');
  assert.ok(maxRawCorrection <= 4,
    `największa surowa korekta ${maxRawCorrection.toFixed(3)} px`);
  assert.ok(maxVisualStep <= 1,
    `największy krok wizualny ${maxVisualStep.toFixed(3)} px`);
  harness.free();
});

// Powyższe testy zakładają, że wejście trafia w okno serwera — bo harness sam
// ustawia zegar serwera pół ticku za terminem dostarczenia. To założenie było
// luką: numeracji ticków pilnuje `js/net/session.js`, nie harness. Poniższy
// test bierze więc numery z PRAWDZIWEJ fasady i karmi nimi model serwerowego
// `InputBuffer`. Kryterium jest twarde: ramka podstawowa każdego datagramu ma
// wpaść w okno `0..INPUT_LEAD` liczone od ticku, który pokój dopiero wykona.
// Serwer odrzuca spóźnione wejścia CICHO, więc bez tego testu gracz po prostu
// przestaje sterować i nikt się o tym nie dowiaduje.
for (const rttMs of [0, 50, 150, 300]) {
  test(`numeracja ticków fasady trafia w okno wejść serwera przy RTT ${rttMs} ms`, async () => {
    const run = await runSessionTickWindow({ rttMs, ticks: TICKS });

    assert.ok(run.stats.datagrams >= TICKS - 2,
      `serwer zobaczył tylko ${run.stats.datagrams} z ${TICKS} datagramów`);
    assert.equal(run.stats.primary.duplicate, 0,
      `spóźnionych ramek podstawowych: ${run.stats.primary.duplicate}`
      + ` (offsety ${run.minOffset}..${run.maxOffset})`);
    assert.equal(run.stats.primary.ahead, 0,
      `ramek poza oknem wyprzedzenia: ${run.stats.primary.ahead}`
      + ` (offsety ${run.minOffset}..${run.maxOffset})`);
    assert.equal(run.stats.primary.accepted, run.stats.datagrams,
      'każda ramka podstawowa ma zostać przyjęta');
    assert.ok(run.minOffset >= 0 && run.maxOffset <= INPUT_LEAD,
      `offsety ${run.minOffset}..${run.maxOffset} poza oknem 0..${INPUT_LEAD}`);
    // Zapasowe kopie mają dobiegać zanim pokój wykona swój tick, więc
    // podstawianie ostatniego kierunku jest wyjątkiem, nie regułą.
    assert.ok(run.stats.ticksWithFrame >= run.stats.serverTicks - TICKS / 20,
      `ticków pokoju z ramką: ${run.stats.ticksWithFrame} z ${run.stats.serverTicks}`);
  });
}
