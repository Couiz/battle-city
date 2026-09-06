import test from 'node:test';
import assert from 'node:assert/strict';
import * as wasm from '../pkg/tank_core.js';
import { loadCore } from './helpers/wasm.mjs';
import { createCodec } from '../js/net/codec.js';
import { createMultiplayerSession, TICK_MS } from '../js/net/session.js';
import { createNetworkState } from '../js/net/state.js';
import { createPredictionController, MAX_RAW_CORRECTION_PX, MAX_VISUAL_STEP_PX } from '../js/net/prediction.js';

await loadCore();
const tank = { id: 1, kind: 0, x: 64, y: 64, dir: 0, moving: false, tier: 0,
  armorHits: 1, slideDir: 0, slideTicks: 0, shielded: false, frozen: false, blinking: false, flashing: false };

test('600 ticków WASM przy RTT150 i stracie10%: okno wejścia, predykcja i korekty', async t => {
  const metrics = await runLatency(t);
  assert.equal(metrics.serverSteps, 600);
  assert.ok(metrics.inputDelivered > 500);
  assert.equal(metrics.primaryAccepted, metrics.inputDelivered);
  assert.ok(metrics.consumedInputs > 580);
  assert.ok(metrics.distanceTravelled > 350);
  assert.ok(metrics.snapshotsDelivered > 250);
  assert.ok(metrics.reconciliations > 250);
  assert.ok(metrics.redundantConsumed > 40);
  assert.ok(metrics.missingConsumed > 0);
  assert.equal(metrics.inputDropped, Math.floor(metrics.inputSent / 10));
  assert.equal(metrics.snapshotDropped, 30);
  assert.equal(metrics.hardResets, 0);
  assert.ok(metrics.maxRawCorrection <= MAX_RAW_CORRECTION_PX, JSON.stringify(metrics));
  assert.ok(metrics.maxVisualStep <= MAX_VISUAL_STEP_PX + 1e-9, JSON.stringify(metrics));
  assert.equal(metrics.immediateShot, true);
  t.diagnostic(JSON.stringify(metrics));
});

// Model kontraktu prywatnego Rust InputBuffer (room.rs), nie drugi kodek wire.
// Testy natywne sprawdzają oryginalny bufor; tutaj działa ta sama kolejność/ranga.
class InputBufferModel {
  ring = Array(64).fill(null);
  lastApplied = null;
  lastFrame = { dir: -1, shoot: false };
  accept(packet, serverTick) {
    let primaryAccepted = false;
    for (let rank = 0; rank < 3; rank++) {
      const tick = (packet.tick - rank) >>> 0;
      const offset = (tick - serverTick) | 0;
      if (offset > 8 || offset <= -64
          || (this.lastApplied !== null && ((tick - this.lastApplied) | 0) <= 0)) continue;
      const old = this.ring[tick % 64];
      if (!old || old.tick !== tick || rank < old.rank) {
        this.ring[tick % 64] = { tick, rank, dir: packet.dirs[rank], shoot: Boolean(packet.shoots[rank]) };
        if (rank === 0) primaryAccepted = true;
      }
    }
    return primaryAccepted;
  }
  take(tick) {
    const cell = this.ring[tick % 64];
    this.lastApplied = tick;
    if (cell?.tick === tick) {
      this.ring[tick % 64] = null;
      this.lastFrame = { dir: cell.dir, shoot: cell.shoot };
      return { ...this.lastFrame, rank: cell.rank };
    }
    return { dir: this.lastFrame.dir, shoot: false, rank: null };
  }
}

class SimulatedLink {
  constructor({ oneWayMs = 75, jitterMs = 0 } = {}) {
    this.oneWayMs = oneWayMs;
    this.jitterMs = jitterMs;
  }
  time = 0;
  nextId = 0;
  timers = new Map();
  counts = { inputSent: 0, inputDropped: 0, inputDelivered: 0,
    snapshotSent: 0, snapshotDropped: 0, snapshotsDelivered: 0, reliableSent: 0, reliableDelivered: 0 };
  now = () => this.time;
  setTimer = (fn, delay) => {
    const id = ++this.nextId;
    this.timers.set(id, { at: this.time + delay, fn });
    return id;
  };
  clearTimer = id => this.timers.delete(id);
  send(kind, fn) {
    const ordinal = ++this.counts[`${kind}Sent`];
    if (kind !== 'reliable' && ordinal % 10 === 0) {
      this.counts[`${kind}Dropped`]++;
      return;
    }
    const jitter = kind === 'reliable' ? 0 : [-1, 0.5, 1, -0.5][ordinal % 4] * this.jitterMs;
    this.setTimer(() => {
      this.counts[kind === 'snapshot' ? 'snapshotsDelivered' : `${kind}Delivered`]++;
      fn();
    }, Math.max(0, this.oneWayMs + jitter));
  }
  async advanceTo(end) {
    for (;;) {
      const entry = [...this.timers].filter(([, value]) => value.at <= end + 1e-7)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!entry) break;
      this.time = entry[1].at;
      this.timers.delete(entry[0]);
      entry[1].fn();
      await Promise.resolve();
    }
    this.time = end;
    await Promise.resolve();
  }
}

async function runLatency(t, options) {
  const link = new SimulatedLink(options);
  const server = new wasm.PredictionCore(new Uint8Array(676), 1);
  server.reset(0, tank, false);
  const buffer = new InputBufferModel();
  const metadata = new WeakMap();
  const listeners = new Map();
  const metrics = { serverSteps: 0, reconciliations: 0, redundantConsumed: 0,
    missingConsumed: 0, primaryAccepted: 0, consumedInputs: 0, distanceTravelled: 0, hardResets: 0, maxRawCorrection: 0, maxVisualStep: 0,
    minInputOffset: Infinity, maxInputOffset: -Infinity, maxInputBytes: 0, immediateShot: false };
  let prediction, codec;
  const emit = (kind, value) => listeners.get(kind)?.(value);
  const session = createMultiplayerSession({ endpoint: 'https://latency.test/',
    now: link.now, setTimer: link.setTimer, clearTimer: link.clearTimer, sessionStore: null,
    codecFactory() {
      codec = createCodec();
      const input = codec.input, ping = codec.ping;
      codec.input = (tick, dirs, shoots) => {
        const bytes = input(tick, dirs, shoots);
        assert.ok(bytes.length <= 16);
        metrics.maxInputBytes = Math.max(metrics.maxInputBytes, bytes.length);
        metadata.set(bytes, { tick, dirs: [...dirs], shoots: [...shoots] });
        return bytes;
      };
      codec.ping = nonce => {
        const bytes = ping(nonce); metadata.set(bytes, { nonce }); return bytes;
      };
      return codec;
    },
    transportFactory: () => ({
      on(kind, fn) { listeners.set(kind, fn); return () => listeners.delete(kind); },
      connect() { return Promise.resolve(); },
      close() { codec.free(); },
      sendReliable(bytes) {
        const packet = metadata.get(bytes);
        link.send('reliable', () => {
          if (packet?.nonce !== undefined) link.send('reliable', () => emit('reliable', { type: 'pong', nonce: packet.nonce }));
        });
        return Promise.resolve(true);
      },
      sendInput(bytes) {
        const packet = metadata.get(bytes);
        link.send('input', () => {
          const offset = (packet.tick - server.view().tick) | 0;
          assert.ok(offset >= 0 && offset <= 8, `wejście ${packet.tick}, serwer ${server.view().tick}`);
          metrics.minInputOffset = Math.min(metrics.minInputOffset, offset);
          metrics.maxInputOffset = Math.max(metrics.maxInputOffset, offset);
          metrics.primaryAccepted += Number(buffer.accept(packet, server.view().tick));
        });
        return Promise.resolve(true);
      },
    }),
    predictionFactory: ({ cells, tankId }) => {
      prediction = createPredictionController({ core: new wasm.PredictionCore(cells, tankId) });
      const reconcile = prediction.reconcile;
      prediction.reconcile = value => {
        const result = reconcile(value);
        if (!result.ignored) {
          metrics.reconciliations++;
          metrics.hardResets += Number(result.hard);
          metrics.maxRawCorrection = Math.max(metrics.maxRawCorrection, result.errorPx);
        }
        return result;
      };
      return prediction;
    },
    stateFactory: createNetworkState,
  });
  t.after(async () => { await session.leave(); server.free(); });
  const connected = session.connect();
  link.send('reliable', () => emit('reliable', { type: 'welcome', token: Array(16).fill(7), slot: 0, version: 1 }));
  await link.advanceTo(link.oneWayMs); await connected;
  await link.advanceTo(3 * link.oneWayMs); // Ping/Pong ustala RTT przed startem.
  const origin = link.now();
  link.send('reliable', () => emit('reliable', { type: 'room', code: 'ABCD', stageIndex: 0, slot: 0, peers: 2 }));
  link.send('reliable', () => emit('reliable', { type: 'full', tick: 0, cells: new Uint8Array(676), stageIndex: 0,
    stats: [{ slot: 0, tankId: 1, score: 0, lives: 3, tier: 0, connected: true }],
    dynamic: { tanks: [tank], bullets: [], powerups: [] }, eagleAlive: true, remainingKinds: [0] }));
  function serverStep() {
    const frame = buffer.take(server.view().tick);
    if (frame.rank === null) { metrics.missingConsumed++; assert.equal(frame.shoot, false); }
    else if (frame.rank > 0) metrics.redundantConsumed++;
    if (frame.rank !== null) metrics.consumedInputs++;
    const before = server.view().tank;
    server.step(frame.dir, frame.shoot, []);
    const after = server.view().tank;
    metrics.distanceTravelled += Math.hypot(after.x - before.x, after.y - before.y);
    metrics.serverSteps++;
    if (metrics.serverSteps % 2 === 0) {
      const view = server.view();
      link.send('snapshot', () => emit('snapshot', { tick: view.tick, remainingEnemies: 1,
        dynamic: { tanks: [view.tank], bullets: view.bullets, powerups: [] } }));
    }
    if (metrics.serverSteps < 600) link.setTimer(serverStep, TICK_MS);
  }
  link.setTimer(serverStep, TICK_MS);
  let firstInput = true;
  for (let n = 1; n <= 600; n++) {
    await link.advanceTo(origin + n * TICK_MS);
    if (session.status().kind === 'playing') {
      const beforeDelivery = link.counts.inputDelivered;
      // Prostokąt w otwartym terenie, bez nieprzewidywalnych kolizji z obcymi.
      session.tick({ dir: [1, 2, 3, 0][Math.floor((n - 1) / 100) % 4], shoot: firstInput || n % 30 === 0 }, link.now());
      if (firstInput) {
        assert.equal(beforeDelivery, 0);
        assert.equal(link.counts.inputDelivered, 0);
        assert.equal(server.view().bullets.length, 0);
        assert.ok(prediction.view().bullets.length > 0);
        assert.ok(session.drainSounds().includes('shoot'));
        metrics.immediateShot = true;
        firstInput = false;
      } else session.drainSounds();
      const before = prediction.view().visualCorrection;
      session.advanceRender(link.now());
      const after = prediction.view().visualCorrection;
      metrics.maxVisualStep = Math.max(metrics.maxVisualStep, Math.hypot(after.x - before.x, after.y - before.y));
    }
  }
  // Odbiór końcowych datagramów nie przesuwa zegara zatrzymanego serwera.
  await link.advanceTo(origin + 600 * TICK_MS + 150);
  assert.equal(server.view().tick, 600);
  assert.equal(link.counts.reliableSent, link.counts.reliableDelivered);
  return { ...metrics, ...link.counts };
}

for (const oneWayMs of [2, 75]) {
  test(`jeden tick marginesu: RTT${oneWayMs * 2}, jitter8ms i 10% strat nie spóźniają głównych wejść`, async t => {
    const metrics = await runLatency(t, { oneWayMs, jitterMs: 8 });
    t.diagnostic(JSON.stringify(metrics));
    assert.equal(metrics.primaryAccepted, metrics.inputDelivered);
    assert.equal(metrics.inputDelivered, metrics.inputSent - Math.floor(metrics.inputSent / 10));
    assert.ok(metrics.consumedInputs > 580);
    assert.equal(metrics.hardResets, 0);
    assert.ok(metrics.maxRawCorrection <= 4);
    assert.ok(metrics.maxVisualStep <= 1 + 1e-9);
    assert.equal(metrics.immediateShot, true);
  });
}

test('znana korekta diagonalna WASM rzeczywiście wygasa krokiem euklidesowym ≤1px', t => {
  const prediction = createPredictionController({ core: new wasm.PredictionCore(new Uint8Array(676), 1) });
  t.after(() => prediction.clear());
  prediction.start(0, tank);
  prediction.tick(0, { dir: -1, shoot: false });
  const result = prediction.reconcile({ tick: 1, localTank: { ...tank, x: 66.4, y: 67.2 } });
  assert.equal(result.hard, false);
  assert.ok(Math.abs(result.errorPx - 4) < 1e-4);
  let previous = prediction.view().visualCorrection, maxStep = 0, changed = 0;
  assert.ok(Math.hypot(previous.x, previous.y) > 3.99);
  for (let n = 0; n < 12; n++) {
    assert.deepEqual(prediction.view().visualCorrection, previous);
    prediction.advanceRender();
    const next = prediction.view().visualCorrection;
    const step = Math.hypot(next.x - previous.x, next.y - previous.y);
    if (step > 0) changed++;
    maxStep = Math.max(maxStep, step);
    assert.ok(step <= MAX_VISUAL_STEP_PX + 1e-9);
    previous = next;
  }
  assert.ok(changed >= 4);
  assert.equal(Math.hypot(previous.x, previous.y), 0);
  t.diagnostic(JSON.stringify({ errorPx: result.errorPx, maxStep, changed }));
});

test('model InputBuffer: ranga, granice okna i brak ponownego shoot przy luce', () => {
  const buffer = new InputBufferModel();
  buffer.accept({ tick: 10, dirs: [1, 2, 3], shoots: [1, 0, 0] }, 2);
  buffer.accept({ tick: 11, dirs: [0, 0, 0], shoots: [1, 0, 0] }, 2);
  assert.deepEqual(buffer.take(10), { dir: 1, shoot: true, rank: 0 });
  assert.deepEqual(buffer.take(11), { dir: 1, shoot: false, rank: null });
  buffer.accept({ tick: 10, dirs: [2, 2, 2], shoots: [1, 1, 1] }, 12);
  assert.deepEqual(buffer.take(12), { dir: 1, shoot: false, rank: null });
});
