import test from 'node:test';
import assert from 'node:assert/strict';
import * as wasm from '../pkg/tank_core.js';
import { loadCore } from './helpers/wasm.mjs';
import { createPredictionController } from '../js/net/prediction.js';
import { createNetworkState } from '../js/net/state.js';
import { createMultiplayerSession, TICK_MS } from '../js/net/session.js';

await loadCore();
const TOKEN = Array(16).fill(7);
const OTHER = Array(16).fill(8);
const welcome = (token = TOKEN, slot = 0) => ({ type: 'welcome', token, slot, version: 1 });
const room = (slot = 0) => ({ type: 'room', code: 'ABCD', stageIndex: 0, slot, peers: 2 });
const tank = { id: 1, kind: 0, x: 64, y: 64, dir: 0, moving: false, tier: 0,
  armorHits: 1, slideDir: 0, slideTicks: 0, shielded: false, frozen: false, blinking: false, flashing: false };
const full = (tick = 0) => ({ type: 'full', tick, cells: new Uint8Array(676), stageIndex: 0,
  stats: [{ slot: 0, tankId: 1, score: 0, lives: 3, tier: 0, connected: true }],
  dynamic: { tanks: [tank], bullets: [], powerups: [] }, eagleAlive: true, remainingKinds: [0] });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function fixture(t, options = {}) {
  let time = 0, id = 0;
  const timers = new Map(), transports = [], codecs = [], store = options.store ?? new Map();
  const clock = { now: () => time, jump: value => { time = value; }, setTimer: (fn, delay) => { timers.set(++id, { at: time + delay, fn }); return id; },
    clearTimer: key => timers.delete(key), async advance(ms) {
      const end = time + ms;
      for (;;) {
        const entry = [...timers].filter(([, value]) => value.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry) break;
        time = entry[1].at; timers.delete(entry[0]); entry[1].fn(); await flush();
      }
      time = end; await flush();
    } };
  const session = createMultiplayerSession({ endpoint: options.endpoint ?? 'https://example.test:443/game', ...clock,
    sessionStore: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) },
    codecFactory() {
      const codec = { protocolVersion: 1, free() { this.freed = true; },
        input: (tick, dirs, shoots) => ({ tick, dirs, shoots }) };
      for (const type of ['createRoom', 'joinRoom', 'setStage', 'start', 'togglePause', 'continueSolo', 'leave', 'ping']) codec[type] = value => ({ type, value });
      codecs.push(codec); return codec;
    },
    transportFactory({ codec }) {
      const listeners = new Map();
      const transport = { token: null, inputs: [], writes: [], closed: false,
        connect(token) { this.token = token; return options.connect?.(this) ?? Promise.resolve(); },
        on(type, fn) { listeners.set(type, fn); return () => listeners.delete(type); },
        emit(type, value) { listeners.get(type)?.(value); },
        sendReliable(value) { this.writes.push(value); return options.send?.(value) ?? Promise.resolve(true); },
        sendInput(value) { this.inputs.push(value); return Promise.resolve(true); },
        close() { this.closed = true; codec.free(); } };
      transports.push(transport); return transport;
    },
    predictionFactory: ({ cells, tankId }) => {
      const prediction = createPredictionController({ core: new wasm.PredictionCore(cells, tankId) });
      const reconcile = prediction.reconcile;
      prediction.reconcile = value => { const result = reconcile(value); options.corrections?.push(result); return result; };
      return prediction;
    },
    stateFactory: createNetworkState,
  });
  t.after(async () => { const leaving = session.leave(); await clock.advance(2001); await leaving; });
  return { session, transports, codecs, store, clock, timers, async connected() {
    const pending = session.connect(); const tr = transports.at(-1); await flush(); tr.emit('reliable', welcome());
    await pending; tr.emit('reliable', room()); return tr;
  }, async playing(tick = 0) { const tr = await this.connected(); tr.emit('reliable', full(tick)); return tr; } };
}

test('connect czeka na Welcome; świeży slot pochodzi z Room', async t => {
  const f = fixture(t); let done = false;
  const pending = f.session.connect().then(value => { done = true; return value; });
  await flush(); assert.equal(done, false);
  f.transports[0].emit('reliable', welcome());
  assert.deepEqual(await pending, { restored: false });
  assert.equal(f.session.status().slot, null);
  f.transports[0].emit('reliable', room(1));
  assert.equal(f.session.status().slot, 1);
  assert.equal(await f.session.setStage(2), false);
});

test('token izoluje znormalizowany endpoint i restore blokuje create/join', async t => {
  const a = fixture(t); await a.connected();
  const b = fixture(t, { store: a.store, endpoint: 'https://EXAMPLE.test/game' });
  const pending = b.session.connect(); const tr = b.transports[0];
  assert.deepEqual([...tr.token], TOKEN); tr.emit('reliable', welcome(TOKEN, 1));
  assert.deepEqual(await pending, { restored: true });
  assert.equal(await b.session.createRoom(0), false); assert.equal(await b.session.joinRoom('EFGH'), false);
  tr.emit('reliable', room(1)); assert.equal(b.session.status().kind, 'lobby');
  const c = fixture(t, { store: a.store, endpoint: 'https://other.test/game' });
  const cp = c.session.connect(); assert.equal(c.transports[0].token, null);
  c.transports[0].emit('reliable', welcome()); await cp;
});

test('storage odmawiający dostępu nie blokuje sesji', async t => {
  const store = { get() { throw Error('denied'); }, set() { throw Error('denied'); }, delete() { throw Error('denied'); } };
  await fixture(t, { store }).connected();
});

test('brak Welcome ma skończony timeout, późny Welcome niczego nie otwiera', async t => {
  const f = fixture(t); const pending = f.session.connect(); const rejected = assert.rejects(pending, /POLACZEN/);
  await f.clock.advance(10000); await rejected;
  f.transports[0].emit('reliable', welcome());
  assert.equal(f.session.status().kind, 'error'); assert.equal(await f.session.createRoom(0), false);
});

test('leave anuluje handshake, najpierw wysyła Leave i ignoruje późne promise', async t => {
  let finish; const f = fixture(t, { connect: () => new Promise(resolve => { finish = resolve; }) });
  const pending = f.session.connect(); const rejected = assert.rejects(pending, /ANULOWANO/);
  await f.session.leave(); await rejected; finish(); await flush();
  f.transports[0].emit('reliable', welcome());
  assert.equal(f.session.status().kind, 'idle'); assert.equal(await f.session.createRoom(0), false);
  const g = fixture(t); const tr = await g.connected(); await g.session.leave();
  assert.equal(tr.writes.at(-1).type, 'leave'); assert.equal(tr.closed, true); assert.equal(g.store.size, 0);
});

test('wolne Leave ma limit i nie zamyka następnego transportu', async t => {
  const f = fixture(t, { send: value => value.type === 'leave' ? new Promise(() => {}) : Promise.resolve(true) });
  const old = await f.connected(); const leaving = f.session.leave();
  const pending = f.session.connect(); f.transports[1].emit('reliable', welcome()); await pending;
  await f.clock.advance(2000); await leaving;
  assert.equal(old.closed, true); assert.equal(f.transports[1].closed, false);
});

test('reconnect lobby ma świeży codec, ten sam token i absolutny deadline mimo Welcome', async t => {
  const f = fixture(t); const old = await f.connected(); old.emit('closed');
  await f.clock.advance(250); const tr = f.transports[1];
  assert.equal(f.session.status().kind, 'reconnecting'); assert.deepEqual([...tr.token], TOKEN);
  assert.notEqual(f.codecs[0], f.codecs[1]);
  tr.emit('reliable', welcome());
  await f.clock.advance(59750);
  assert.deepEqual(f.session.status(), { kind: 'error', message: 'UTRACONO POLACZENIE Z SERWEREM' });
});

test('świeży token podczas reconnect oznacza utratę pokoju', async t => {
  const f = fixture(t); (await f.connected()).emit('closed'); await f.clock.advance(250);
  f.transports[1].emit('reliable', welcome(OTHER));
  assert.equal(f.session.status().kind, 'error'); assert.equal(await f.session.createRoom(0), false);
});

for (const phase of [{ type: 'pause', paused: true, bySlot: 1 }, { type: 'stageCleared', rows: [] }, { type: 'gameOver' }]) {
  test(`restore Full czeka na fazę ${phase.type}`, async t => {
    const f = fixture(t); (await f.playing()).emit('closed'); await f.clock.advance(250);
    const tr = f.transports[1]; tr.emit('reliable', welcome()); tr.emit('reliable', full(50));
    f.session.tick({ shoot: true }, f.clock.now()); assert.equal(tr.inputs.length, 0);
    tr.emit('reliable', phase);
    assert.equal(f.session.status().kind, { pause: 'paused', stageCleared: 'cleared', gameOver: 'gameover' }[phase.type]);
  });
}

test('fazy przed Full oraz StageStart przed nowym Full nie wysyłają starego świata', async t => {
  const f = fixture(t); const tr = await f.connected();
  for (const type of ['pause', 'stageCleared', 'gameOver']) tr.emit('reliable', { type, paused: false, rows: [] });
  assert.equal(f.session.status().kind, 'lobby');
  tr.emit('reliable', full()); tr.emit('reliable', { type: 'stageStart', tick: 500, stageIndex: 1 });
  f.session.tick({ shoot: true }, 0); assert.equal(tr.inputs.length, 0);
  tr.emit('reliable', full(500)); f.session.tick({ dir: 1 }, 0);
  assert.equal(tr.inputs[0].tick, 501);
});

test('Gone jest dostępne tylko w pauzie; continueSolo ma jawny wynik zapisu', async t => {
  const f = fixture(t); const tr = await f.playing(); tr.emit('reliable', { type: 'peer', event: 'gone', slot: 1 });
  assert.equal(f.session.status().kind, 'playing');
  tr.emit('reliable', { type: 'pause', paused: true, bySlot: 1 }); tr.emit('reliable', { type: 'peer', event: 'gone', slot: 1 });
  assert.equal(f.session.status().kind, 'peer-gone'); assert.equal(await f.session.continueSolo(), true);
});

for (const [code, message] of [[1, 'POKOJ NIE ISTNIEJE'], [2, 'POKOJ JEST PELNY'], [3, 'ZAKTUALIZUJ GRE ODSWIEZ STRONE'],
  [4, 'NIEPOPRAWNE ZADANIE'], [5, 'TYLKO ZALOZYCIEL MOZE TO ZROBIC'], [6, 'POKOJ ZOSTAL ZAMKNIETY'], [7, 'GRA JUZ TRWA'], [99, 'BLAD SERWERA']]) {
  test(`polski komunikat błędu ${code} unieważnia komendy`, async t => {
    const f = fixture(t); const tr = await f.connected(); tr.emit('reliable', { type: 'error', code });
    assert.deepEqual(f.session.status(), { kind: 'error', message }); assert.equal(await f.session.createRoom(0), false);
  });
}

test('60Hz niezależne od renderu, rzeczywiste ticki redundantne i natychmiastowe audio WASM', async t => {
  const f = fixture(t); const tr = await f.playing(40);
  f.session.tick({ dir: 1, shoot: true }, 0);
  assert.equal(tr.inputs[0].tick, 41);
  assert.deepEqual(f.session.drainSounds(), ['shoot']); assert.deepEqual(f.session.drainSounds(), []);
  for (let n = 1; n <= 120; n++) f.session.tick({ dir: 1 }, n * TICK_MS / 2);
  // Cisza migawek ogranicza ekstrapolację po 250ms.
  assert.ok(tr.inputs.length <= 17);
  assert.deepEqual(tr.inputs[1], { tick: 42, dirs: [1, 1, -1], shoots: [0, 1, 0] });
  assert.equal(f.session.view(0).tanks[0].rect.x > 64, true); f.session.advanceRender(0);
});

for (const [rtt, expectedTick] of [[0, 101], [1, 102], [25, 103], [150, 110]]) {
  test(`RTT ${rtt}ms: strzał ma tylko jeden tick marginesu ponad czas transmisji`, async t => {
    const f = fixture(t); const tr = await f.connected();
    const ping = tr.writes.find(value => value.type === 'ping');
    await f.clock.advance(rtt);
    tr.emit('reliable', { type: 'pong', nonce: ping.value });
    tr.emit('reliable', full(100));
    f.session.tick({ dir: 1, shoot: true }, f.clock.now());
    assert.equal(tr.inputs[0].tick, expectedTick);
    assert.equal(tr.inputs[0].shoots[0], 1);
    assert.deepEqual(f.session.drainSounds(), ['shoot']);
  });
}

test('stall klienta wypełnia luki neutralnie, bez powtórzenia strzału', async t => {
  const f = fixture(t); const tr = await f.playing(0);
  f.session.tick({ dir: 1, shoot: true }, 0); f.session.drainSounds();
  f.session.tick({ dir: 2 }, 100);
  assert.deepEqual(tr.inputs.at(-1), { tick: 7, dirs: [2, -1, -1], shoots: [0, 0, 0] });
  assert.deepEqual(f.session.drainSounds(), []);
});

test('ticki u32, pause i nowa migawka po długim stallu zachowują ciągłość WASM', async t => {
  const f = fixture(t); const tr = await f.playing(0xffffffff);
  f.session.tick({ dir: 1 }, 0); assert.equal(tr.inputs[0].tick, 0);
  tr.emit('reliable', { type: 'pause', paused: true, bySlot: 0 });
  f.session.tick({ dir: 1, shoot: true }, 100); assert.equal(tr.inputs.length, 1);
  await f.clock.advance(3000); tr.emit('reliable', { type: 'pause', paused: false, bySlot: 0 });
  tr.emit('snapshot', { tick: 1000, remainingEnemies: 1, dynamic: full().dynamic });
  f.session.tick({ dir: 1 }, 3000); assert.equal(tr.inputs.at(-1).tick, 1001);
  assert.deepEqual(tr.inputs.at(-1).shoots, [0, 0, 0]);
});

test('Ping ma jeden nonce, timeout i koniec lifetime; fałszywy Pong nie zmienia lead', async t => {
  const f = fixture(t); const tr = await f.connected();
  const pings = () => tr.writes.filter(v => v.type === 'ping');
  assert.equal(pings().length, 1); await f.clock.advance(500); assert.equal(pings().length, 1);
  tr.emit('reliable', { type: 'pong', nonce: 987 }); await f.clock.advance(500); assert.equal(pings().length, 1);
  await f.clock.advance(1000); assert.equal(pings().length, 2);
  await f.session.leave(); const count = pings().length; await f.clock.advance(3000); assert.equal(pings().length, count);
});


test('RTT150: niezależny serwer konsumuje wejścia przed snapshotem, datagram mieści się w oknie0..8', async t => {
  const corrections = [];
  const f = fixture(t, { corrections }); const tr = await f.connected();
  const ping = tr.writes.find(value => value.type === 'ping');
  await f.clock.advance(150); tr.emit('reliable', { type: 'pong', nonce: ping.value });
  const core = new wasm.PredictionCore(new Uint8Array(676), 1);
  t.after(() => core.free()); core.reset(0, tank, false);
  const queued = new Map(), offsets = []; let lastDir = -1, steps = 0;
  const startAt = f.clock.now();
  const later = (fn, delay) => f.clock.setTimer(fn, delay);
  function serverStep() {
    const tick = core.view().tick;
    const frame = queued.get(tick) ?? { dir: lastDir, shoot: false };
    queued.delete(tick); lastDir = frame.dir;
    core.step(frame.dir, frame.shoot, []); steps++;
    if (steps % 2 === 0) {
      const value = { tick: core.view().tick, dynamic: { tanks: [core.view().tank], bullets: [], powerups: [] }, remainingEnemies: 1 };
      later(() => tr.emit('snapshot', value), 75);
    }
    if (steps < 90) later(serverStep, TICK_MS);
  }
  tr.sendInput = value => {
    tr.inputs.push(value);
    later(() => {
      const tick = core.view().tick;
      offsets.push((value.tick - tick) | 0);
      for (let rank = 0; rank < 3; rank++) {
        const inputTick = (value.tick - rank) >>> 0;
        const offset = (inputTick - tick) | 0;
        const old = queued.get(inputTick);
        if (offset >= 0 && offset <= 8 && (!old || rank < old.rank)) {
          queued.set(inputTick, { rank, dir: value.dirs[rank], shoot: Boolean(value.shoots[rank]) });
        }
      }
    }, 75);
    return Promise.resolve(true);
  };
  later(serverStep, TICK_MS);
  later(() => tr.emit('reliable', full()), 75);
  for (let n = 0; n < 65; n++) {
    await f.clock.advance(n === 0 ? 75 : TICK_MS);
    f.session.tick({ dir: 1 }, f.clock.now());
    // Po pierwszej sondzie utrzymujemy pomiar150ms, tak jak rzeczywisty Pong.
    for (const ping of tr.writes.filter(v => v.type === 'ping' && !v.scheduled)) {
      ping.scheduled = true;
      if (ping.value !== 1) later(() => tr.emit('reliable', { type: 'pong', nonce: ping.value }), 150);
    }
  }
  assert.ok(f.clock.now() > startAt + 1000);
  assert.ok(offsets.length >= 55);
  assert.ok(offsets.every(offset => offset >= 0 && offset <= 8), JSON.stringify(offsets));
  assert.ok(core.view().tank.x > 90);
  assert.ok(corrections.length >= 25);
  assert.ok(corrections.every(result => result.errorPx <= 4), JSON.stringify(corrections));
});

test('250ms to granica ciszy: nowa kotwica kasuje zaległy shoot i wznawia zegar', async t => {
  const f = fixture(t); const tr = await f.playing();
  f.session.tick({ dir: 1 }, 0);
  f.session.tick({ dir: 1 }, 250); const count = tr.inputs.length;
  f.session.tick({ dir: 1, shoot: true }, 251);
  f.session.tick({ dir: 1, shoot: true }, 1000);
  assert.equal(tr.inputs.length, count); assert.equal(f.session.status().kind, 'playing');
  await f.clock.advance(1000);
  tr.emit('snapshot', { tick: 60, dynamic: full().dynamic, remainingEnemies: 1 });
  f.session.tick({ dir: 1 }, 1000);
  assert.equal(tr.inputs.at(-1).tick, 61); assert.deepEqual(tr.inputs.at(-1).shoots, [0, 0, 0]);
});

test('powtórzony tick odświeża kotwicę bez cofania świata; starsza migawka nie odświeża', async t => {
  const f = fixture(t); const tr = await f.playing();
  f.session.tick({ dir: 1 }, 0);
  await f.clock.advance(200);
  tr.emit('snapshot', { tick: 0, dynamic: { ...full().dynamic, tanks: [{ ...tank, x: 200 }] }, remainingEnemies: 1 });
  f.session.tick({ dir: 1 }, 210);
  assert.ok(f.session.view(210).tanks[0].rect.x < 100);
  await f.clock.advance(200);
  f.session.tick({ dir: 1 }, 400);
  assert.ok(tr.inputs.at(-1).tick < 20);
  const count = tr.inputs.length;
  tr.emit('snapshot', { tick: 0xffffffff, dynamic: full().dynamic, remainingEnemies: 1 });
  f.session.tick({ dir: 1 }, 500);
  assert.equal(tr.inputs.length, count);
});

test('reconnect nie zaczyna od nowa60s po serii błędów transportu', async t => {
  const f = fixture(t, { connect: tr => tr.token ? Promise.reject(Error('offline')) : Promise.resolve() });
  (await f.connected()).emit('closed');
  await f.clock.advance(60000);
  assert.equal(f.session.status().kind, 'error');
  assert.ok(f.transports.length > 25); const count = f.transports.length;
  await f.clock.advance(5000); assert.equal(f.transports.length, count);
});

test('wersja protokołu odrzuca handshake; nieudany zapis komendy zwraca false', async t => {
  const f = fixture(t); const pending = f.session.connect(); const rejected = assert.rejects(pending, /ZAKTUALIZUJ/);
  f.transports[0].emit('reliable', { ...welcome(), version: 2 }); await rejected;
  const g = fixture(t, { send: () => Promise.resolve(false) }); const cp = g.session.connect();
  g.transports[0].emit('reliable', welcome()); await cp;
  assert.equal(await g.session.createRoom(0), false);
});

test('przeterminowany handshake nie może wygrać z opóźnionym timerem', async t => {
  const f = fixture(t); const pending = f.session.connect(); const rejected = assert.rejects(pending, /POLACZEN/);
  f.clock.jump(10001);
  f.transports[0].emit('reliable', welcome());
  await rejected; assert.equal(f.session.status().kind, 'error');
});

test('anulowanie przez listener connecting nie tworzy późnego transportu', async t => {
  const f = fixture(t);
  f.session.subscribe(status => { if (status.kind === 'connecting') void f.session.leave(); });
  await assert.rejects(f.session.connect(), /ANULOWANO/);
  assert.equal(f.transports.length, 0); assert.equal(f.session.status().kind, 'idle');
});

test('spóźniony restore Room nie przekracza absolutnego deadline', async t => {
  const f = fixture(t); (await f.connected()).emit('closed'); await f.clock.advance(250);
  const tr = f.transports[1]; tr.emit('reliable', welcome());
  f.clock.jump(60001); tr.emit('reliable', room());
  assert.equal(f.session.status().kind, 'error');
});

test('stall serwera: InputBuffer trzyma kierunek bez ponawiania shoot, klient wraca do okna', async t => {
  const f = fixture(t); const tr = await f.playing();
  const core = new wasm.PredictionCore(new Uint8Array(676), 1);
  t.after(() => core.free()); core.reset(0, tank, false);
  const queued = new Map(), offsets = []; let lastDir = -1, consumedShots = 0;
  tr.sendInput = value => {
    tr.inputs.push(value); const tick = core.view().tick;
    offsets.push((value.tick - tick) | 0);
    for (let rank = 0; rank < 3; rank++) {
      const inputTick = (value.tick - rank) >>> 0;
      const offset = (inputTick - tick) | 0; const old = queued.get(inputTick);
      if (offset >= 0 && offset <= 8 && (!old || rank < old.rank)) {
        queued.set(inputTick, { rank, dir: value.dirs[rank], shoot: Boolean(value.shoots[rank]) });
      }
    }
    return Promise.resolve(true);
  };
  function serverStep() {
    const tick = core.view().tick;
    const frame = queued.get(tick) ?? { dir: lastDir, shoot: false };
    queued.delete(tick); lastDir = frame.dir; if (frame.shoot) consumedShots++;
    core.step(frame.dir, frame.shoot, []);
  }
  function snapshot() {
    tr.emit('snapshot', { tick: core.view().tick, remainingEnemies: 1,
      dynamic: { tanks: [core.view().tank], bullets: [], powerups: [] } });
  }
  f.session.tick({ dir: 1, shoot: true }, f.clock.now()); f.session.drainSounds();
  for (let n = 0; n < 12; n++) {
    await f.clock.advance(TICK_MS); serverStep(); if (n % 2) snapshot();
    f.session.tick({ dir: 1 }, f.clock.now());
  }
  for (let n = 0; n < 48; n++) {
    await f.clock.advance(TICK_MS); f.session.tick({ dir: 1 }, f.clock.now());
  }
  assert.equal(core.view().tick, 12);
  const count = tr.inputs.length; f.session.tick({ shoot: true }, f.clock.now());
  assert.equal(tr.inputs.length, count);
  snapshot(); f.session.tick({ dir: 1 }, f.clock.now());
  const resumedAt = offsets.length - 1;
  for (let n = 0; n < 20; n++) {
    await f.clock.advance(TICK_MS); serverStep(); if (n % 2) snapshot();
    f.session.tick({ dir: 1 }, f.clock.now());
  }
  assert.ok(offsets.slice(resumedAt).every(offset => offset >= 0 && offset <= 8));
  assert.equal(consumedShots, 1);
  assert.ok(tr.inputs.slice(count).every(value => value.shoots.every(shoot => shoot === 0)));
  assert.deepEqual(f.session.drainSounds(), []);
});

test('restore Full → Pause → StageCleared pozwala wznowić pokój i zachowuje tally', async t => {
  const f = fixture(t); (await f.playing()).emit('closed'); await f.clock.advance(250);
  const tr = f.transports[1]; const rows = [{ slot: 0, tally: [{ kind: 0, count: 3 }], total: 300 }];
  tr.emit('reliable', welcome()); tr.emit('reliable', full(50));
  tr.emit('reliable', { type: 'pause', paused: true, bySlot: 1 });
  tr.emit('reliable', { type: 'stageCleared', rows });
  assert.equal(f.session.status().kind, 'cleared');
  assert.equal(f.session.status().paused, true);
  assert.equal(f.session.status().bySlot, 1);
  assert.deepEqual(f.session.status().rows, rows);
  assert.equal(await f.session.togglePause(), true);
  assert.equal(tr.writes.at(-1).type, 'togglePause');
  tr.emit('reliable', { type: 'pause', paused: false, bySlot: 0 });
  assert.equal(f.session.status().kind, 'cleared');
  assert.equal(f.session.status().paused, false);
  assert.deepEqual(f.session.status().rows, rows);
  assert.equal(f.session.view().phase, 'cleared');
  assert.deepEqual(f.session.view().tally, rows);
  f.session.tick({ dir: 1, shoot: true }, f.clock.now()); assert.equal(tr.inputs.length, 0);
  tr.emit('reliable', { type: 'stageStart', tick: 70, stageIndex: 1 });
  tr.emit('reliable', full(70));
  assert.equal(f.session.status().kind, 'playing'); assert.deepEqual(f.session.view().tally, []);
  f.session.tick({ dir: 1 }, f.clock.now()); assert.equal(tr.inputs.length, 1);
});

test('pauza podczas tally zachowuje podsumowanie; Gone i ContinueSolo nadal działają', async t => {
  const f = fixture(t); const tr = await f.playing(); const rows = [{ slot: 0, tally: [], total: 200 }];
  tr.emit('reliable', { type: 'stageCleared', rows });
  tr.emit('reliable', { type: 'pause', paused: true, bySlot: 1 });
  assert.equal(f.session.status().kind, 'cleared'); assert.equal(f.session.status().paused, true);
  assert.equal(f.session.view().phase, 'cleared');
  tr.emit('reliable', { type: 'peer', event: 'gone', slot: 1 });
  assert.equal(f.session.status().kind, 'peer-gone');
  assert.equal(f.session.view().phase, 'cleared');
  assert.equal(await f.session.continueSolo(), true);
  tr.emit('reliable', { type: 'pause', paused: false, bySlot: 0 });
  assert.equal(f.session.status().kind, 'cleared'); assert.equal(f.session.status().paused, false);
  assert.deepEqual(f.session.status().rows, rows);
  assert.deepEqual(f.session.view().tally, rows);
});

test('niepauzowane podsumowanie nie pozwala zatrzymać odliczania TogglePause', async t => {
  const f = fixture(t); const tr = await f.playing();
  tr.emit('reliable', { type: 'stageCleared', rows: [] });
  assert.equal(f.session.status().paused, false);
  const writesBefore = tr.writes.length;
  assert.equal(await f.session.togglePause(), false);
  assert.equal(tr.writes.length, writesBefore);
  tr.emit('reliable', { type: 'pause', paused: true, bySlot: 1 });
  assert.equal(await f.session.togglePause(), true);
  tr.emit('reliable', { type: 'pause', paused: false, bySlot: 0 });
  const writesAfterResume = tr.writes.length;
  assert.equal(await f.session.togglePause(), false);
  assert.equal(tr.writes.length, writesAfterResume);
  assert.equal(f.session.status().kind, 'cleared');
});

import { createTransport } from '../js/net/transport.js';
import { deferred, FakeWebTransport } from './helpers/fake-webtransport.mjs';
import { stepClient } from '../js/client-runtime.js';
for (const welcomeFirst of [true, false]) {
  test(`real transport: connect czeka na Hello i Welcome, welcomeFirst=${welcomeFirst}`, async t => {
    const hello = deferred();
    const fake = new FakeWebTransport({ onReliableWrite: (_bytes, index) => index === 0 ? hello.promise : undefined });
    const codec = { ...fake.codec(), protocolVersion: 1,
      pushReliable: () => [welcome()], ping: () => Uint8Array.of(0x18),
      createRoom: () => Uint8Array.of(0x11), joinRoom: () => Uint8Array.of(0x12), leave: () => Uint8Array.of(0x17) };
    const session = createMultiplayerSession({ endpoint: 'https://example.test',
      codecFactory: () => codec, transportFactory: () => createTransport({ codec,
        url: 'https://example.test', createWebTransport: () => fake }),
      predictionFactory() { throw Error('unexpected prediction'); }, stateFactory: createNetworkState });
    t.after(() => session.leave());
    let settled = false;
    const pending = session.connect().then(value => { settled = true; return value; });
    await fake.flush();
    if (welcomeFirst) fake.pushReliable(Uint8Array.of(1)); else hello.resolve();
    await fake.flush();
    assert.equal(settled, false);
    assert.equal(await session.createRoom(0), false);
    assert.equal(fake.reliableWrites.length, 1, 'bez Ping przed pełną gotowością');
    if (welcomeFirst) hello.resolve(); else fake.pushReliable(Uint8Array.of(1));
    assert.deepEqual(await pending, { restored: false });
    assert.equal(await session.createRoom(0), true);
    assert.equal(await session.joinRoom('ABCD'), true);
    assert.deepEqual(fake.reliableWrites.slice(1).map(bytes => bytes[0]), [0x18, 0x11, 0x12]);
  });
}
for (const failure of ['leave', 'write']) {
  test(`Welcome przed oczekującym Hello: ${failure} odrzuca connect i ignoruje spóźnione zakończenie`, async t => {
    const hello = deferred();
    const f = fixture(t, { connect: () => hello.promise });
    const pending = f.session.connect();
    const rejected = assert.rejects(pending, /POLACZEN/);
    f.transports[0].emit('reliable', welcome());
    if (failure === 'leave') await f.session.leave(); else hello.reject(Error('write failed'));
    await rejected;
    hello.resolve(); await flush();
    assert.equal(await f.session.createRoom(0), false);
    assert.equal(f.transports[0].writes.length, 0);
    assert.equal(f.session.status().kind, failure === 'leave' ? 'idle' : 'error');
  });
}
for (const type of ['gameOver', 'stageCleared']) {
  test(`${type} zachowuje preceding reliable Fx przez sesję i pojedynczy drain runtime`, async t => {
    const f = fixture(t); const tr = await f.playing();
    tr.emit('reliable', { type: 'fx', tick: 0, shooterIds: [], sounds: ['explode-player'],
      effects: [{ kind: 'bigboom', x: 64, y: 64 }] });
    tr.emit('reliable', { type, rows: [], stageIndex: 0 });
    const played = [];
    const app = { screen: type === 'gameOver' ? 'coop-gameover' : 'coop-cleared',
      consumesTextInput: () => false, step() {}, view: time => ({ screen: app.screen, coop: f.session.view(time) }) };
    const options = { app, multiplayer: f.session,
      input: { consumeAction: () => false, direction: () => null },
      audio: { play: sound => played.push(sound), setEngine() {} }, safeAudio: fn => fn() };
    stepClient(options, TICK_MS, 1);
    assert.deepEqual(played, ['explode-player']);
    assert.equal(f.session.view(1).effects.length, 1);
    stepClient(options, TICK_MS, 2);
    assert.deepEqual(played, ['explode-player']);
    f.session.tick({ dir: 1, shoot: true }, 2);
    assert.equal(tr.inputs.length, 0);
  });
}

for (const failure of ['leave', 'write', 'timeout']) {
  test(`produkcyjny transport: Welcome nie przeżywa ${failure} podczas zapisu Hello`, async t => {
    const hello = deferred();
    const fake = new FakeWebTransport({ onReliableWrite: (_bytes, index) => index === 0 ? hello.promise : undefined });
    const codec = { ...fake.codec(), protocolVersion: 1,
      pushReliable: () => [welcome()], ping: () => Uint8Array.of(0x18),
      createRoom: () => Uint8Array.of(0x11), leave: () => Uint8Array.of(0x17) };
    const session = createMultiplayerSession({ endpoint: 'https://example.test',
      codecFactory: () => codec, transportFactory: () => createTransport({ codec,
        url: 'https://example.test', createWebTransport: () => fake,
        writeTimeoutMs: failure === 'timeout' ? 25 : 1000 }),
      predictionFactory() { throw Error('unexpected prediction'); }, stateFactory: createNetworkState });
    t.after(async () => { hello.resolve(); await session.leave(); });
    const rejected = assert.rejects(session.connect(), /POLACZEN/);
    await fake.flush(); fake.pushReliable(Uint8Array.of(1)); await fake.flush();
    if (failure === 'leave') await session.leave();
    else if (failure === 'write') hello.reject(Error('Hello rejected'));
    await rejected;
    hello.resolve(); await fake.flush();
    assert.equal(await session.createRoom(0), false);
    assert.equal(fake.reliableWrites.length, 1, 'tylko Hello, bez Ping ani komend');
    assert.equal(fake.closeCalls, 1);
    assert.equal(fake.codecFreeCalls, 1);
    assert.equal(session.status().kind, failure === 'leave' ? 'idle' : 'error');
  });
}
