import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SOUND_NAMES, createAudio } from '../js/audio.js';
import { createGameState, tick, hitTank, shoot, startStage } from '../js/game.js';
import { applyPowerup } from '../js/entities/powerup.js';
import { createTank } from '../js/entities/tank.js';
import { setTile, tileAt } from '../js/level.js';
import { DIR, CELL, TILE, PLAYER_SPAWN, TANK_PX, ARMOR_HITS } from '../js/constants.js';

// Atrapa Web Audio — zapisuje, co gra próbowała odtworzyć.
function fakeContext() {
  const started = [];
  const context = {
    currentTime: 0,
    state: 'suspended',
    started,
    destination: { id: 'dest' },
    resume() { context.state = 'running'; return Promise.resolve(); },
    createGain() {
      return {
        gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {}, disconnect() {},
      };
    },
    createOscillator() {
      const osc = {
        type: 'square',
        frequency: { value: 440, setValueAtTime() {}, linearRampToValueAtTime() {} },
        connect() {}, disconnect() {},
        start() { started.push('osc'); }, stop() {},
      };
      return osc;
    },
    createBuffer(channels, length) {
      return { length, getChannelData: () => new Float32Array(length) };
    },
    createBufferSource() {
      return {
        buffer: null, loop: false, connect() {}, disconnect() {},
        start() { started.push('noise'); }, stop() {},
      };
    },
  };
  return context;
}

test('lista dźwięków obejmuje wszystkie zdarzenia gry', () => {
  assert.deepEqual(SOUND_NAMES, [
    'stage-start', 'shoot', 'hit-brick', 'hit-steel', 'explode-enemy', 'explode-player',
    'powerup-appear', 'powerup-take', 'extra-life', 'base-destroyed', 'pause', 'game-over',
  ]);
});

test('kontekst powstaje dopiero po unlock', () => {
  let created = 0;
  const audio = createAudio({ createContext: () => { created += 1; return fakeContext(); } });
  assert.equal(audio.isReady(), false);
  assert.equal(created, 0);
  audio.play('shoot');
  assert.equal(created, 0, 'gra przed unlock nie tworzy kontekstu');
  audio.unlock();
  assert.equal(audio.isReady(), true);
  assert.equal(created, 1);
  audio.unlock();
  assert.equal(created, 1, 'kolejne unlock nie tworzą nowego kontekstu');
});

test('po unlock każdy dźwięk daje się odtworzyć', () => {
  const context = fakeContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  for (const name of SOUND_NAMES) audio.play(name);
  assert.ok(context.started.length >= SOUND_NAMES.length);
});

test('nieznana nazwa dźwięku rzuca błąd', () => {
  const audio = createAudio({ createContext: fakeContext });
  audio.unlock();
  assert.throws(() => audio.play('nie-ma-takiego'), /nieznany dźwięk/i);
});

test('wyciszenie przełącza się i blokuje odtwarzanie', () => {
  const context = fakeContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  assert.equal(audio.isMuted(), false);
  assert.equal(audio.toggleMute(), true);
  assert.equal(audio.isMuted(), true);
  const before = context.started.length;
  audio.play('shoot');
  assert.equal(context.started.length, before, 'wyciszona gra nie startuje źródeł');
  assert.equal(audio.toggleMute(), false);
  audio.play('shoot');
  assert.ok(context.started.length > before);
});

test('silnik przełącza stany bez tworzenia nowego źródła za każdym razem', () => {
  const context = fakeContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  audio.setEngine('idle');
  const afterIdle = context.started.length;
  audio.setEngine('idle');
  assert.equal(context.started.length, afterIdle, 'ten sam stan nie restartuje silnika');
  audio.setEngine('move');
  audio.setEngine('off');
  assert.doesNotThrow(() => audio.setEngine('off'));
});

test('brak Web Audio w środowisku nie wywala gry', () => {
  const audio = createAudio({ createContext: () => { throw new Error('brak AudioContext'); } });
  audio.unlock();
  assert.equal(audio.isReady(), false);
  assert.doesNotThrow(() => audio.play('shoot'));
  assert.doesNotThrow(() => audio.setEngine('move'));
});

// --- Atrapa zapisująca cały graf węzłów -------------------------------------
// Poprzednia atrapa notuje tylko fakt startu. Ta zapamiętuje częstotliwości,
// wzmocnienia, czasy start/stop i połączenia, żeby dało się sprawdzić samą
// syntezę, a nie wyłącznie „nie rzuciło wyjątkiem”.
function recordingContext({ sampleRate = 44100, state = 'suspended' } = {}) {
  const oscillators = [];
  const sources = [];
  const gains = [];
  const buffers = [];
  const connections = [];
  const context = {
    sampleRate,
    currentTime: 0,
    state,
    resumeCalls: 0,
    destination: { id: 'destination' },
    oscillators, sources, gains, buffers, connections,
    resume() { context.state = 'running'; context.resumeCalls += 1; return Promise.resolve(); },
    createGain() {
      const node = {
        id: `gain${gains.length}`,
        calls: [],
        disconnects: 0,
        gain: {
          value: 1,
          setValueAtTime(value, at) { node.calls.push(['setValueAtTime', value, at]); },
          linearRampToValueAtTime(value, at) { node.calls.push(['linearRamp', value, at]); },
          exponentialRampToValueAtTime(value, at) { node.calls.push(['expRamp', value, at]); },
        },
        connect(target) { connections.push([node.id, target.id]); },
        disconnect() { node.disconnects += 1; },
      };
      gains.push(node);
      return node;
    },
    createOscillator() {
      const node = {
        id: `osc${oscillators.length}`,
        type: 'square',
        startedAt: null,
        stoppedAt: null,
        stopCalls: 0,
        disconnects: 0,
        frequency: {
          value: 440,
          calls: [],
          setValueAtTime(value, at) { node.frequency.calls.push(['setValueAtTime', value, at]); },
          linearRampToValueAtTime(value, at) { node.frequency.calls.push(['linearRamp', value, at]); },
        },
        connect(target) { connections.push([node.id, target.id]); },
        disconnect() { node.disconnects += 1; },
        start(at) { node.startedAt = at ?? 0; },
        stop(at) { node.stopCalls += 1; node.stoppedAt = at ?? null; },
      };
      oscillators.push(node);
      return node;
    },
    createBuffer(channels, length, rate) {
      const buffer = {
        channels,
        length,
        sampleRate: rate,
        data: new Float32Array(length),
        getChannelData() { return buffer.data; },
      };
      buffers.push(buffer);
      return buffer;
    },
    createBufferSource() {
      const node = {
        id: `src${sources.length}`,
        buffer: null,
        loop: false,
        startedAt: null,
        stoppedAt: null,
        disconnects: 0,
        connect(target) { connections.push([node.id, target.id]); },
        disconnect() { node.disconnects += 1; },
        start(at) { node.startedAt = at ?? 0; },
        stop(at) { node.stoppedAt = at ?? null; },
      };
      sources.push(node);
      return node;
    },
  };
  return context;
}

// Czasy liczymy w sekundach zmiennoprzecinkowych — porównujemy z tolerancją.
function almost(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} zamiast ${expected}`);
}

test('unlock buduje magistralę: master gain do destination i wznowienie kontekstu', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  assert.equal(context.gains.length, 1, 'powstaje dokładnie jeden master gain');
  assert.equal(context.gains[0].gain.value, 1);
  assert.deepEqual(context.connections, [['gain0', 'destination']]);
  assert.equal(context.state, 'running');
  assert.equal(context.resumeCalls, 1);
});

test('unlock na wznowionym kontekście nie woła resume', () => {
  const context = recordingContext({ state: 'running' });
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  assert.equal(context.resumeCalls, 0);
  audio.unlock();
  assert.equal(context.resumeCalls, 0);
});

// iOS usypia AudioContext po przerwaniu (np. rozmowie). Kolejny gest musi
// móc go obudzić, inaczej gra milczy do końca sesji.
test('ponowny unlock budzi kontekst uśpiony po utworzeniu', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  assert.equal(context.resumeCalls, 1);
  assert.equal(context.state, 'running');

  context.state = 'suspended';   // przerwanie systemowe
  audio.unlock();
  assert.equal(context.resumeCalls, 2, 'kolejny gest wznawia uśpiony kontekst');
  assert.equal(context.state, 'running');
  assert.equal(audio.isReady(), true);

  // Wznowiony kontekst gra dalej, bez tworzenia drugiego.
  audio.play('shoot');
  assert.equal(context.oscillators.length, 2);
  assert.equal(context.gains.length, 3, 'nie powstał drugi master gain');
});

test('nieudane pierwsze utworzenie kontekstu da się powtórzyć', () => {
  let attempts = 0;
  const context = recordingContext();
  const audio = createAudio({
    createContext: () => {
      attempts += 1;
      if (attempts === 1) throw new Error('brak AudioContext');
      return context;
    },
  });
  audio.unlock();
  assert.equal(audio.isReady(), false, 'pierwsza próba nieudana');
  audio.unlock();
  assert.equal(attempts, 2);
  assert.equal(audio.isReady(), true, 'druga próba się udaje');
  audio.play('shoot');
  assert.equal(context.oscillators.length, 2);
});

test('resume zwracające undefined nie wywala unlock', () => {
  const context = recordingContext();
  context.resume = () => { context.state = 'running'; return undefined; };
  const audio = createAudio({ createContext: () => context });
  assert.doesNotThrow(() => audio.unlock());
  assert.equal(audio.isReady(), true);
});

test('resume rzucające synchronicznie nie wywala unlock', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  assert.equal(audio.isReady(), true);

  context.state = 'suspended';
  context.resume = () => { throw new Error('InvalidStateError'); };
  assert.doesNotThrow(() => audio.unlock());
  assert.doesNotThrow(() => audio.play('shoot'));
});

test('odrzucone resume nie wypływa jako nieobsłużone odrzucenie', async () => {
  const rejections = [];
  const onUnhandled = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const context = recordingContext();
    context.resume = () => {
      context.resumeCalls += 1;
      return Promise.reject(new Error('wymagany gest użytkownika'));
    };
    const audio = createAudio({ createContext: () => context });
    audio.unlock();
    assert.equal(context.resumeCalls, 1);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(rejections, [], 'odrzucenie resume musi być pochłonięte');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('graf węzłów dźwięku shoot ma podane częstotliwości, wzmocnienia i czasy', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  audio.play('shoot');

  assert.equal(context.oscillators.length, 2, 'dwa tony');
  assert.equal(context.sources.length, 0, 'shoot nie ma szumu');

  const [first, second] = context.oscillators;
  assert.equal(first.type, 'square');
  assert.deepEqual(first.frequency.calls, [['setValueAtTime', 880, 0]]);
  almost(first.startedAt, 0, 'start pierwszego tonu');
  almost(first.stoppedAt, 0.03, 'stop pierwszego tonu');

  assert.equal(second.type, 'square');
  assert.equal(second.frequency.calls[0][0], 'setValueAtTime');
  assert.equal(second.frequency.calls[0][1], 440);
  almost(second.frequency.calls[0][2], 0.03, 'start drugiego tonu w harmonogramie');
  almost(second.startedAt, 0.03, 'start drugiego tonu');
  almost(second.stoppedAt, 0.03 + 0.04, 'stop drugiego tonu');

  // gain0 to master, gain1 i gain2 to obwiednie tonów.
  assert.equal(context.gains.length, 3);
  assert.equal(context.gains[1].calls[0][0], 'setValueAtTime');
  assert.equal(context.gains[1].calls[0][1], 0.12);
  assert.equal(context.gains[1].calls[1][0], 'expRamp');
  assert.equal(context.gains[1].calls[1][1], 0.0001);
  almost(context.gains[1].calls[1][2], 0.03, 'koniec obwiedni pierwszego tonu');

  assert.deepEqual(context.connections, [
    ['gain0', 'destination'],
    ['osc0', 'gain1'], ['gain1', 'gain0'],
    ['osc1', 'gain2'], ['gain2', 'gain0'],
  ]);
});

test('dźwięk szumowy tworzy wypełniony bufor o długości wynikającej z czasu', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  audio.play('hit-brick');

  assert.equal(context.oscillators.length, 0, 'hit-brick to sam szum');
  assert.equal(context.sources.length, 1);
  assert.equal(context.buffers.length, 1);

  const buffer = context.buffers[0];
  assert.equal(buffer.channels, 1);
  assert.equal(buffer.length, Math.floor(44100 * 0.05));
  assert.equal(buffer.sampleRate, 44100);
  assert.ok(buffer.data.some((v) => v !== 0), 'bufor szumu jest wypełniony');
  assert.ok(buffer.data.every((v) => v >= -1 && v <= 1), 'próbki mieszczą się w zakresie');

  const source = context.sources[0];
  assert.equal(source.buffer, buffer);
  almost(source.startedAt, 0, 'start szumu');
  almost(source.stoppedAt, 0.05, 'stop szumu');
  assert.equal(context.gains[1].calls[0][1], 0.12, 'wzmocnienie szumu');
  assert.deepEqual(context.connections, [
    ['gain0', 'destination'],
    ['src0', 'gain1'], ['gain1', 'gain0'],
  ]);
});

test('każda nazwa z SOUND_NAMES startuje własne źródło', () => {
  for (const name of SOUND_NAMES) {
    const context = recordingContext();
    const audio = createAudio({ createContext: () => context });
    audio.unlock();
    audio.play(name);
    const startedNodes = [...context.oscillators, ...context.sources]
      .filter((node) => node.startedAt !== null);
    assert.ok(startedNodes.length > 0, `dźwięk ${name} nie wystartował żadnego węzła`);
    for (const node of startedNodes) {
      assert.ok(node.stoppedAt !== null && node.stoppedAt > node.startedAt,
        `dźwięk ${name}: węzeł ${node.id} nie ma zaplanowanego końca`);
    }
  }
});

test('wyciszenie nie tworzy w ogóle węzłów dźwięku', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  audio.toggleMute();
  const gainsBefore = context.gains.length;
  for (const name of SOUND_NAMES) audio.play(name);
  assert.equal(context.oscillators.length, 0);
  assert.equal(context.sources.length, 0);
  assert.equal(context.gains.length, gainsBefore, 'wyciszenie nie tworzy obwiedni');
});

test('wyciszenie zatrzymuje pracujący silnik i wraca po odciszeniu', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  audio.setEngine('idle');
  assert.equal(context.oscillators.length, 1);

  audio.toggleMute();
  assert.equal(context.oscillators[0].stopCalls, 1, 'wyciszenie zatrzymuje silnik');
  assert.equal(context.oscillators[0].disconnects, 1);
  assert.equal(context.gains[1].disconnects, 1, 'obwiednia silnika też się odpina');
  audio.setEngine('move');
  assert.equal(context.oscillators.length, 1, 'wyciszony silnik nie startuje');

  audio.toggleMute();
  audio.setEngine('move');
  assert.equal(context.oscillators.length, 2);
  assert.equal(context.oscillators[1].frequency.calls[0][1], 105);
});

test('cykl silnika off→idle→move→idle→off nie piętrzy oscylatorów', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();

  audio.setEngine('off');
  assert.equal(context.oscillators.length, 0, 'off na starcie nic nie tworzy');

  for (let i = 0; i < 60; i += 1) audio.setEngine('idle');
  assert.equal(context.oscillators.length, 1, 'powtórzone idle nie piętrzy węzłów');
  assert.deepEqual(context.oscillators[0].frequency.calls, [['setValueAtTime', 70, 0]]);
  assert.equal(context.gains[1].calls[0][1], 0.06);

  for (let i = 0; i < 60; i += 1) audio.setEngine('move');
  assert.equal(context.oscillators.length, 2, 'move tworzy dokładnie jeden nowy węzeł');
  assert.equal(context.oscillators[0].stopCalls, 1, 'poprzedni silnik został zatrzymany');
  assert.equal(context.oscillators[0].disconnects, 1);
  assert.equal(context.gains[1].disconnects, 1, 'stara obwiednia silnika odpięta');
  assert.deepEqual(context.oscillators[1].frequency.calls, [['setValueAtTime', 105, 0]]);

  audio.setEngine('idle');
  assert.equal(context.oscillators.length, 3);
  assert.equal(context.oscillators[1].stopCalls, 1);
  assert.equal(context.gains[2].disconnects, 1);

  for (let i = 0; i < 60; i += 1) audio.setEngine('off');
  assert.equal(context.oscillators.length, 3, 'off nie tworzy węzłów');
  assert.equal(context.oscillators[2].stopCalls, 1);
  assert.equal(context.oscillators[2].disconnects, 1);
  assert.equal(context.gains[3].disconnects, 1);

  // Master gain przeżywa wszystkie przełączenia — odpinamy tylko obwiednie.
  assert.equal(context.gains[0].disconnects, 0);
  assert.equal(context.gains.length, 4, 'jedna obwiednia na przejście, ani jednej więcej');
});

test('rzucający createContext zostawia moduł w pełni używalny', () => {
  let calls = 0;
  const audio = createAudio({
    createContext: () => { calls += 1; throw new Error('brak AudioContext'); },
  });
  audio.unlock();
  assert.equal(calls, 1);
  assert.equal(audio.isReady(), false);
  audio.unlock();
  assert.equal(audio.isReady(), false);
  for (const name of SOUND_NAMES) assert.doesNotThrow(() => audio.play(name));
  for (const state of ['idle', 'move', 'off', 'idle']) {
    assert.doesNotThrow(() => audio.setEngine(state));
  }
  assert.equal(audio.isMuted(), false);
  assert.equal(audio.toggleMute(), true);
  assert.equal(audio.isMuted(), true);
  assert.equal(audio.toggleMute(), false);
  assert.equal(audio.isMuted(), false);
});

test('przed unlock play i setEngine milczą, ale nie rzucają', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  for (const name of SOUND_NAMES) assert.doesNotThrow(() => audio.play(name));
  assert.doesNotThrow(() => audio.setEngine('move'));
  assert.equal(context.oscillators.length, 0);
  assert.equal(context.sources.length, 0);
  assert.equal(context.gains.length, 0);
  // Nieznana nazwa jest błędem programisty, więc rzuca niezależnie od kontekstu.
  assert.throws(() => audio.play('nie-ma-takiego'), /nieznany dźwięk/i);
});

// --- Zdarzenia dźwiękowe po stronie gry -------------------------------------

test('stan gry startuje z pustą listą dźwięków, a tick ją czyści', () => {
  const state = createGameState({ stageIndex: 0 });
  assert.deepEqual(state.sounds, []);
  state.sounds.push('shoot');
  tick(state, 16);
  assert.ok(!state.sounds.includes('shoot'), 'tick zaczyna od czyszczenia listy');
});

test('strzał i wybuchy trafiają na listę dźwięków', () => {
  const state = createGameState({ stageIndex: 0 });
  state.sounds.length = 0;
  shoot(state, state.player);
  assert.deepEqual(state.sounds, ['shoot']);

  const enemy = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  state.tanks.push(enemy);
  state.sounds.length = 0;
  assert.equal(hitTank(state, enemy), true);
  assert.deepEqual(state.sounds, ['explode-enemy']);

  state.sounds.length = 0;
  state.player.shieldMs = 0;
  assert.equal(hitTank(state, state.player), true);
  assert.deepEqual(state.sounds, ['explode-player']);
});

test('zestrzelenie pociskiem zgłasza wybuch dokładnie raz', () => {
  const state = createGameState({ stageIndex: 0 });
  const enemy = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  state.tanks.push(enemy);

  state.sounds.length = 0;
  assert.equal(hitTank(state, enemy), true);
  assert.deepEqual(state.sounds, ['explode-enemy'], 'jedno zestrzelenie, jeden dźwięk');

  // Kolejne trafienie martwego czołgu nie może dołożyć drugiego wybuchu.
  assert.equal(hitTank(state, enemy), false);
  assert.deepEqual(state.sounds, ['explode-enemy']);
});

test('zestrzelenie gracza zgłasza explode-player dokładnie raz', () => {
  const state = createGameState({ stageIndex: 0 });
  state.player.shieldMs = 0;
  state.sounds.length = 0;
  assert.equal(hitTank(state, state.player), true);
  assert.deepEqual(state.sounds, ['explode-player']);
  assert.equal(hitTank(state, state.player), false);
  assert.deepEqual(state.sounds, ['explode-player']);
});

// Granat idzie do `destroyTank` z pominięciem `hitTank`, więc dźwięk musi
// mieszkać we wspólnej ścieżce zabicia, nie w jednym z wołających.
test('granat zgłasza wybuch każdego zestrzelonego wroga', () => {
  const state = createGameState({ stageIndex: 0 });
  for (let i = 0; i < 3; i += 1) {
    state.tanks.push(createTank({
      side: 'enemy', kind: 'basic', x: (2 + i) * CELL, y: 4 * CELL, dir: DIR.DOWN,
    }));
  }
  state.sounds.length = 0;
  applyPowerup(state, 'grenade');
  assert.deepEqual(state.sounds, ['explode-enemy', 'explode-enemy', 'explode-enemy', 'powerup-take']);
});

test('granat zabija pancernego wroga i też go słychać', () => {
  const state = createGameState({ stageIndex: 0 });
  const armor = createTank({ side: 'enemy', kind: 'armor', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  state.tanks.push(armor);
  state.sounds.length = 0;
  applyPowerup(state, 'grenade');
  assert.equal(armor.dead, true);
  assert.equal(state.sounds.filter((n) => n === 'explode-enemy').length, 1);
});

test('granat nie budzi gracza ani migającego wroga', () => {
  const state = createGameState({ stageIndex: 0 });
  const blinking = createTank({ side: 'enemy', kind: 'basic', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  blinking.spawnBlinkMs = 500;
  state.tanks.push(blinking);
  state.player.shieldMs = 0;
  state.sounds.length = 0;
  applyPowerup(state, 'grenade');
  assert.equal(state.player.dead, false);
  assert.deepEqual(state.sounds, ['powerup-take'], 'nie ma czego wysadzać');
});

test('trafienie bez zabicia nie zgłasza wybuchu', () => {
  const state = createGameState({ stageIndex: 0 });
  const armor = createTank({ side: 'enemy', kind: 'armor', x: 4 * CELL, y: 4 * CELL, dir: DIR.DOWN });
  state.tanks.push(armor);
  state.sounds.length = 0;
  assert.equal(hitTank(state, armor), false);
  assert.deepEqual(state.sounds, []);
});

// Stawia wroga tuż nad graczem i zwalnia komórki między nimi, żeby pocisk
// nie trafił po drodze w mur. Wróg stoi nieruchomo i nie strzela sam.
function enemyAbovePlayer(state, kind) {
  const cx = PLAYER_SPAWN.x / CELL;
  const cy = PLAYER_SPAWN.y / CELL;
  for (const dx of [0, 1]) {
    for (const dy of [1, 2]) setTile(state.level, cx + dx, cy - dy, TILE.EMPTY);
  }
  const enemy = createTank({
    side: 'enemy', kind, x: PLAYER_SPAWN.x, y: PLAYER_SPAWN.y - TANK_PX, dir: DIR.DOWN,
  });
  state.tanks.push(enemy);
  return enemy;
}

// Kręci pętlą, aż pocisk w coś trafi. Zwraca wszystko, co było słychać.
function runUntilHeard(state, name, steps = 40) {
  const heard = [];
  for (let i = 0; i < steps && !heard.includes(name); i += 1) {
    tick(state, 16);
    heard.push(...state.sounds);
  }
  return heard;
}

// Zanim pocisk zaczął zgłaszać trafienia nieśmiertelne, znikał bez śladu:
// bez wybuchu i bez dźwięku. Na późnych planszach to kilkadziesiąt niemych
// uderzeń w pancernego wroga na planszę, a gracz z tarczą nie wiedział, że obrywa.
test('pocisk w pancernego wroga, który przeżył, daje wybuch i dźwięk', () => {
  const state = createGameState({ stageIndex: 0, rng: () => 0.5 });
  const armor = enemyAbovePlayer(state, 'armor');
  armor.frozenMs = 10000;
  shoot(state, state.player);
  const heard = runUntilHeard(state, 'hit-steel');
  assert.ok(heard.includes('hit-steel'), `nie usłyszano uderzenia: ${JSON.stringify(heard)}`);
  assert.ok(!heard.includes('explode-enemy'), 'pancerny wróg jeszcze nie zginął');
  assert.equal(armor.armorHits, ARMOR_HITS - 1, 'trafienie faktycznie zabrało wytrzymałość');
  assert.ok(state.effects.some((e) => e.kind === 'boom'), 'trafienie zostawiło wybuch');
});

test('pocisk w migającego po pojawieniu się wroga daje wybuch i dźwięk', () => {
  const state = createGameState({ stageIndex: 0, rng: () => 0.5 });
  const blinking = enemyAbovePlayer(state, 'basic');
  blinking.spawnBlinkMs = 10000;
  shoot(state, state.player);
  const heard = runUntilHeard(state, 'hit-steel');
  assert.ok(heard.includes('hit-steel'), `nie usłyszano uderzenia: ${JSON.stringify(heard)}`);
  assert.equal(blinking.dead, false, 'migający wróg jest nietykalny');
  assert.ok(state.effects.some((e) => e.kind === 'boom'), 'trafienie zostawiło wybuch');
});

test('pocisk w gracza z tarczą daje wybuch i dźwięk', () => {
  const state = createGameState({ stageIndex: 0, rng: () => 0.5 });
  const enemy = enemyAbovePlayer(state, 'basic');
  enemy.frozenMs = 10000;
  assert.equal(state.player.shieldMs > 0, true, 'test setup: gracz ma tarczę startową');
  shoot(state, enemy);
  const heard = runUntilHeard(state, 'hit-steel');
  assert.ok(heard.includes('hit-steel'), `nie usłyszano uderzenia: ${JSON.stringify(heard)}`);
  assert.ok(!heard.includes('explode-player'), 'tarcza uratowała gracza');
  assert.equal(state.player.dead, false);
  assert.ok(state.effects.some((e) => e.kind === 'boom'), 'trafienie zostawiło wybuch');
});

// Ostatnie dwa nietknięte rozgałęzienia emisji: trafienie w stal i wystawienie
// bonusu. Symulacja trafia w nie zbyt niepewnie, więc ustawiamy je wprost.
test('trafienie w stal zgłasza hit-steel, a nie hit-brick', () => {
  const state = createGameState({ stageIndex: 0 });
  const cx = PLAYER_SPAWN.x / CELL;
  const cy = PLAYER_SPAWN.y / CELL;
  // Ściana ze stali tuż nad graczem, na całą szerokość czołgu.
  for (const dx of [0, 1]) setTile(state.level, cx + dx, cy - 1, TILE.STEEL);
  state.player.shieldMs = 0;

  const heard = [];
  shoot(state, state.player);
  for (let i = 0; i < 40 && !heard.includes('hit-steel'); i += 1) {
    tick(state, 16);
    heard.push(...state.sounds);
  }
  assert.ok(heard.includes('hit-steel'), `nie usłyszano hit-steel: ${JSON.stringify(heard)}`);
  assert.ok(!heard.includes('hit-brick'), 'stal nie może brzmieć jak cegła');
  assert.equal(tileAt(state.level, cx, cy - 1), TILE.STEEL, 'stal przeżywa pocisk gracza');
});

test('wystawienie bonusu zgłasza powerup-appear dokładnie raz', () => {
  // rng stały na 0.5 daje zawsze komórkę (12, 12) — zwalniamy pod nią miejsce,
  // żeby `randomPowerupSpot` trafił za pierwszym razem i test był powtarzalny.
  const state = createGameState({ stageIndex: 0, rng: () => 0.5 });
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    setTile(state.level, 12 + dx, 12 + dy, TILE.EMPTY);
  }
  state.pendingPowerup = true;
  tick(state, 16);
  assert.equal(state.powerups.length, 1, 'bonus faktycznie stanął na planszy');
  assert.equal(state.pendingPowerup, false);
  assert.equal(state.sounds.filter((n) => n === 'powerup-appear').length, 1);

  // Zgłoszenie zgasło, więc kolejne kroki są ciche.
  tick(state, 16);
  assert.ok(!state.sounds.includes('powerup-appear'));
});

test('startStage zgłasza dźwięk startu planszy', () => {
  const state = createGameState({ stageIndex: 0 });
  startStage(state, 1);
  assert.deepEqual(state.sounds, ['stage-start']);
});

test('podniesienie bonusu zgłasza dźwięk, a dodatkowe życie osobny', () => {
  const state = createGameState({ stageIndex: 0 });
  state.sounds.length = 0;
  applyPowerup(state, 'star');
  assert.deepEqual(state.sounds, ['powerup-take']);
  state.sounds.length = 0;
  applyPowerup(state, 'tank');
  assert.deepEqual(state.sounds, ['extra-life']);
});

test('koniec gry zgłasza dźwięk dokładnie raz', () => {
  const state = createGameState({ stageIndex: 0 });
  state.eagleAlive = false;
  tick(state, 16);
  assert.equal(state.phase, 'gameover');
  assert.deepEqual(state.sounds, ['game-over']);
  tick(state, 16);
  assert.deepEqual(state.sounds, [], 'w fazie gameover dźwięk się nie powtarza');
});

// Deterministyczny generator o pełnym rozrzucie wartości. Stałe 0.5 nie nadaje
// się do długiej symulacji: wróg strzela z prawdopodobieństwem 1/32 na klatkę,
// więc przy rng zwracającym wciąż 0.5 nie oddałby ani jednego strzału.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('gra zgłasza wyłącznie nazwy z SOUND_NAMES', () => {
  const context = recordingContext();
  const audio = createAudio({ createContext: () => context });
  audio.unlock();
  const state = createGameState({ stageIndex: 0, rng: mulberry32(20260731) });
  const seen = new Set();
  const drain = () => {
    for (const name of state.sounds) {
      seen.add(name);
      assert.ok(SOUND_NAMES.includes(name), `gra zgłosiła nieznaną nazwę: ${name}`);
      assert.doesNotThrow(() => audio.play(name), `dźwięk ${name} nie daje się odtworzyć`);
    }
  };
  for (let i = 0; i < 5000; i += 1) {
    // Spust wciskany w każdym ticku: po przejściu na strzał-zdarzenie tempo
    // ogranicza wyłącznie limit pocisków w locie, jak w oryginale.
    state.controls.shoot = true;
    state.controls.dir = i % 3;
    // Po przegranej lub zaliczeniu planszy zaczynamy kolejną, żeby symulacja
    // dotknęła też dźwięków spoza pierwszych sekund gry.
    if (state.phase !== 'playing') {
      state.lives = 3;
      startStage(state, state.stageIndex + 1);
      drain();
    }
    tick(state, 16);
    drain();
  }
  for (const name of ['stage-start', 'shoot', 'hit-brick', 'explode-enemy', 'base-destroyed', 'game-over']) {
    assert.ok(seen.has(name), `symulacja nie wygenerowała dźwięku ${name}`);
  }
});

// --- Granice architektury ---------------------------------------------------

test('audio.js nie dotyka DOM, a game.js nie importuje audio.js', () => {
  const audioSource = readFileSync(new URL('../js/audio.js', import.meta.url), 'utf8');
  assert.ok(!/\bdocument\b/.test(audioSource), 'audio.js nie może sięgać do document');
  assert.ok(!/\bwindow\b/.test(audioSource), 'audio.js nie może sięgać do window');

  for (const module of ['../js/game.js', '../js/kill.js', '../js/entities/powerup.js']) {
    const source = readFileSync(new URL(module, import.meta.url), 'utf8');
    assert.ok(!/from\s+['"][^'"]*audio\.js['"]/.test(source),
      `${module} nie może importować audio.js`);
  }
});

// `main.js` nie da się zaimportować w Node (sięga do `document` już przy
// wczytaniu), więc jego kontrakt wobec audio pinujemy na poziomie źródła.
test('pętla główna osłania każde wywołanie warstwy audio', () => {
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');

  const guard = source.match(/function safeAudio\(action\) \{[\s\S]*?\n\}/);
  assert.ok(guard, 'brak pomocnika safeAudio w main.js');
  assert.ok(/try \{/.test(guard[0]), 'safeAudio musi wołać akcję w try');
  assert.ok(/\} catch/.test(guard[0]), 'safeAudio musi łapać wyjątek');
  assert.ok(/console\.error/.test(guard[0]), 'złapany błąd musi być widoczny w konsoli');

  // Każde wywołanie warstwy audio w pętli musi iść przez osłonę — inaczej
  // `InvalidStateError` z Web Audio zabije renderowanie.
  // Cztery wywołania: `toggleMute`, `play`, `setEngine` w rozgrywce oraz drugie
  // `setEngine('off')` na ekranach bez stanu gry (tytuł), żeby silnik nie buczał.
  const calls = [...source.matchAll(/audio\.(play|toggleMute|setEngine)\(/g)];
  assert.equal(calls.length, 4, 'oczekiwane dokładnie cztery wywołania audio w pętli');
  for (const match of calls) {
    const before = source.slice(Math.max(0, match.index - 16), match.index);
    assert.ok(before.endsWith('safeAudio(() => '),
      `wywołanie audio.${match[1]} nie jest osłonięte przez safeAudio`);
  }
});

// Bez tego `unlock` po pierwszym klawiszu nigdy się nie powtórzy, a jego
// gałąź wznawiająca uśpiony kontekst staje się martwym kodem.
test('unlock jest podpięty do każdego klawisza, nie tylko pierwszego', () => {
  const source = readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const listener = source.match(/addEventListener\('keydown',[^\n]*audio\.unlock\(\)[^\n]*/);
  assert.ok(listener, 'brak nasłuchu keydown wołającego audio.unlock()');
  assert.ok(!/once/.test(listener[0]),
    'nasłuch unlock nie może być jednorazowy — uśpiony kontekst musi dać się obudzić');
});
