import test from 'node:test';
import assert from 'node:assert/strict';
import * as wasm from '../pkg/tank_core.js';
import { loadCore } from './helpers/wasm.mjs';
import { createPredictionController } from '../js/net/prediction.js';
import { createNetworkState } from '../js/net/state.js';

await loadCore();
const tank = (id = 1, x = 64, extra = {}) => ({ id, x, y: 64, kind: 0, dir: 0,
  moving: false, tier: 0, armorHits: 1, slideDir: 0, slideTicks: 0,
  shielded: false, frozen: false, blinking: false, flashing: false, ...extra });
const dynamic = (tanks = [tank()], bullets = [], powerups = []) => ({ tanks, bullets, powerups });
const stats = [{ slot: 0, tankId: 1, score: 0, lives: 3, tier: 0, connected: true },
  { slot: 1, tankId: 2, score: 0, lives: 3, tier: 0, connected: true }];
const full = (extra = {}) => ({ type: 'full', tick: 0, stageIndex: 0,
  cells: new Uint8Array(676), eagleAlive: true, freezeMs: 0, shovelMs: 0,
  pendingPowerup: false, spawnedCount: 0, remainingKinds: [0, 1],
  stats, dynamic: dynamic(), ...extra });
const snapshot = (tick, state = dynamic()) => ({ tick, remainingEnemies: 4, dynamic: state });
const right = { dir: 1, shoot: false };
function setup(t, message = full(), slot = 0) {
  const prediction = createPredictionController({ core: new wasm.PredictionCore(new Uint8Array(676), slot + 1) });
  const state = createNetworkState({ slot, prediction });
  t.after(() => state.dispose());
  if (message) state.applyReliable(message, 0);
  return { state, prediction };
}
test('Full ma płaskie DTO i daje widok renderera z własnym slotem oraz statystykami', t => {
  const { state } = setup(t, full({ stageIndex: 2, dynamic: dynamic([tank(), tank(4, 100, { kind: 4 })]) }));
  const v = state.view(20);
  assert.equal(v.stageNumber, 3);
  assert.equal(v.remainingEnemies, 3);
  assert.equal(v.tanks[0].slot, 0);
  assert.equal(v.tanks[1].kind, 'armor');
  assert.deepEqual(v.tanks[0].rect, { x: 64, y: 64, w: 16, h: 16 });
  assert.equal(v.stats[0].lives, 3);
});
for (const [name, message, key, want] of [
  ['orzeł', { type: 'eagle' }, 'eagleAlive', false],
  ['pauza', { type: 'pause', paused: true, bySlot: 1 }, 'phase', 'paused'],
  ['wznowienie', { type: 'pause', paused: false, bySlot: 1 }, 'phase', 'playing'],
  ['koniec gry', { type: 'gameOver' }, 'phase', 'gameover'],
  ['koniec planszy', { type: 'stageCleared', stageIndex: 0, rows: [{ slot: 0, tally: [], total: 100 }] }, 'phase', 'cleared'],
]) test(`reliable aktualizuje ${name}`, t => {
  const { state } = setup(t);
  state.applyReliable(message, 100);
  assert.equal(state.view(100)[key], want);
  if (message.rows) assert.deepEqual(state.view(100).tally, message.rows);
});
test('snapshot przed Full oraz zdarzenia fazy przed Full nie uruchamiają gry', t => {
  const { state } = setup(t, null);
  assert.equal(state.applySnapshot(snapshot(10), 100), false);
  for (const message of [{ type: 'pause', paused: false }, { type: 'gameOver' },
    { type: 'stageCleared', rows: [] }]) state.applyReliable(message, 100);
  assert.equal(state.view(100).level, null);
  assert.equal(state.view(100).phase, 'waiting');
  assert.equal(state.checkpointTick, null);
  assert.equal(state.resetTimeline(), null);
});
test('widok składa predykcję i obcą interpolację, tick używa najnowszych blokerów', t => {
  const { state } = setup(t);
  state.applySnapshot(snapshot(20, dynamic([tank(), tank(2, 100)])), 1000);
  state.applySnapshot(snapshot(22, dynamic([tank(), tank(2, 80, { blinking: true })])), 1100);
  state.tick({ tick: 22, frame: right }, 1100);
  const v = state.view(1050 + 1000 / 30);
  assert.equal(v.tanks.find(v => v.id === 1).rect.x, 64);
  assert.equal(v.tanks.find(v => v.id === 2).rect.x, 90);
  assert.equal(v.remainingEnemies, 4);
});
test('kolejność snapshotów jest modularna i nie cofa własnego gracza', t => {
  const { state, prediction } = setup(t, full({ tick: 0xfffffffe }));
  assert.equal(state.applySnapshot(snapshot(0xffffffff, dynamic([tank(1, 70)])), 100), true);
  assert.equal(state.applySnapshot(snapshot(0, dynamic([tank(1, 80)])), 200), true);
  assert.equal(state.applySnapshot(snapshot(0xffffffff, dynamic([tank(1, 40)])), 300), false);
  assert.equal(state.applySnapshot(snapshot(0, dynamic([tank(1, 30)])), 300), false);
  assert.equal(prediction.view().tank.x, 80);
});
test('bonus reliable natychmiast nadpisuje starszy bufor i późny datagram go nie wskrzesza', t => {
  const powerup = { kind: 0, x: 64, y: 80 };
  const { state } = setup(t, full({ dynamic: dynamic([tank()], [], [powerup]) }));
  state.applySnapshot(snapshot(2, dynamic([tank()], [], [powerup])), 100);
  state.applyReliable({ type: 'powerup', spawned: false, ...powerup }, 110);
  assert.equal(state.view(110).powerups.length, 0);
  state.applySnapshot(snapshot(4, dynamic([tank()], [], [powerup])), 120);
  assert.equal(state.view(300).powerups.length, 0);
  state.applyReliable({ type: 'powerup', spawned: true, ...powerup }, 310);
  assert.equal(state.view(310).powerups[0].kind, 'star');
});
test('terrain z reliable jest widoczny od razu i blokuje replay po reconciliation', t => {
  const { state, prediction } = setup(t);
  state.tick({ tick: 0, frame: right }, 0);
  state.tick({ tick: 1, frame: right }, 16);
  assert.equal(prediction.view().tank.x, 65.5);
  state.applyReliable({ type: 'terrain', changes: [{ index: 8 * 26 + 10, tile: 1 }] }, 20);
  state.applySnapshot(snapshot(1, dynamic([tank()])), 30);
  assert.equal(prediction.view().tank.x, 64);
  assert.equal(prediction.view().tick, 2);
  assert.equal(state.view(30).level.cells[218], 1);
});
test('własne potwierdzone pociski są najnowsze, spekulacyjne znikają po potwierdzeniu i trafieniu', t => {
  const { state, prediction } = setup(t);
  state.tick({ tick: 0, frame: { dir: 1, shoot: true } }, 0);
  assert.deepEqual(state.drainSounds(), ['shoot']);
  const shot = prediction.view().bullets[0];
  assert.equal(state.view(0).bullets.length, 1);
  state.applySnapshot(snapshot(1, dynamic([tank()], [{ ...shot, x: 100 }])), 100);
  assert.equal(state.view(100).bullets.length, 1);
  assert.equal(state.view(100).bullets[0].rect.x, 100);
  state.tick({ tick: 1, frame: { dir: 1, shoot: true } }, 110);
  assert.deepEqual(state.drainSounds(), []);
  state.applySnapshot(snapshot(2), 120);
  assert.equal(state.view(120).bullets.length, 0);
});
test('nowy strzał obok potwierdzonego pocisku tier3 jest widoczny bez zastępowania list', t => {
  const bullet = { x: 150, y: 64, dir: 1, power: 1, enemy: false, ownerId: 1 };
  const { state } = setup(t, full({ dynamic: dynamic([tank(1, 64, { tier: 3 })], [bullet]) }));
  state.tick({ tick: 0, frame: { dir: 0, shoot: true } }, 0);
  assert.equal(state.view(0).bullets.length, 2);
});
test('odczyty widoku nie wygaszają korekty ani dźwięków; replay nie odtwarza strzału', t => {
  const { state } = setup(t);
  state.tick({ tick: 0, frame: right }, 0);
  state.tick({ tick: 1, frame: { dir: 1, shoot: true } }, 16);
  assert.deepEqual(state.drainSounds(), ['shoot']);
  state.applySnapshot(snapshot(1, dynamic([tank(1, 60)])), 20);
  const v = state.view(20);
  assert.deepEqual(state.view(20), v);
  assert.deepEqual(state.drainSounds(), []);
  state.advanceRender(20);
  const next = state.view(20);
  assert.ok(Math.abs(next.tanks[0].renderOffsetX - v.tanks[0].renderOffsetX) <= 1);
  assert.ok(next.tanks[0].renderOffsetX < v.tanks[0].renderOffsetX);
});
test('FX ma serwerowe czasy życia i jednokrotnie opróżnianą kolejkę dźwięków', t => {
  const { state } = setup(t);
  state.applyReliable({ type: 'fx', tick: 0, shooterIds: [], effects: ['boom', 'bigboom', 'score'].map(kind => ({ kind, x: 10, y: 20, value: 100 })), sounds: ['explode-enemy'] }, 1000);
  assert.deepEqual(state.view(1001).effects.map(v => v.msLeft), [149, 399, 599]);
  assert.deepEqual(state.view(1150).effects.map(v => v.kind), ['bigboom', 'score']);
  assert.equal(state.view(1600).effects.length, 0);
  assert.deepEqual(state.drainSounds(), ['explode-enemy']);
  assert.deepEqual(state.drainSounds(), []);
});
test('Full bez gracza czyści efekty, pociski, korektę i historię, a respawn zmienia ID', t => {
  const { state, prediction } = setup(t);
  state.tick({ tick: 0, frame: { shoot: true } }, 0);
  state.applyReliable({ type: 'fx', tick: 0, shooterIds: [], effects: [{ kind: 'boom', x: 0, y: 0 }], sounds: ['pause'] }, 1);
  state.applyReliable(full({ tick: 50, dynamic: dynamic([]) }), 2);
  assert.equal(prediction.view().tank, null);
  assert.equal(prediction.view().tick, 50);
  assert.deepEqual(state.view(2).bullets, []);
  assert.deepEqual(state.view(2).effects, []);
  assert.deepEqual(state.drainSounds(), []);
  state.applyReliable({ type: 'stats', stats: [{ ...stats[0], tankId: 7, lives: 2, score: 500 }] }, 3);
  state.applySnapshot(snapshot(51, dynamic([tank(7, 90)])), 4);
  assert.equal(state.view(4).tanks[0].id, 7);
  assert.equal(state.view(4).stats[0].score, 500);
});
test('resetTimeline wraca do najnowszego checkpointu i kasuje stare próbki bez utraty świata', t => {
  const { state, prediction } = setup(t);
  state.applySnapshot(snapshot(2, dynamic([tank(), tank(2, 100)])), 100);
  state.applySnapshot(snapshot(4, dynamic([tank(), tank(2, 120)])), 200);
  state.tick({ tick: 4, frame: { dir: 1, shoot: true } }, 201);
  assert.equal(state.resetTimeline(), 4);
  assert.equal(prediction.view().tick, 4);
  assert.equal(prediction.view().tank.x, 64);
  assert.equal(state.view(201).tanks.find(v => v.id === 2).rect.x, 120);
  assert.deepEqual(state.drainSounds(), []);
  assert.equal(state.view(201).bullets.length, 0);
  state.tick({ tick: 4, frame: right }, 202);
  assert.equal(prediction.view().tank.x, 64.75);
});
test('pauza i wznowienie resetują timeline, stageStart czeka na nowe Full, reset jest wielokrotny', t => {
  const { state, prediction } = setup(t);
  state.tick({ tick: 0, frame: right }, 0);
  state.applyReliable({ type: 'pause', paused: true }, 1);
  assert.equal(prediction.view().tick, 0);
  assert.equal(state.tick({ tick: 0, frame: right }, 2), null);
  state.applyReliable({ type: 'pause', paused: false }, 3);
  state.tick({ tick: 0, frame: right }, 4);
  assert.equal(prediction.view().tank.x, 64.75);
  state.applyReliable({ type: 'stageStart', stageIndex: 1, tick: 0 }, 5);
  assert.equal(state.view(5).level, null);
  assert.equal(state.view(5).phase, 'waiting');
  assert.equal(prediction.view().tank, null);
  state.applyReliable(full({ stageIndex: 1 }), 6);
  state.reset();
  assert.equal(state.checkpointTick, null);
  state.reset();
  state.applyReliable(full(), 7);
  state.tick({ tick: 0, frame: right }, 8);
  assert.equal(prediction.view().tank.x, 64.75);
  state.dispose();
  state.dispose();
  assert.throws(() => state.applyReliable(full(), 9), /disposed/);
});
test('wiadomości sesji są no-op, nieznany typ rzuca błąd', t => {
  const { state } = setup(t);
  const before = state.view(0);
  for (const type of ['welcome', 'room', 'peer', 'error', 'pong']) state.applyReliable({ type }, 0);
  assert.deepEqual(state.view(0), before);
  assert.throws(() => state.applyReliable({ type: 'typo' }, 0), /nieobsługiwana/);
});
test('checkpoint sesji odzwierciedla krok, replay i twardy reset z luki', t => {
  const { state } = setup(t);
  assert.equal(state.checkpointTick, 0);
  state.tick({ tick: 0, frame: right }, 0);
  state.tick({ tick: 1, frame: right }, 16);
  assert.equal(state.checkpointTick, 2);
  state.applySnapshot(snapshot(1), 20);
  assert.equal(state.checkpointTick, 2);
  state.applySnapshot(snapshot(100), 30);
  assert.equal(state.checkpointTick, 100);
});
test('koniec gry i tally zachowują poprzedzający je autorytatywny wybuch oraz dźwięk', t => {
  for (const message of [{ type: 'gameOver' }, { type: 'stageCleared', rows: [] }]) {
    const { state } = setup(t);
    state.applyReliable({ type: 'fx', tick: 0, shooterIds: [], effects: [{ kind: 'bigboom', x: 64, y: 64, value: 0 }], sounds: ['explode-player'] }, 100);
    state.applyReliable(message, 101);
    assert.equal(state.view(101).effects[0]?.kind, 'bigboom');
    assert.deepEqual(state.drainSounds(), ['explode-player']);
  }
});
test('ruch i spekulacyjny strzał nie rozstrzygają bonusu, terenu, statystyk ani orła', t => {
  const cells = new Uint8Array(676);
  cells[218] = 1;
  const { state } = setup(t, full({ cells, dynamic: dynamic([tank()], [], [{ kind: 0, x: 64, y: 64 }]) }));
  state.tick({ tick: 0, frame: { dir: 1, shoot: true } }, 0);
  for (let tick = 1; tick < 10; tick++) state.tick({ tick, frame: right }, tick * 16);
  const v = state.view(160);
  assert.equal(v.level.cells[218], 1);
  assert.equal(v.powerups.length, 1);
  assert.equal(v.stats[0].score, 0);
  assert.equal(v.stats[0].lives, 3);
  assert.equal(v.eagleAlive, true);
  assert.equal(v.phase, 'playing');
});

const shotFx = (tick, shooterIds, sounds = []) => ({ type: 'fx', tick, shooterIds, effects: [], sounds });
test('potwierdzenie własnego strzału gra raz, strzał obcy nadal jest słyszalny', t => {
  const { state } = setup(t);
  state.tick({ tick: 0, frame: { shoot: true } }, 0);
  assert.deepEqual(state.drainSounds(), ['shoot']);
  state.applyReliable(shotFx(0, [1, 2], ['hit-steel']), 100);
  assert.deepEqual(state.drainSounds(), ['hit-steel', 'shoot']);
});
test('zaakceptowany nieprzewidziany własny strzał nadal gra z reliable', t => {
  const { state } = setup(t, full({ dynamic: dynamic([tank()], [{ ownerId: 1, x: 64, y: 10, dir: 0, power: 0, enemy: false }]) }));
  state.tick({ tick: 0, frame: { shoot: true } }, 0);
  assert.deepEqual(state.drainSounds(), []);
  state.applyReliable(shotFx(0, [1]), 100);
  assert.deepEqual(state.drainSounds(), ['shoot']);
});
test('snapshot wyprzedzający Fx nie usuwa tożsamości dźwięku, nawet po 64 tickach i wrap', t => {
  for (const start of [0, 0xffffffff]) {
    const { state } = setup(t, full({ tick: start }));
    state.tick({ tick: start, frame: { shoot: true } }, 0);
    assert.deepEqual(state.drainSounds(), ['shoot']);
    state.applySnapshot(snapshot((start + 100) >>> 0), 100);
    state.applyReliable({ type: 'pause', paused: true }, 101);
    state.applyReliable({ type: 'pause', paused: false }, 102);
    state.resetTimeline();
    state.applyReliable(shotFx(start, [1, 2]), 1000);
    assert.deepEqual(state.drainSounds(), ['shoot']);
    state.applyReliable(shotFx((start + 1) >>> 0, [1]), 1100);
    assert.deepEqual(state.drainSounds(), ['shoot']);
  }
});
test('64 oczekujące tożsamości zachowują potwierdzenia, saturacja opóźnia dalsze audio i odzyskuje miejsce', t => {
  const { state } = setup(t);
  for (let n = 0; n < 64; n++) {
    if (n) state.applySnapshot(snapshot(n * 2), n * 30);
    state.tick({ tick: n * 2, frame: { shoot: true } }, n * 30);
    assert.deepEqual(state.drainSounds(), ['shoot']);
  }
  state.applySnapshot(snapshot(128), 2000);
  state.tick({ tick: 128, frame: { shoot: true } }, 2000);
  assert.equal(state.view(2000).bullets.length, 1);
  assert.deepEqual(state.drainSounds(), []);
  state.applyReliable(shotFx(0, [1]), 2100);
  assert.deepEqual(state.drainSounds(), []);
  state.applySnapshot(snapshot(130), 2200);
  state.tick({ tick: 130, frame: { shoot: true } }, 2200);
  assert.deepEqual(state.drainSounds(), ['shoot']);
  state.applyReliable(shotFx(128, [1]), 2300);
  assert.deepEqual(state.drainSounds(), ['shoot']);
  state.applyReliable(shotFx(130, [1]), 2400);
  assert.deepEqual(state.drainSounds(), []);
});
test('późniejszy tick reliable zwalnia odrzucone predykcje, bez oczekiwania na nieistniejące potwierdzenia', t => {
  for (const start of [0, 0xffffff81]) {
    const { state } = setup(t, full({ tick: start }));
    for (let n = 0; n < 64; n++) {
      const tick = (start + n * 2) >>> 0;
      if (n) state.applySnapshot(snapshot(tick), n * 30);
      state.tick({ tick, frame: { shoot: true } }, n * 30);
      state.drainSounds();
    }
    state.applyReliable(shotFx((start + 127) >>> 0, [], ['hit-steel']), 2000);
    assert.deepEqual(state.drainSounds(), ['hit-steel']);
    const tick = (start + 128) >>> 0;
    state.applySnapshot(snapshot(tick), 2100);
    state.tick({ tick, frame: { shoot: true } }, 2100);
    assert.deepEqual(state.drainSounds(), ['shoot']);
  }
});
test('Full i reset czyszczą epokę potwierdzeń, resetTimeline nie tłumi nieodtworzonego dźwięku', t => {
  const { state } = setup(t);
  state.tick({ tick: 0, frame: { shoot: true } }, 0);
  state.resetTimeline();
  state.applyReliable(shotFx(0, [1]), 1);
  assert.deepEqual(state.drainSounds(), ['shoot']);
  state.applyReliable(full(), 2);
  state.tick({ tick: 0, frame: { shoot: true } }, 3);
  state.drainSounds();
  state.applyReliable(full(), 4);
  state.applyReliable(shotFx(0, [1]), 5);
  assert.deepEqual(state.drainSounds(), ['shoot']);
  state.reset();
  state.applyReliable(full(), 6);
  state.applyReliable(shotFx(0, [1]), 7);
  assert.deepEqual(state.drainSounds(), ['shoot']);
});

test('oba sloty konsumują dźwięk kolejnej planszy z sekwencji StageStart Full Fx dokładnie raz', t => {
  for (const slot of [0, 1]) {
    const { state } = setup(t, full(), slot);
    state.applyReliable({ type: 'stageCleared', rows: [] }, 100);
    state.applyReliable({ type: 'stageStart', stageIndex: 1, tick: 500 }, 200);
    state.applyReliable(full({ stageIndex: 1, tick: 500, dynamic: dynamic([tank(), tank(2, 100)]) }), 200);
    state.applyReliable(shotFx(499, [], ['stage-start']), 200);
    assert.equal(state.view(200).stageNumber, 2);
    assert.deepEqual(state.drainSounds(), ['stage-start']);
    state.applySnapshot(snapshot(501), 210);
    assert.deepEqual(state.drainSounds(), []);
  }
});

for (const mode of ['pause', 'resync']) {
  test(`rozliczony strzał nie gra po cofnięciu checkpointu przez ${mode}, także przy wrap`, t => {
    for (const tick of [0, 0xffffffff]) {
      const { state } = setup(t, full({ tick }));
      state.tick({ tick, frame: { shoot: true } }, 0);
      assert.deepEqual(state.drainSounds(), ['shoot']);
      state.applyReliable(shotFx(tick, [1]), 1);
      assert.deepEqual(state.drainSounds(), []);
      if (mode === 'pause') {
        state.applyReliable({ type: 'pause', paused: true }, 2);
        state.applyReliable({ type: 'pause', paused: false }, 3);
      } else state.resetTimeline();
      assert.equal(state.checkpointTick, tick);
      state.tick({ tick, frame: { shoot: true } }, 4);
      assert.deepEqual(state.drainSounds(), []);
      state.applySnapshot(snapshot((tick + 1) >>> 0), 5);
      state.tick({ tick: (tick + 1) >>> 0, frame: { shoot: true } }, 6);
      assert.deepEqual(state.drainSounds(), ['shoot']);
    }
  });
}
test('granica syntetycznego Fx startu N-1 nie tłumi pierwszego rzeczywistego wejścia N', t => {
  for (const tick of [0, 500, 0xffffffff]) {
    const { state } = setup(t, full({ tick }));
    state.applyReliable(shotFx((tick - 1) >>> 0, [], ['stage-start']), 0);
    assert.deepEqual(state.drainSounds(), ['stage-start']);
    state.tick({ tick, frame: { shoot: true } }, 1);
    assert.deepEqual(state.drainSounds(), ['shoot']);
  }
});
test('Full usuwa rozliczoną granicę poprzedniej epoki', t => {
  const { state } = setup(t);
  state.applyReliable(shotFx(100, []), 0);
  state.applyReliable(full(), 1);
  state.tick({ tick: 0, frame: { shoot: true } }, 2);
  assert.deepEqual(state.drainSounds(), ['shoot']);
});

test('Pause i wznowienie są niezależne od cleared oraz nie usuwają tally', t => {
  const { state } = setup(t);
  const rows = [{ slot: 0, tally: [{ kind: 0, count: 3 }], total: 300 }];
  state.applyReliable({ type: 'pause', paused: true, bySlot: 1 }, 0);
  state.applyReliable({ type: 'stageCleared', rows }, 1);
  assert.equal(state.view(1).phase, 'cleared'); assert.equal(state.view(1).paused, true);
  for (const paused of [false, true, false]) {
    state.applyReliable({ type: 'pause', paused, bySlot: 0 }, 2);
    assert.equal(state.view(2).phase, 'cleared'); assert.equal(state.view(2).paused, paused);
    assert.deepEqual(state.view(2).tally, rows);
    assert.equal(state.tick({ tick: state.checkpointTick, frame: { dir: 1, shoot: true } }, 3), null);
    assert.deepEqual(state.drainSounds(), []);
  }
  state.applyReliable({ type: 'stageStart', tick: 50, stageIndex: 1 }, 4);
  state.applyReliable(full({ tick: 50 }), 5);
  assert.equal(state.view(5).phase, 'playing'); assert.equal(state.view(5).paused, false);
  assert.deepEqual(state.view(5).tally, []);
});

// Produkcyjny stan, WASM, renderer i zegar rAF odtwarzają wyścig receipt > frame.
import { createRenderer } from '../js/renderer.js';
import { BITMAPS, DIRECTIONAL } from '../js/sprites.js';
import { startLoop } from '../js/client-runtime.js';
for (const [kind, duration] of [['boom', 150], ['bigboom', 400]]) {
  test(`${kind}: przyszły receipt nie wychodzi poza klatki i nie zatrzymuje pętli`, t => {
    const { state } = setup(t);
    state.applyReliable({ type: 'fx', tick: 0, shooterIds: [], sounds: [],
      effects: [{ kind, x: 64, y: 64 }] }, 100.5);
    const names = [], scheduled = [];
    const renderer = createRenderer({}, { draw(_ctx, name) {
      assert.ok(BITMAPS[name], `nieznany sprite: ${name}`); names.push(name);
    } });
    startLoop(() => {}, time => {
      state.advanceRender(time);
      renderer.drawEffects(state.view(time).effects);
    }, { now: () => 0, requestFrame: callback => scheduled.push(callback) });
    scheduled.shift()(100);
    assert.deepEqual(names, [`${kind}-0`]);
    assert.equal(scheduled.length, 1);
    assert.equal(state.view(99).effects[0].msLeft, duration);
    scheduled.shift()(101);
    scheduled.shift()(100.5 + duration);
    assert.equal(scheduled.length, 1);
    assert.equal(state.view(100.5 + duration).effects.length, 0);
  });
}
test('online animuje gąsienice i spawn bez wygaszania autorytatywnych flag', t => {
  const { state } = setup(t, full({ dynamic: dynamic([
    tank(1, 64, { moving: true, shielded: true, frozen: true }),
    tank(2, 80, { blinking: true }),
  ]) }));
  const names = [];
  const renderer = createRenderer({}, { draw(_ctx, name) { assert.ok(BITMAPS[name] || DIRECTIONAL[name]); names.push(name); } });
  for (const time of [0, 60, 100, 200, 300, 10000]) {
    const view = state.view(time);
    renderer.drawTanks(view.tanks, time);
    assert.ok(view.tanks[0].shieldMs > 0 && view.tanks[0].frozenMs > 0);
    assert.ok(view.tanks[1].spawnBlinkMs > 0);
  }
  assert.ok(names.includes('player-0-a') && names.includes('player-0-b'));
  for (let frame = 0; frame < 4; frame++) assert.ok(names.includes(`star-${frame}`));
  state.applySnapshot(snapshot(1, dynamic([tank(), tank(2, 80)])), 10001);
  assert.equal(state.view(10102).tanks[1].spawnBlinkMs, 0);
});
