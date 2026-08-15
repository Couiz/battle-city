import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMultiplayerSession, TOKEN_KEY, INPUT_LEAD_MARGIN_TICKS, MAX_INPUT_LEAD_TICKS,
  leadTicksForRtt,
} from '../js/net/session.js';

const TOKEN = Uint8Array.of(1, 2, 3, 4);

/** Zegar z ręcznym przesuwaniem: timery odpalają się w kolejności terminów. */
function createClock() {
  let time = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimer: (fn, delay) => {
      const id = nextId++;
      timers.set(id, { at: time + delay, fn });
      return id;
    },
    clearTimer: (id) => { timers.delete(id); },
    async advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= end)
          .sort(([, a], [, b]) => a.at - b.at)[0];
        if (!due) break;
        const [id, timer] = due;
        timers.delete(id);
        time = Math.max(time, timer.at);
        timer.fn();
        // Próby reconnectu są asynchroniczne — dajmy im dojść do końca,
        // zanim odpalimy kolejny timer.
        await new Promise((resolve) => { setImmediate(resolve); });
      }
      time = end;
    },
  };
}

/** Atrapa transportu z Zadania 4: nagrywa wywołania, emituje zdarzenia. */
function createFakeTransport() {
  const listeners = new Map();
  const transport = {
    connectCalls: [],
    reliableWrites: [],
    inputWrites: [],
    closeCalls: 0,
    connectImpl: async () => {},
    on(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      return () => set.delete(listener);
    },
    emit(type, value) {
      for (const listener of listeners.get(type) ?? []) listener(value);
    },
    async connect(token) {
      transport.connectCalls.push(token);
      await transport.connectImpl(token);
    },
    sendReliable(bytes) { transport.reliableWrites.push(bytes); return Promise.resolve(); },
    sendInput(bytes) { transport.inputWrites.push(bytes); return Promise.resolve(); },
    close() { transport.closeCalls += 1; },
  };
  return transport;
}

/** Atrapa kodeka: ramki to zwykłe obiekty, walidacja kierunku jak w WASM. */
function createFakeCodec() {
  const codec = {
    protocolVersion: 1,
    inputCalls: [],
    input(tick, dirs, shoots) {
      for (const dir of dirs) {
        if (!Number.isInteger(dir) || dir < -1 || dir > 3) {
          throw new Error(`kierunek poza zakresem: ${dir}`);
        }
      }
      const call = { tick, dirs: [...dirs], shoots: [...shoots] };
      codec.inputCalls.push(call);
      return call;
    },
    hello: (token) => ({ cmd: 'hello', token }),
    createRoom: (stage) => ({ cmd: 'createRoom', stage }),
    joinRoom: (code) => ({ cmd: 'joinRoom', code }),
    setStage: (stage) => ({ cmd: 'setStage', stage }),
    start: () => ({ cmd: 'start' }),
    togglePause: () => ({ cmd: 'togglePause' }),
    continueSolo: () => ({ cmd: 'continueSolo' }),
    leave: () => ({ cmd: 'leave' }),
  };
  return codec;
}

/** Atrapa kontrolera predykcji — fasadę obchodzi tylko cykl życia rdzenia. */
function createFakePrediction(args) {
  return { args, clearCalls: 0, clear() { this.clearCalls += 1; } };
}

/** Atrapa modelu stanu z Zadania 5: nagrywa wywołania, oddaje sterowany widok. */
function createFakeState(args) {
  return {
    args,
    reliable: [],
    snapshots: [],
    tickCalls: [],
    viewCalls: [],
    resetCalls: 0,
    viewResult: { phase: 'playing' },
    applyReliable(message, nowMs) { this.reliable.push({ message, nowMs }); },
    applySnapshot(snapshot, nowMs) { this.snapshots.push({ snapshot, nowMs }); return true; },
    tick(input, nowMs) { this.tickCalls.push({ input, nowMs }); },
    view(nowMs) { this.viewCalls.push(nowMs); return this.viewResult; },
    reset() { this.resetCalls += 1; },
  };
}

function createFakeStore() {
  const items = new Map();
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => { items.set(key, String(value)); },
    removeItem: (key) => { items.delete(key); },
  };
}

function fixture() {
  const clock = createClock();
  const transport = createFakeTransport();
  const codec = createFakeCodec();
  const store = createFakeStore();
  const predictions = [];
  const states = [];
  const logs = [];
  const session = createMultiplayerSession({
    transportFactory: () => transport,
    codec,
    predictionFactory: (args) => {
      const prediction = createFakePrediction(args);
      predictions.push(prediction);
      return prediction;
    },
    stateFactory: (args) => {
      const state = createFakeState(args);
      states.push(state);
      return state;
    },
    sessionStore: store,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    now: clock.now,
    log: (...args) => logs.push(args),
  });
  return { session, transport, codec, store, predictions, states, logs, clock };
}

const welcome = (over = {}) => ({ type: 'welcome', version: 1, token: TOKEN, slot: 0, ...over });

function fullState({ tick = 40, tankId = 1, slot = 0 } = {}) {
  return {
    type: 'full',
    state: {
      tick,
      stageIndex: 0,
      cells: new Uint8Array(4),
      eagleAlive: true,
      remainingKinds: [],
      stats: [{ slot, tankId, score: 0, lives: 2, tier: 0, connected: true }],
      dynamic: { tanks: [{ id: tankId, x: 0, y: 0, kind: 0 }], bullets: [], powerups: [] },
    },
  };
}

async function playingFixture() {
  const parts = fixture();
  await parts.session.connect();
  parts.transport.emit('reliable', welcome());
  parts.transport.emit('reliable', fullState());
  return parts;
}

test('każdy tick wysyła bieżące i dwa poprzednie wejścia', async () => {
  const { session, codec, transport } = await playingFixture();
  session.tick({ dir: 1, shoot: true }, 1000);
  session.tick({ dir: 1, shoot: false }, 1017);
  session.tick({ dir: null, shoot: false }, 1034);
  assert.deepEqual(codec.inputCalls.at(-1), {
    tick: 43, dirs: [-1, 1, 1], shoots: [0, 0, 1],
  });
  assert.equal(transport.inputWrites.length, 3);
});

test('licznik ticków dogania migawki z wyprzedzeniem liczonym z RTT', async () => {
  const { session, codec, transport, states } = await playingFixture();
  // Handshake w tej atrapie jest natychmiastowy, więc RTT wychodzi zero i
  // wyprzedzenie schodzi do samego marginesu.
  const INPUT_LEAD_TICKS = leadTicksForRtt(0);
  assert.equal(INPUT_LEAD_TICKS, INPUT_LEAD_MARGIN_TICKS);
  session.tick({ dir: 0, shoot: false }, 1000);
  assert.equal(codec.inputCalls.at(-1).tick, 41);
  transport.emit('snapshot', { tick: 100, dynamic: { tanks: [], bullets: [], powerups: [] } });
  assert.equal(states[0].snapshots.at(-1).snapshot.tick, 100);
  session.tick({ dir: 0, shoot: false }, 1017);
  assert.equal(codec.inputCalls.at(-1).tick, 100 + INPUT_LEAD_TICKS);
  session.tick({ dir: 0, shoot: false }, 1034);
  assert.equal(codec.inputCalls.at(-1).tick, 100 + INPUT_LEAD_TICKS + 1);
  // Spóźniona, starsza migawka nie cofa licznika.
  transport.emit('snapshot', { tick: 90, dynamic: { tanks: [], bullets: [], powerups: [] } });
  session.tick({ dir: 0, shoot: false }, 1051);
  assert.equal(codec.inputCalls.at(-1).tick, 100 + INPUT_LEAD_TICKS + 2);
});

// Serwer przyjmuje wejście tylko w oknie `[tick, tick + 8]` swojego licznika i
// odrzuca spóźnione BEZ SŁOWA. Migawka, od której odbijamy licznik, jest w
// locie pół obrotu, a wejście leci kolejne pół — stałe wyprzedzenie czterech
// ticków wystarczało więc tylko do RTT około 67 ms, a wyżej gracz tracił
// sterowanie w ciszy.
test('wyprzedzenie wejść liczy się z RTT zmierzonego na handshake\'u', async () => {
  const { session, codec, transport, clock } = fixture();
  await session.connect();
  // Welcome wraca po pełnym obrocie — tyle właśnie ma zmierzyć fasada.
  await clock.advance(150);
  transport.emit('reliable', welcome());
  transport.emit('reliable', fullState({ tick: 40 }));

  session.tick({ dir: 1, shoot: false }, clock.now());
  transport.emit('snapshot', { tick: 100, dynamic: { tanks: [], bullets: [], powerups: [] } });
  session.tick({ dir: 1, shoot: false }, clock.now());
  assert.equal(leadTicksForRtt(150), 12);
  assert.equal(codec.inputCalls.at(-1).tick, 100 + leadTicksForRtt(150));
});

test('reconnect mierzy RTT od nowa', async () => {
  const { session, codec, transport, clock } = await playingFixture();
  transport.emit('closed');
  await clock.advance(250);
  assert.equal(session.status().kind, 'reconnecting');
  // Powrót po sieci wolniejszej niż poprzednia: welcome idzie 300 ms.
  await clock.advance(300);
  transport.emit('reliable', welcome());
  transport.emit('reliable', fullState({ tick: 500 }));
  transport.emit('snapshot', { tick: 700, dynamic: { tanks: [], bullets: [], powerups: [] } });
  session.tick({ dir: 1, shoot: false }, clock.now());
  // Surowe 18 + 3 przekracza zacisk, więc zostaje jego wartość.
  assert.equal(leadTicksForRtt(300), MAX_INPUT_LEAD_TICKS);
  assert.equal(codec.inputCalls.at(-1).tick, 700 + MAX_INPUT_LEAD_TICKS);
});

test('wyprzedzenie ma dolny margines i górny zacisk', () => {
  assert.equal(leadTicksForRtt(0), INPUT_LEAD_MARGIN_TICKS);
  assert.equal(leadTicksForRtt(-5), INPUT_LEAD_MARGIN_TICKS);
  assert.equal(leadTicksForRtt(Number.NaN), INPUT_LEAD_MARGIN_TICKS);
  assert.equal(leadTicksForRtt(50), 6);
  assert.equal(leadTicksForRtt(10_000), MAX_INPUT_LEAD_TICKS);
});

test('kierunek spoza -1..3 jest normalizowany, nie przepuszczany do kodeka', async () => {
  const { session, codec } = await playingFixture();
  session.tick({ dir: 9, shoot: true }, 1000);
  assert.deepEqual(codec.inputCalls.at(-1).dirs, [-1, -1, -1]);
  session.tick({ dir: 2, shoot: false }, 1017);
  assert.equal(codec.inputCalls.at(-1).dirs[0], 2);
});

// Datagram nosi tick, na którym pokój wykona ramkę; powstały z niej stan pokój
// oznacza numerem o jeden wyższym i pod tym samym numerem musi go trzymać
// historia predykcji — inaczej uzgodnienie porównuje stany różniące się o jedno
// wejście.
test('tick przekazuje modelowi etykietę stanu, a na drut idzie tick wykonania', async () => {
  const { session, states, codec } = await playingFixture();
  session.tick({ dir: 1, shoot: true }, 1000);
  assert.equal(codec.inputCalls.at(-1).tick, 41);
  assert.deepEqual(states[0].tickCalls[0], {
    input: { tick: 42, frame: { dir: 1, shoot: true } },
    nowMs: 1000,
  });
});

test('tick przed pierwszym full i poza statusem playing jest bez skutków', async () => {
  const { session, transport } = fixture();
  session.tick({ dir: 1, shoot: true }, 1000);
  await session.connect();
  transport.emit('reliable', welcome());
  session.tick({ dir: 1, shoot: true }, 1000);
  assert.equal(transport.inputWrites.length, 0);
});

test('pierwszy full tworzy predykcję i model stanu przez fabryki', async () => {
  const { transport, predictions, states } = await playingFixture();
  assert.equal(predictions.length, 1);
  assert.equal(predictions[0].args.tankId, 1);
  assert.deepEqual(predictions[0].args.cells, new Uint8Array(4));
  assert.equal(states.length, 1);
  assert.equal(states[0].args.slot, 0);
  assert.equal(states[0].args.prediction, predictions[0]);
  assert.equal(states[0].reliable[0].message.type, 'full');
  // Kolejny full używa istniejącego rdzenia — bez nowej fabryki i bez clear().
  transport.emit('reliable', fullState({ tick: 90 }));
  assert.equal(predictions.length, 1);
  assert.equal(states.length, 1);
  assert.equal(predictions[0].clearCalls, 0);
  assert.equal(states[0].reliable.at(-1).message.type, 'full');
});

test('zamknięcie w grze uruchamia reconnect z tokenem, nie nowy pokój', async () => {
  const { session, transport, clock } = fixture();
  await session.connect();
  transport.emit('reliable', welcome({ slot: 1 }));
  transport.emit('closed');
  await clock.advance(250);
  assert.equal(session.status().kind, 'reconnecting');
  assert.deepEqual(transport.connectCalls.at(-1), TOKEN);
});

test('reconnect ponawia próby z backoffem 250/500/1000/2000 ms', async () => {
  const { session, transport, clock } = await playingFixture();
  transport.connectImpl = () => Promise.reject(new Error('odmowa'));
  transport.emit('closed');
  const base = transport.connectCalls.length;
  await clock.advance(249);
  assert.equal(transport.connectCalls.length, base);
  await clock.advance(1);
  assert.equal(transport.connectCalls.length, base + 1);
  await clock.advance(500);
  assert.equal(transport.connectCalls.length, base + 2);
  await clock.advance(1000);
  assert.equal(transport.connectCalls.length, base + 3);
  await clock.advance(2000);
  assert.equal(transport.connectCalls.length, base + 4);
  await clock.advance(2000);
  assert.equal(transport.connectCalls.length, base + 5);
  assert.equal(session.status().kind, 'reconnecting');
});

test('własny reconnect wyczerpany po 60 s kończy się błędem połączenia', async () => {
  const { session, transport, clock } = fixture();
  await session.connect();
  transport.emit('reliable', welcome({ slot: 1 }));
  transport.emit('closed');
  await clock.advance(60_001);
  assert.deepEqual(session.status(), { kind: 'error', message: 'UTRACONO POLACZENIE Z SERWEREM' });
});

test('pełny stan w trakcie reconnectu przywraca grę i kasuje deadline', async () => {
  const { session, transport, clock, states, predictions } = await playingFixture();
  transport.emit('closed');
  await clock.advance(250);
  assert.equal(session.status().kind, 'reconnecting');
  transport.emit('reliable', welcome());
  transport.emit('reliable', fullState({ tick: 500 }));
  assert.equal(session.status().kind, 'playing');
  await clock.advance(120_000);
  assert.equal(session.status().kind, 'playing');
  assert.equal(states.length, 1);
  assert.equal(predictions.length, 1);
  assert.equal(predictions[0].clearCalls, 0);
});

test('zamknięcie przed welcome to błąd, nie reconnect', async () => {
  const { session, transport } = fixture();
  await session.connect();
  transport.emit('closed');
  assert.deepEqual(session.status(), { kind: 'error', message: 'UTRACONO POLACZENIE Z SERWEREM' });
});

test('fatalny błąd transportu w grze domyka sesję i wchodzi w reconnect', async () => {
  const { session, transport, clock, logs } = await playingFixture();
  transport.emit('error', new Error('zatruty strumień'));
  assert.equal(transport.closeCalls, 1);
  assert.equal(session.status().kind, 'reconnecting');
  assert.ok(logs.length >= 1);
  await clock.advance(250);
  assert.deepEqual(transport.connectCalls.at(-1), TOKEN);
});

test('nieudany pierwszy connect publikuje polski błąd i odrzuca się', async () => {
  const { session, transport } = fixture();
  transport.connectImpl = () => Promise.reject(new Error('brak sieci'));
  await assert.rejects(session.connect(), /brak sieci/);
  assert.deepEqual(session.status(), { kind: 'error', message: 'NIE UDALO SIE POLACZYC Z SERWEREM' });
});

test('leave w trakcie łączenia nie zamienia idle na błąd', async () => {
  const { session, transport } = fixture();
  let reject;
  transport.connectImpl = () => new Promise((_, rej) => { reject = rej; });
  const pending = session.connect();
  assert.equal(session.status().kind, 'connecting');
  session.leave();
  reject(new Error('transport zamknięty w trakcie łączenia'));
  await assert.rejects(pending, /transport zamknięty/);
  assert.equal(session.status().kind, 'idle');
});

test('connect czyta token z sessionStorage i podaje go transportowi', async () => {
  const { session, transport, store } = fixture();
  store.setItem(TOKEN_KEY, JSON.stringify([9, 8, 7]));
  await session.connect();
  assert.deepEqual(transport.connectCalls[0], Uint8Array.of(9, 8, 7));
});

test('uszkodzony zapis tokenu nie wybucha — connect idzie bez tokenu', async () => {
  const { session, transport, store } = fixture();
  store.setItem(TOKEN_KEY, '{nie-json');
  await session.connect();
  assert.equal(transport.connectCalls[0], null);
});

test('welcome zapisuje token wyłącznie w sessionStorage', async () => {
  const { session, transport, store } = fixture();
  await session.connect();
  transport.emit('reliable', welcome());
  assert.equal(store.getItem(TOKEN_KEY), JSON.stringify([1, 2, 3, 4]));
});

test('welcome ze złą wersją protokołu to błąd aktualizacji, zapisany token leci do kosza', async () => {
  const { session, transport, store } = fixture();
  await session.connect();
  // Najpierw poprawny welcome MUSI zapisać token — dopiero wtedy asercja
  // o kasowaniu ma prawdziwe pokrycie.
  transport.emit('reliable', welcome());
  assert.equal(store.getItem(TOKEN_KEY), JSON.stringify([1, 2, 3, 4]));
  transport.emit('reliable', welcome({ version: 2 }));
  assert.deepEqual(session.status(), { kind: 'error', message: 'ZAKTUALIZUJ GRE ODSWIEZ STRONE' });
  // Token starego protokołu jest bezużyteczny — gracz i tak musi odświeżyć
  // stronę, a rejoin nim skończyłby się kolejnym VersionMismatch.
  assert.equal(store.getItem(TOKEN_KEY), null);
  // Z pamięci też znika: zerwanie łącza po tym błędzie nie próbuje reconnectu.
  transport.emit('closed');
  assert.equal(session.status().kind, 'error');
});

test('room publikuje lobby tylko przed pierwszym stanem gry', async () => {
  const { session, transport } = fixture();
  await session.connect();
  transport.emit('reliable', welcome());
  transport.emit('reliable', { type: 'room', code: 'K7XM', stageIndex: 2, slot: 0, peers: 1 });
  assert.deepEqual(session.status(), { kind: 'lobby', code: 'K7XM', stageIndex: 2, slot: 0, peers: 1 });
  transport.emit('reliable', fullState());
  transport.emit('reliable', { type: 'room', code: 'K7XM', stageIndex: 2, slot: 0, peers: 2 });
  assert.equal(session.status().kind, 'playing');
});

test('gość buduje stan ze slotem z Room, nie z domyślnego Welcome', async () => {
  const { session, transport, states, predictions } = fixture();
  await session.connect();
  // Świeże Hello: Welcome niesie slot domyślny (0) — miarodajny jest dopiero
  // per-odbiorca slot z Room. Bez tego predykcja gościa prowadziła czołg hosta.
  transport.emit('reliable', welcome({ slot: 0 }));
  transport.emit('reliable', { type: 'room', code: 'K7XM', stageIndex: 0, slot: 1, peers: 2 });
  assert.equal(session.status().slot, 1);
  transport.emit('reliable', fullState({ slot: 1, tankId: 2 }));
  assert.equal(states[0].args.slot, 1);
  assert.equal(predictions[0].args.tankId, 2);
});

test('rejoin z tokenem trzyma slot z Welcome, Room per-odbiorca go nie psuje', async () => {
  const { session, transport, states, store } = fixture();
  store.setItem(TOKEN_KEY, JSON.stringify([...TOKEN]));
  await session.connect();
  // Welcome przy rejoinie niesie odzyskany slot; Room (jeśli w ogóle
  // przyjdzie) jest per-odbiorca, więc powtarza ten sam numer.
  transport.emit('reliable', welcome({ slot: 1 }));
  transport.emit('reliable', { type: 'room', code: 'K7XM', stageIndex: 0, slot: 1, peers: 2 });
  transport.emit('reliable', fullState({ slot: 1, tankId: 2 }));
  assert.equal(states[0].args.slot, 1);
});

test('wiadomości stanu przed pierwszym full są ignorowane', async () => {
  const { session, transport, states } = fixture();
  await session.connect();
  transport.emit('reliable', welcome());
  transport.emit('reliable', { type: 'fx', effects: [], sounds: ['shoot'] });
  transport.emit('reliable', { type: 'pause', paused: true, bySlot: 1 });
  transport.emit('reliable', { type: 'stageCleared', stageIndex: 0, rows: [] });
  assert.equal(states.length, 0);
  assert.equal(session.status().kind, 'connecting');
});

test('Peer Gone od serwera oferuje pozostającemu menu albo ContinueSolo', async () => {
  const { session, transport } = fixture();
  await session.connect();
  transport.emit('reliable', welcome());
  transport.emit('reliable', { type: 'peer', slot: 1, event: 'gone' });
  assert.deepEqual(session.status(), { kind: 'peer-gone', slot: 1 });
});

test('peer gone nie wypiera ekranu końca gry', async () => {
  const { session, transport } = await playingFixture();
  transport.emit('reliable', { type: 'gameOver' });
  assert.equal(session.status().kind, 'gameover');
  transport.emit('reliable', { type: 'peer', slot: 1, event: 'gone' });
  assert.equal(session.status().kind, 'gameover');
});

test('inne zdarzenia peer doklejają się do statusu bez zmiany kind', async () => {
  const { session, transport } = await playingFixture();
  transport.emit('reliable', { type: 'peer', slot: 1, event: 'reconnected' });
  assert.equal(session.status().kind, 'playing');
  assert.deepEqual(session.status().peerEvent, { type: 'peer', slot: 1, event: 'reconnected' });
});

for (const [code, message] of [
  [1, 'POKOJ NIE ISTNIEJE'],
  [2, 'POKOJ JEST PELNY'],
  [3, 'ZAKTUALIZUJ GRE ODSWIEZ STRONE'],
  [4, 'NIEPOPRAWNE ZADANIE'],
  [5, 'TYLKO ZALOZYCIEL MOZE TO ZROBIC'],
  [6, 'POKOJ ZOSTAL ZAMKNIETY'],
  [7, 'GRA JUZ TRWA'],
]) {
  test(`błąd ${code} ma ustalone copy`, async () => {
    const { session, transport } = fixture();
    await session.connect();
    transport.emit('reliable', { type: 'error', code });
    assert.equal(session.status().message, message);
  });
}

test('nieznany kod błędu dostaje ogólne copy', async () => {
  const { session, transport } = fixture();
  await session.connect();
  transport.emit('reliable', { type: 'error', code: 99 });
  assert.deepEqual(session.status(), { kind: 'error', message: 'BLAD SERWERA' });
});

test('pauza i wznowienie wędrują przez model do statusu', async () => {
  const { session, transport, states } = await playingFixture();
  transport.emit('reliable', { type: 'pause', paused: true, bySlot: 1 });
  assert.deepEqual(session.status(), { kind: 'paused', bySlot: 1 });
  transport.emit('reliable', { type: 'pause', paused: false, bySlot: 1 });
  assert.equal(session.status().kind, 'playing');
  assert.equal(states[0].reliable.filter(({ message }) => message.type === 'pause').length, 2);
});

test('stageCleared i stageStart przechodzą przez model i resyncują tick', async () => {
  const { session, transport, codec, states } = await playingFixture();
  const rows = [{ slot: 0, total: 700 }];
  transport.emit('reliable', { type: 'stageCleared', stageIndex: 0, rows });
  assert.deepEqual(session.status(), { kind: 'cleared', rows });
  transport.emit('reliable', { type: 'stageStart', stageIndex: 1, tick: 900 });
  assert.equal(session.status().kind, 'playing');
  assert.equal(states[0].reliable.at(-1).message.type, 'stageStart');
  session.tick({ dir: 0, shoot: false }, 2000);
  assert.equal(codec.inputCalls.at(-1).tick, 901);
});

test('pause i reconnect zatrzymują datagramy wejścia', async () => {
  const { session, transport } = await playingFixture();
  transport.emit('reliable', { type: 'pause', paused: true, bySlot: 1 });
  session.tick({ dir: 1, shoot: true }, 1000);
  assert.equal(transport.inputWrites.length, 0);
  transport.emit('closed');
  session.tick({ dir: 1, shoot: true }, 1017);
  assert.equal(transport.inputWrites.length, 0);
});

test('komendy lobby kodują się i lecą kanałem niezawodnym', async () => {
  const { session, transport, codec } = fixture();
  await session.connect();
  await session.createRoom(3);
  await session.joinRoom('K7XM');
  await session.setStage(5);
  await session.start();
  await session.togglePause();
  assert.deepEqual(transport.reliableWrites, [
    codec.createRoom(3),
    codec.joinRoom('K7XM'),
    codec.setStage(5),
    codec.start(),
    codec.togglePause(),
  ]);
});

test('komendy przed connect odrzucają się po polsku', async () => {
  const { session } = fixture();
  await assert.rejects(session.createRoom(0), /transport nie jest połączony/);
});

test('continue solo, leave i wersja mają jawne skutki', async () => {
  const { session, transport, codec, store } = await playingFixture();
  await session.continueSolo();
  assert.deepEqual(transport.reliableWrites.at(-1), codec.continueSolo());
  transport.emit('reliable', welcome({ version: codec.protocolVersion + 1 }));
  assert.equal(session.status().kind, 'error');
  session.leave();
  assert.equal(store.getItem(TOKEN_KEY), null);
});

test('leave zwalnia rdzeń predykcji, domyka transport i wraca do idle', async () => {
  const { session, transport, predictions } = await playingFixture();
  session.leave();
  assert.equal(predictions[0].clearCalls, 1);
  assert.equal(transport.closeCalls, 1);
  assert.deepEqual(session.status(), { kind: 'idle' });
  // Po leave nic nie wysyłamy i nie wybuchamy.
  session.tick({ dir: 1, shoot: true }, 1000);
  assert.equal(transport.inputWrites.length, 0);
  assert.equal(session.view(1000), null);
});

test('leave przerywa reconnect — po nim żaden timer nie publikuje błędu', async () => {
  const { session, transport, clock } = await playingFixture();
  transport.connectImpl = () => Promise.reject(new Error('odmowa'));
  transport.emit('closed');
  await clock.advance(250);
  assert.equal(session.status().kind, 'reconnecting');
  session.leave();
  await clock.advance(120_000);
  assert.deepEqual(session.status(), { kind: 'idle' });
});

test('connect po wyczerpanym reconnekcie porzuca starą grę i wraca do lobby', async () => {
  const { session, transport, clock, predictions, states } = await playingFixture();
  transport.connectImpl = () => Promise.reject(new Error('odmowa'));
  transport.emit('closed');
  await clock.advance(60_001);
  assert.equal(session.status().kind, 'error');
  // Gracz próbuje jeszcze raz bez leave() — decyzja (c) dopuszcza tę ścieżkę.
  transport.connectImpl = async () => {};
  await session.connect();
  // Stary rdzeń WASM zwolniony przy porzuceniu poprzedniej gry.
  assert.equal(predictions[0].clearCalls, 1);
  transport.emit('reliable', welcome());
  transport.emit('reliable', { type: 'room', code: 'K7XM', stageIndex: 0, slot: 0, peers: 1 });
  assert.equal(session.status().kind, 'lobby');
  // Nowa gra dostaje świeży rdzeń i świeży model przez fabryki.
  transport.emit('reliable', fullState());
  assert.equal(predictions.length, 2);
  assert.equal(states.length, 2);
  assert.equal(session.status().kind, 'playing');
});

test('connect po błędzie zeruje resync ticka — wejścia mieszczą się w oknie serwera', async () => {
  const { session, transport, clock, codec } = await playingFixture();
  transport.emit('snapshot', { tick: 5000, dynamic: { tanks: [], bullets: [], powerups: [] } });
  transport.connectImpl = () => Promise.reject(new Error('odmowa'));
  transport.emit('closed');
  await clock.advance(60_001);
  transport.connectImpl = async () => {};
  await session.connect();
  transport.emit('reliable', welcome());
  transport.emit('reliable', fullState({ tick: 12 }));
  session.tick({ dir: 1, shoot: false }, 2000);
  // Bez wyzerowania lastSnapshotTick poleciałby tick 5004 — offset ~4991
  // poza oknem [tick, tick+8] serwera i gracz nie mógłby się ruszyć.
  assert.equal(codec.inputCalls.at(-1).tick, 13);
  assert.deepEqual(codec.inputCalls.at(-1).dirs, [1, -1, -1]);
});

test('leave przed pierwszym połączeniem jest bezpieczne', () => {
  const { session } = fixture();
  session.leave();
  assert.deepEqual(session.status(), { kind: 'idle' });
});

test('uszkodzony datagram nie kończy sesji', async () => {
  const { session, transport } = await playingFixture();
  transport.emit('droppedDatagram', new Error('ramka urwana'));
  assert.equal(session.status().kind, 'playing');
});

test('błędy słuchaczy transportu trafiają do logu, nie giną', async () => {
  const { transport, logs } = await playingFixture();
  transport.emit('listenerError', { type: 'reliable', error: new Error('bug konsumenta') });
  assert.equal(logs.length, 1);
  assert.ok(logs[0].some((part) => part === 'reliable'));
});

test('view woła model dokładnie raz i oddaje jego wynik', async () => {
  const { session, states } = await playingFixture();
  const view = session.view(1234);
  assert.deepEqual(states[0].viewCalls, [1234]);
  assert.equal(view, states[0].viewResult);
});

test('subscribe dostaje kolejne statusy, odsubskrybowanie je ucina', async () => {
  const { session, transport } = fixture();
  const seen = [];
  const unsubscribe = session.subscribe((status) => seen.push(status.kind));
  await session.connect();
  transport.emit('reliable', welcome());
  transport.emit('reliable', fullState());
  assert.deepEqual(seen, ['connecting', 'playing']);
  unsubscribe();
  transport.emit('reliable', { type: 'gameOver' });
  assert.deepEqual(seen, ['connecting', 'playing']);
});

test('wyjątek słuchacza statusu jest logowany i nie psuje publikacji', async () => {
  const { session, transport, logs } = fixture();
  const seen = [];
  session.subscribe(() => { throw new Error('bug UI'); });
  session.subscribe((status) => seen.push(status.kind));
  await session.connect();
  transport.emit('reliable', welcome());
  assert.deepEqual(seen, ['connecting']);
  assert.ok(logs.length >= 1);
});
