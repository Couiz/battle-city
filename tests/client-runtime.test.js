import test from 'node:test';
import assert from 'node:assert/strict';
import { TICK_MS, MAX_CATCHUP_TICKS } from '../js/constants.js';

const runtimeModule = await import('../js/client-runtime.js').catch(() => ({}));
const { startLoop, stepClient } = runtimeModule;

test('runtime udostępnia wspólną pętlę i krok klienta bez DOM', () => {
  assert.equal(typeof startLoop, 'function');
  assert.equal(typeof stepClient, 'function');
});

test('jeden timestamp rAF trafia do wszystkich nadrabianych ticków i jednego renderu', () => {
  if (!startLoop) return;
  const scheduled = [];
  const ticks = [];
  const draws = [];
  startLoop(
    (dt, now) => ticks.push([dt, now]),
    now => draws.push(now),
    { now: () => 0, requestFrame: callback => scheduled.push(callback) },
  );
  assert.equal(scheduled.length, 1);
  scheduled.shift()(TICK_MS * (MAX_CATCHUP_TICKS + 2));
  assert.equal(ticks.length, MAX_CATCHUP_TICKS);
  assert.ok(ticks.every(([dt, now]) => dt === TICK_MS
    && now === TICK_MS * (MAX_CATCHUP_TICKS + 2)));
  assert.deepEqual(draws, [TICK_MS * (MAX_CATCHUP_TICKS + 2)]);
  assert.equal(scheduled.length, 1, 'następny rAF jest planowany raz');
});

function inputFixture({ mute = false, dir = 1, shoot = true } = {}) {
  const consumed = [];
  return {
    consumed,
    direction: () => dir,
    consumeAction(name) {
      consumed.push(name);
      if (name === 'mute') return mute;
      if (name === 'shoot') return shoot;
      return false;
    },
  };
}

function audioFixture() {
  const calls = [];
  return {
    calls,
    toggleMute: () => calls.push(['toggleMute']),
    play: name => calls.push(['play', name]),
    setEngine: state => calls.push(['setEngine', state]),
  };
}

test('M w kodzie pokoju jest konsumowane bez przełączenia audio', () => {
  if (!stepClient) return;
  const input = inputFixture({ mute: true });
  const audio = audioFixture();
  let stepped = 0;
  const app = {
    screen: 'room-code', state: null,
    consumesTextInput: () => true,
    step: () => { stepped += 1; },
    view: () => ({ screen: 'room-code', coop: null }),
  };
  stepClient({ app, input, multiplayer: {}, audio, safeAudio: action => action() }, TICK_MS, 100);
  assert.equal(stepped, 1);
  assert.deepEqual(input.consumed.slice(0, 2), ['mute', 'shoot']);
  assert.deepEqual(audio.calls, [['setEngine', 'off']]);
});

test('online tick używa rzeczywistego czasu, a audio tylko drainSounds i żywego lokalnego czołgu', () => {
  if (!stepClient) return;
  const input = inputFixture();
  const audio = audioFixture();
  const calls = [];
  const coop = {
    localSlot: 1,
    tanks: [
      { slot: 0, moving: false },
      { slot: 1, moving: true },
    ],
    sounds: ['explode-player'],
  };
  const app = {
    screen: 'coop-playing', state: null,
    consumesTextInput: () => false,
    step: () => calls.push(['app.step']),
    view: () => ({ screen: 'coop-playing', coop }),
  };
  const multiplayer = {
    tick: (...args) => calls.push(['tick', ...args]),
    drainSounds: () => { calls.push(['drainSounds']); return ['shoot']; },
  };
  stepClient({ app, input, multiplayer, audio, safeAudio: action => action() }, TICK_MS, 321);
  assert.deepEqual(calls, [
    ['tick', { dir: 1, shoot: true }, 321],
    ['app.step'],
    ['drainSounds'],
  ]);
  assert.deepEqual(audio.calls, [['play', 'shoot'], ['setEngine', 'move']]);
});

test('solo zachowuje własne sterowanie i dźwięki, a sieć w niegrającej fazie wyłącza silnik', () => {
  if (!stepClient) return;
  const audio = audioFixture();
  const solo = {
    controls: { dir: null, shoot: false }, sounds: ['pause'],
    player: { dead: false, moving: false },
  };
  const app = {
    screen: 'playing', state: solo,
    consumesTextInput: () => false,
    step: () => {},
    view: () => ({ screen: 'playing', coop: null }),
  };
  stepClient({ app, input: inputFixture(), multiplayer: {}, audio, safeAudio: action => action() }, TICK_MS, 1);
  assert.deepEqual(solo.controls, { dir: 1, shoot: true });
  assert.deepEqual(solo.sounds, []);
  assert.deepEqual(audio.calls, [['play', 'pause'], ['setEngine', 'idle']]);

  audio.calls.length = 0;
  app.screen = 'reconnecting';
  app.state = null;
  app.view = () => ({ screen: 'reconnecting', coop: { localSlot: 0, tanks: [{ slot: 0, moving: true }] } });
  const multiplayer = { drainSounds: () => [] };
  stepClient({ app, input: inputFixture({ shoot: false }), multiplayer, audio,
    safeAudio: action => action() }, TICK_MS, 2);
  assert.deepEqual(audio.calls, [['setEngine', 'off']]);
});

test('wyjątek renderera pozostaje widoczny i nadal planuje następną klatkę', () => {
  const scheduled = [];
  let draws = 0;
  const failure = new Error('unexpected draw failure');
  startLoop(() => {}, () => { if (++draws === 1) throw failure; },
    { now: () => 0, requestFrame: callback => scheduled.push(callback) });
  assert.throws(() => scheduled.shift()(20), error => error === failure);
  assert.equal(scheduled.length, 1);
  scheduled.shift()(40);
  assert.equal(draws, 2);
  assert.equal(scheduled.length, 1);
});
