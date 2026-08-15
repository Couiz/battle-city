// Harness numeracji ticków wejścia. W przeciwieństwie do `net-latency.mjs`
// nic tu nie jest wygodnie założone: numery ticków wychodzą z PRAWDZIWEJ
// fasady `js/net/session.js`, lecą przez sieć o zadanym RTT i trafiają do
// modelu serwerowego `InputBuffer` z `crates/tank-server/src/room.rs`. Pokój
// bierze ramkę na tick `T` przed inkrementacją licznika, więc `accept` widzi
// tick, który dopiero zostanie wykonany — i to on wyznacza okno `0..INPUT_LEAD`.
import { TICK_MS } from '../../js/constants.js';
import { createCodec } from '../../js/net/codec.js';
import { createMultiplayerSession } from '../../js/net/session.js';
import { InputBuffer, INPUT_LEAD } from './net-latency.mjs';

/** Porównania czasu na f64 — mniejsze niż jakikolwiek krok modelu. */
const EPS = 1e-9;

/** Migawki 30 Hz, czyli co drugi tick pokoju. */
const SNAPSHOT_EVERY = 2;

const emptyDynamic = () => ({ tanks: [], bullets: [], powerups: [] });

/**
 * Model stanu i predykcji: test mierzy numerację, nie fizykę. Zapamiętuje
 * etykietę, którą fasada nadaje LOKALNIE zastosowanej ramce — pokój wykona tę
 * samą ramkę w kroku kończącym się dokładnie taką etykietą.
 */
const stateStub = (labels) => () => ({
  applyReliable() {},
  applySnapshot() { return true; },
  tick(input) { labels.push(input.tick); },
  view: () => null,
});

/**
 * Przepuszcza fasadę sesji przez `ticks` klatek przy zadanym RTT i oddaje los
 * każdego wysłanego datagramu wejścia po stronie serwera.
 *
 * Oś czasu: `t = 0` to moment, w którym transport wypycha Hello (fasada mierzy
 * RTT właśnie od tej chwili). Welcome i Full wracają po pełnym obrocie, więc
 * gra zaczyna się w `t = rttMs`. Serwer tyka niezależnie od klienta, 60 Hz.
 */
export async function runSessionTickWindow({ rttMs, ticks = 600, serverStartTick = 1000 }) {
  const oneWayMs = rttMs / 2;
  const codec = createCodec();
  let nowMs = 0;

  // Kodek zostaje prawdziwy — podglądamy tylko tick, którym fasada znakuje
  // datagram, bo kodek WASM nie ma dekodera wejścia.
  const recordingCodec = Object.create(codec);
  const localLabels = [];
  const wireTags = [];
  let lastInput = null;
  let firstTag = null;
  let lastTag = null;
  recordingCodec.input = (tick, dirs, shoots) => {
    const bytes = codec.input(tick, dirs, shoots);
    firstTag ??= tick;
    lastTag = tick;
    wireTags.push(tick);
    lastInput = {
      tick,
      bytes: bytes.length,
      frames: [...dirs].map((dir, i) => ({ dir, shoot: Boolean(shoots[i]) })),
    };
    return bytes;
  };

  const listeners = new Map();
  const inputsInFlight = [];
  const snapshotsInFlight = [];
  const transport = {
    on(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return () => set.delete(listener);
    },
    emit(type, value) {
      for (const listener of listeners.get(type) ?? []) listener(value);
    },
    connect: async () => {},
    sendReliable: () => Promise.resolve(),
    sendInput() {
      inputsInFlight.push({ arrivesAtMs: nowMs + oneWayMs, datagram: lastInput });
      return Promise.resolve();
    },
    close() {},
  };

  const session = createMultiplayerSession({
    transportFactory: () => transport,
    codec: recordingCodec,
    predictionFactory: () => ({ clear() {} }),
    stateFactory: stateStub(localLabels),
    sessionStore: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimer: () => 0,
    clearTimer: () => {},
    now: () => nowMs,
    log: () => {},
  });

  const buffer = new InputBuffer();
  // Serwer wykonuje `serverStartTick` w chwili `t = 0` i tyka dalej 60 Hz.
  let nextServerTick = serverStartTick;
  const serverDueMs = (tick) => (tick - serverStartTick) * TICK_MS;
  const serverTickAt = (t) => serverStartTick + Math.floor(t / TICK_MS + EPS);

  const stats = {
    datagrams: 0,
    primary: { accepted: 0, duplicate: 0, ahead: 0, old: 0 },
    offsets: [],
    serverTicks: 0,
    ticksWithFrame: 0,
    maxInputBytes: 0,
  };

  function takeDue(queue, atMs) {
    const ready = [];
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i].arrivesAtMs <= atMs + EPS) ready.unshift(...queue.splice(i, 1));
    }
    return ready.sort((a, b) => a.arrivesAtMs - b.arrivesAtMs);
  }

  /** Pokój dogania do `untilMs`: przyjmuje wejścia, bierze ramkę, tyka. */
  function runServer(untilMs) {
    for (;;) {
      const dueAtMs = serverDueMs(nextServerTick);
      if (dueAtMs > untilMs + EPS) return;
      for (const { datagram } of takeDue(inputsInFlight, dueAtMs)) {
        stats.datagrams += 1;
        stats.maxInputBytes = Math.max(stats.maxInputBytes, datagram.bytes);
        stats.offsets.push(datagram.tick - nextServerTick);
        stats.primary[buffer.accept(datagram, nextServerTick)[0]] += 1;
      }
      const missedBefore = buffer.missingFrames;
      buffer.take(nextServerTick);
      // Pokrycie liczymy wyłącznie na tickach, które klient w ogóle zdążył
      // zaadresować: serwer tyka też przed handshakiem i po ostatniej klatce.
      if (firstTag !== null && nextServerTick >= firstTag && nextServerTick <= lastTag) {
        stats.serverTicks += 1;
        if (buffer.missingFrames === missedBefore) stats.ticksWithFrame += 1;
      }
      nextServerTick += 1;
      // Migawka niesie tick, który pokój wykona NASTĘPNY — dokładnie jak
      // `self.tick` po inkrementacji w `room.rs`.
      if ((nextServerTick - serverStartTick) % SNAPSHOT_EVERY === 0) {
        snapshotsInFlight.push({ arrivesAtMs: dueAtMs + oneWayMs, tick: nextServerTick });
      }
    }
  }

  await session.connect();
  // Welcome wraca po pełnym obrocie — stąd fasada zna RTT.
  nowMs = rttMs;
  transport.emit('reliable', {
    type: 'welcome', version: codec.protocolVersion, token: Uint8Array.of(7), slot: 0,
  });
  transport.emit('reliable', {
    type: 'full',
    state: {
      tick: serverTickAt(oneWayMs),
      stageIndex: 0,
      cells: new Uint8Array(4),
      stats: [{ slot: 0, tankId: 1, score: 0, lives: 3, tier: 0, connected: true }],
      dynamic: emptyDynamic(),
    },
  });

  for (let i = 0; i < ticks; i += 1) {
    nowMs = rttMs + i * TICK_MS;
    runServer(nowMs);
    for (const snapshot of takeDue(snapshotsInFlight, nowMs)) {
      transport.emit('snapshot', { tick: snapshot.tick, dynamic: emptyDynamic() });
    }
    session.tick({ dir: 1, shoot: i % 30 === 0 }, nowMs);
  }
  // Dokończ dostarczanie tego, co zostało w locie.
  runServer(nowMs + rttMs + TICK_MS);

  session.leave();
  codec.free();
  // Pokój wykonuje ramkę o tagu `T` w kroku, który kończy się licznikiem
  // `T + 1` (`take(self.tick)`, krok, `self.tick += 1`). Klient musi tę samą
  // ramkę zapisać w historii pod etykietą `T + 1` — inaczej uzgodnienie
  // porównuje stany różniące się o jeden tick wejścia.
  const misaligned = wireTags.filter((tag, i) => localLabels[i] !== tag + 1).length;
  return {
    stats,
    misalignedFrames: misaligned,
    sampleTagAndLabel: { tag: wireTags[0], label: localLabels[0] },
    minOffset: Math.min(...stats.offsets),
    maxOffset: Math.max(...stats.offsets),
    window: [0, INPUT_LEAD],
  };
}
