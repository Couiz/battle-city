// Harness deterministycznego testu netcode: łącze z opóźnieniem i stratami
// oraz para prawdziwych rdzeni `PredictionCore` — kliencki pod
// `PredictionController` i serwerowy pod modelem serwerowego `InputBuffer`.
// Nie ma tu zegara systemowego ani losowości: cały scenariusz wynika z numeru
// klatki, więc dwa przebiegi dają co do bitu ten sam wynik.
import assert from 'node:assert/strict';
import { GRID, TICK_MS } from '../../js/constants.js';
import { createCodec } from '../../js/net/codec.js';
import { createPredictionController } from '../../js/net/prediction.js';
import { PredictionCore } from '../../pkg/tank_core.js';

/** Porównania czasu na f64 — mniejsze niż jakikolwiek krok modelu. */
const EPS = 1e-9;

/** Redundancja wejścia: ta sama trójka ramek co w `js/net/session.js`. */
const INPUT_REDUNDANCY = 3;

/** Limit datagramu wejścia z planu; kodek Rust pakuje go w 8 B. */
const MAX_INPUT_BYTES = 16;

/** Okno wejść serwera — kopia stałych z `crates/tank-server/src/room.rs`. */
const INPUT_RING = 64;
export const INPUT_LEAD = 8;

/** Migawki idą 30 Hz, czyli co drugi tick serwera. */
const SNAPSHOT_EVERY = 2;

/** Numery ticków są seryjne modulo 2^32 — różnicę czyta się ze znakiem. */
const serialDiff = (a, b) => (a - b) | 0;

/**
 * Łącze z jednostronnym opóźnieniem. Kolejka jest wspólna dla wszystkich
 * kanałów, ale odbiera się z niej po rodzaju: wejścia czyta serwer, migawki
 * klient. Kanału reliable łącze nie modeluje wcale — w QUIC nic z niego nie
 * ginie, a w oknie pomiaru nie ma na nim ruchu (Full i StageStart wypadają
 * przed pierwszym tickiem). Dzięki temu `dropEvery` z definicji nie ma jak
 * dotknąć niczego poza migawkami.
 */
export class SimulatedLink {
  constructor({ oneWayMs, dropEvery = 0, dropInputEvery = 0, dropInputBurst = 1 }) {
    this.oneWayMs = oneWayMs;
    this.dropEvery = dropEvery;
    this.dropInputEvery = dropInputEvery;
    this.dropInputBurst = dropInputBurst;
    this.queue = [];
    this.stats = {
      inputsSent: 0,
      inputsDropped: 0,
      inputsDelivered: 0,
      snapshotsSent: 0,
      snapshotsDropped: 0,
      snapshotsDelivered: 0,
    };
  }

  /**
   * Datagram wejścia. `dropEvery` z planu opisuje wyłącznie migawki, więc ten
   * kanał domyślnie nie gubi nic. `dropInputEvery` zaczyna serię zguby długą na
   * `dropInputBurst` datagramów: pojedynczą i podwójną stratę zakrywa
   * redundancja trzech ramek, więc dopiero seria trzech zabiera pokojowi ramkę
   * na dobre — i to jest jedyny rozjazd, który ten projekt w ogóle dopuszcza.
   */
  sendInput(nowMs, datagram) {
    this.stats.inputsSent += 1;
    const since = this.dropInputEvery > 0 ? this.stats.inputsSent % this.dropInputEvery : -1;
    if (since >= 0 && since < this.dropInputBurst) {
      this.stats.inputsDropped += 1;
      return false;
    }
    this.#enqueue('input', nowMs, datagram);
    return true;
  }

  /** Migawka ginie co `dropEvery`-tą. Zwraca, czy poszła w świat. */
  sendSnapshot(nowMs, snapshot) {
    this.stats.snapshotsSent += 1;
    if (this.dropEvery > 0 && this.stats.snapshotsSent % this.dropEvery === 0) {
      this.stats.snapshotsDropped += 1;
      return false;
    }
    this.#enqueue('snapshot', nowMs, snapshot);
    return true;
  }

  #enqueue(kind, nowMs, payload) {
    this.queue.push({ kind, payload, arrivesAtMs: nowMs + this.oneWayMs });
  }

  /** Wszystko danego rodzaju, co dotarło do `nowMs`, w kolejności nadania. */
  deliver(kind, nowMs) {
    const ready = [];
    this.queue = this.queue.filter((item) => {
      if (item.kind !== kind || item.arrivesAtMs > nowMs + EPS) return true;
      ready.push(item.payload);
      return false;
    });
    if (kind === 'input') this.stats.inputsDelivered += ready.length;
    if (kind === 'snapshot') this.stats.snapshotsDelivered += ready.length;
    return ready;
  }
}

/**
 * Model serwerowego bufora wejść — przepisany z `InputBuffer` w
 * `crates/tank-server/src/room.rs`: reguła rangi (`frames[0]` opisuje `tick`,
 * kolejne `tick - i`), okno `INPUT_LEAD`, pierścień `INPUT_RING` i
 * podstawianie ostatniego kierunku bez strzału, gdy ramki brakuje. Jedyna
 * różnica to kolejność testów odrzucenia: powtórkę sprawdzamy pierwszą, żeby
 * dało się ją policzyć osobno.
 */
export class InputBuffer {
  constructor() {
    this.ring = new Array(INPUT_RING).fill(null);
    this.lastApplied = null;
    this.lastFrame = { dir: -1, shoot: false };
    this.duplicatesSkipped = 0;
    /** Ile razy kopia z redundancji trafiła na tick już czekający w pierścieniu. */
    this.redundantCopies = 0;
    this.missingFrames = 0;
  }

  /**
   * Przyjmuje datagram i oddaje los każdej ramki po kolei: `accepted`,
   * `duplicate` (tick już wykonany), `ahead` (poza oknem `INPUT_LEAD`) albo
   * `old` (starsze niż pierścień). Wynik jest po to, żeby test numeracji
   * ticków mógł sprawdzić los ramki PODSTAWOWEJ, a nie tylko efekt końcowy.
   */
  accept(datagram, serverTick) {
    return datagram.frames.map((frame, rank) => {
      const tick = (datagram.tick - rank) >>> 0;
      const offset = serialDiff(tick, serverTick);
      const alreadyApplied = this.lastApplied !== null
        && serialDiff(tick, this.lastApplied) <= 0;
      if (alreadyApplied) {
        this.duplicatesSkipped += 1;
        return 'duplicate';
      }
      if (offset > INPUT_LEAD) return 'ahead';
      if (offset <= -INPUT_RING) return 'old';
      const slot = tick % INPUT_RING;
      const current = this.ring[slot];
      if (current?.tick === tick) this.redundantCopies += 1;
      const replace = current?.tick === tick ? rank < current.rank : true;
      if (replace) this.ring[slot] = { tick, rank, frame };
      return 'accepted';
    });
  }

  take(tick) {
    const slot = tick % INPUT_RING;
    const buffered = this.ring[slot];
    let frame;
    if (buffered?.tick === tick) {
      this.ring[slot] = null;
      this.lastFrame = buffered.frame;
      frame = buffered.frame;
    } else {
      // Brak ramki: kierunek trwa dalej, ale strzał jest zdarzeniem
      // wciśnięcia, więc się nie powtarza.
      this.missingFrames += 1;
      frame = { dir: this.lastFrame.dir, shoot: false };
    }
    this.lastApplied = tick;
    return frame;
  }
}

/**
 * Migawka czołgu w kształcie, jaki oddaje `NetCodec.decodeSnapshot`. Pozycja
 * startowa jest tak dobrana, by trasy testów nie opierały się o krawędź pola:
 * pod ścianą ruch jest zerowy po obu stronach łącza i zamiast pokazywać
 * rozjazd, maskowałby go.
 */
const startTank = () => ({
  id: 1,
  x: 48,
  y: 16,
  kind: 0,
  dir: 1,
  moving: false,
  tier: 0,
  armorHits: 1,
  shielded: false,
  frozen: false,
  blinking: false,
  flashing: false,
});

/**
 * Dwa rdzenie na tej samej pustej planszy. `step(frame)` to jedna klatka
 * klienta: wykonanie wejścia lokalnie, wysyłka przez kodek, nadrobienie
 * ticków serwera, których czas nadszedł, i uzgodnienie migawek, które właśnie
 * dotarły. Zwraca listę pomiarów tej klatki — po jednym na uzgodnienie oraz
 * jeden na krok wygładzania.
 *
 * `seed` nie steruje losowością (harness jej nie ma) — ustawia numer ticku,
 * od którego startuje gra, żeby test chodził po tych samych ścieżkach
 * arytmetyki seryjnej co żywa sesja, a nie po wyzerowanym liczniku.
 */
export function createPredictionHarness({ link, seed = 0 }) {
  const codec = createCodec();
  const cells = new Uint8Array(GRID * GRID); // pusta plansza
  const spawn = startTank();
  const startTick = seed >>> 0;

  const clientCore = new PredictionCore(cells, spawn.id);
  const controller = createPredictionController({ core: clientCore });
  controller.start(startTick, spawn);

  const serverCore = new PredictionCore(cells, spawn.id);
  serverCore.reset(startTick, spawn, false);
  const buffer = new InputBuffer();

  // Pokój wykonuje tick T trzy ticki po tym, jak dociera datagram o tagu T —
  // dokładnie tyle wyprzedzenia daje `leadTicksForRtt` z `session.js`
  // (`INPUT_LEAD_MARGIN_TICKS`), co potwierdza test okna ticków. Ten margines
  // jest zarazem oknem, w którym redundancja zdąży nadgonić zgubiony datagram.
  const serverLagMs = link.oneWayMs + 3 * TICK_MS;
  const wallMs = (tick) => serialDiff(tick, startTick) * TICK_MS;

  let clientTick = startTick;
  let serverTick = startTick;
  const clientShotLabels = [];
  const serverShotLabels = [];
  let inputHistory = [];
  let previousCorrection = { x: 0, y: 0 };

  const stats = {
    maxInputBytes: 0,
    reconciles: 0,
    corrections: 0,
    hardResets: 0,
    staleSnapshots: 0,
    shootFrames: 0,
    immediateShots: 0,
    get duplicateFramesSkipped() { return buffer.duplicatesSkipped; },
    get redundantCopies() { return buffer.redundantCopies; },
    get missingFrames() { return buffer.missingFrames; },
  };

  /**
   * Wejście na łączu wygląda dokładnie tak, jak je pakuje `session.js`:
   * datagram nosi numer ticku, w którym POKÓJ wykona ramkę, a lokalnie ta sama
   * ramka daje stan o etykiecie o jeden wyższej.
   */
  function sendInput(nowMs, sendTick, dir, shoot) {
    inputHistory.unshift({ dir, shoot: shoot ? 1 : 0 });
    inputHistory = inputHistory.slice(0, INPUT_REDUNDANCY);
    while (inputHistory.length < INPUT_REDUNDANCY) inputHistory.push({ dir: -1, shoot: 0 });
    const bytes = codec.input(
      sendTick,
      inputHistory.map((item) => item.dir),
      inputHistory.map((item) => item.shoot),
    );
    assert.ok(bytes.length <= MAX_INPUT_BYTES,
      `datagram wejścia ma ${bytes.length} B, limit to ${MAX_INPUT_BYTES} B`);
    stats.maxInputBytes = Math.max(stats.maxInputBytes, bytes.length);
    // Kodek WASM nie ma dekodera wejścia — to strona serwerowa — więc obok
    // bajtów (zmierzonych wyżej) łącze niesie tę samą treść w kształcie, jaki
    // serwer dostaje po `decode_input`.
    link.sendInput(nowMs, {
      tick: sendTick,
      frames: inputHistory.map((item) => ({ dir: item.dir, shoot: Boolean(item.shoot) })),
    });
  }

  /** Serwer nadrabia wszystkie ticki, których czas nadszedł do `nowMs`. */
  function runServer(nowMs) {
    for (;;) {
      const next = (serverTick + 1) >>> 0;
      const dueAtMs = wallMs(next) + serverLagMs;
      if (dueAtMs > nowMs + EPS) return;
      for (const datagram of link.deliver('input', dueAtMs)) {
        buffer.accept(datagram, serverTick);
      }
      // Kolejność z `room.rs`: ramka na tick, który pokój WŁAŚNIE zaczyna,
      // potem krok rdzenia, dopiero potem inkrementacja licznika. Migawka
      // niesie licznik PO inkrementacji, czyli etykietę powstałego stanu —
      // i pod tą samą etykietą klient trzyma swój krok, więc uzgodnienie
      // porównuje stany po tym samym wejściu.
      const frame = buffer.take(serverTick);
      serverCore.step(frame.dir, frame.shoot, []);
      serverTick = next;
      // Etykieta stanu po kroku — tu ma wypaść strzał, który klient przewidział
      // w klatce o tym samym numerze.
      if (frame.shoot) serverShotLabels.push(serverTick);
      if (serialDiff(serverTick, startTick) % SNAPSHOT_EVERY === 0) {
        link.sendSnapshot(dueAtMs, { tick: serverTick, localTank: serverCore.view().tank });
      }
    }
  }

  return {
    stats,

    step(frame) {
      clientTick = (clientTick + 1) >>> 0;
      const nowMs = wallMs(clientTick);
      const dir = Number.isInteger(frame.dir) && frame.dir >= -1 && frame.dir <= 3
        ? frame.dir
        : -1;
      const shoot = Boolean(frame.shoot);

      // 1. Klient wykonuje wejście natychmiast i dopiero potem je wysyła.
      // Krok kończy się etykietą `clientTick`, więc pokój ma wykonać tę ramkę
      // na ticku o jeden niższym — i tym numerem znakujemy datagram.
      sendInput(nowMs, (clientTick - 1) >>> 0, dir, shoot);
      const predicted = controller.tick(clientTick, { dir, shoot }, []);
      if (shoot) {
        stats.shootFrames += 1;
        clientShotLabels.push(clientTick);
        if (predicted.bullets.length > 0) stats.immediateShots += 1;
      }

      // 2. Serwer wykonuje to samo wejście dopiero po dostarczeniu.
      runServer(nowMs);

      // 3. Uzgodnienie migawek, które właśnie dotarły.
      const results = [];
      let installed = false;
      for (const snapshot of link.deliver('snapshot', nowMs)) {
        const outcome = controller.reconcile(snapshot);
        stats.reconciles += 1;
        if (outcome.stale) stats.staleSnapshots += 1;
        if (outcome.hard) stats.hardResets += 1;
        if (outcome.corrected && !outcome.hard) {
          stats.corrections += 1;
          installed = true;
        }
        results.push({ errorPx: outcome.errorPx });
      }

      // 4. Jedno `view()` na klatkę — zużywa krok wygładzania.
      // Krok mierzymy hipotenuzą, czyli ostrzej, niż liczy go sam kontroler:
      // `prediction.js` dzieli korektę na klatki po większej ze współrzędnych
      // (metryka Czebyszewa), więc korekta ukośna mogłaby przesunąć obraz o
      // √2 px przy progu 1 px. Ten pomiar taką sytuację złapie.
      const { visualCorrection } = controller.view();
      const stepPx = Math.hypot(
        visualCorrection.x - previousCorrection.x,
        visualCorrection.y - previousCorrection.y,
      );
      previousCorrection = { ...visualCorrection };
      // W klatce, w której korekta się instaluje, rdzeń skacze o ten sam
      // wektor w drugą stronę (`pendingOffset` w prediction.js) i obraz stoi
      // w miejscu — krokiem wizualnym są dopiero kolejne klatki dojazdu.
      // Klatkę instalacji pokrywa próg surowej korekty.
      results.push(installed ? { installedPx: stepPx } : { visualStepPx: stepPx });
      return results;
    },

    /** Czy każdy strzał pojawił się w tej samej klatce, bez czekania na serwer. */
    predictedShotWasImmediate() {
      return stats.shootFrames > 0 && stats.immediateShots === stats.shootFrames;
    },

    /**
     * Czy pokój odpalił każdy strzał w tym samym kroku, w którym przewidział
     * go klient. Porównujemy tylko strzały, które zdążył wykonać do końca
     * przebiegu — ostatnie ramki zostają w locie.
     */
    serverFiredInSameTick() {
      const fired = serverShotLabels.length;
      return fired > 0
        && clientShotLabels.slice(0, fired).every((label, i) => label === serverShotLabels[i]);
    },

    free() {
      controller.clear();
      serverCore.free();
      codec.free();
    },
  };
}
